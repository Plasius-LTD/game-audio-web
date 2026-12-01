/** A timed-out native operation retains its slot until the browser settles it. */
export class NativeAudioOperations {
  readonly #pending = new Set<string>();
  constructor(readonly timeoutMs: number) {}

  async run(key: "resume" | "suspend" | "close", operation: () => Promise<void>, signal?: AbortSignal): Promise<void> {
    if (this.#pending.has(key) || signal?.aborted) throw new Error("GAME_AUDIO_NATIVE_BUSY_OR_CANCELLED");
    this.#pending.add(key);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      // Invoke synchronously so resume remains inside the trusted user gesture.
      const native = Promise.resolve(operation()).finally(() => this.#pending.delete(key));
      const bounded = new Promise<never>((_resolve, reject) => {
        abort = () => reject(new Error("GAME_AUDIO_NATIVE_CANCELLED"));
        signal?.addEventListener("abort", abort, { once: true });
        timeout = setTimeout(() => reject(new Error("GAME_AUDIO_NATIVE_TIMEOUT")), this.timeoutMs);
      });
      await Promise.race([native, bounded]);
    } catch (error) {
      // Synchronous browser exceptions do not leave underlying work in flight.
      if (!timeout) this.#pending.delete(key);
      throw error;
    } finally {
      clearTimeout(timeout);
      if (abort) signal?.removeEventListener("abort", abort);
    }
  }
}
