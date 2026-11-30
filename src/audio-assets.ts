import type { GameAudioAssetRef } from "@plasius/game-audio";
import type { WebAudioContextLike } from "./audio-types.js";

/** URI policy for browser playback, including same-origin relative paths. */
export function validAudioUri(uri: string): boolean {
  if (uri.length < 1 || uri.length > 2_048 || uri.includes("\\")) return false;
  for (let index = 0; index < uri.length; index += 1) {
    if (uri.charCodeAt(index) <= 0x20 || uri.charCodeAt(index) === 0x7f) return false;
  }
  if (uri.startsWith("/")) return !uri.startsWith("//");
  try {
    const url = new URL(uri);
    return url.protocol === "https:" || (url.protocol === "data:" && /^data:audio\//iu.test(uri));
  } catch { return false; }
}

/** A consumer can stop waiting even when an injected provider ignores cancellation. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cleanup = (): void => signal.removeEventListener("abort", abort);
    const abort = (): void => { cleanup(); reject(new Error("AUDIO_CANCELLED")); };
    signal.addEventListener("abort", abort, { once: true });
    // Always observe provider rejection, including when already cancelled.
    promise.then(
      (value) => { cleanup(); if (signal.aborted) abort(); else resolve(value); },
      (error: unknown) => { cleanup(); reject(error); },
    );
    if (signal.aborted) abort();
  });
}

export interface AudioAssetCacheOptions {
  readonly maximumAssets: number; readonly maximumEncodedBytes: number; readonly maximumDecodedBytes: number; readonly timeoutMs: number;
  /** Actual outstanding provider work, including cancelled work that has not settled. Default 8. */
  readonly maximumConcurrentLoads?: number;
  readonly fetchAsset?: (uri: string, signal: AbortSignal) => Promise<ArrayBuffer>;
}
interface CachedBuffer { readonly buffer: unknown; readonly bytes: number; }
interface Flight { readonly controller: AbortController; readonly promise: Promise<unknown>; readonly timer: ReturnType<typeof setTimeout>; users: number; settled: boolean; }

/** Shared in-flight loads and a PCM-byte-bounded LRU. No failed or late loads are retained. */
export class AudioAssetCache {
  readonly #cache = new Map<string, CachedBuffer>();
  readonly #flights = new Map<string, Flight>();
  readonly #options: AudioAssetCacheOptions;
  readonly #maximumConcurrentLoads: number;
  #outstandingLoads = 0;
  #bytes = 0;
  #disposed = false;
  constructor(options: AudioAssetCacheOptions) {
    this.#options = options;
    this.#maximumConcurrentLoads = options.maximumConcurrentLoads ?? 8;
    if (!Number.isInteger(this.#maximumConcurrentLoads) || this.#maximumConcurrentLoads < 1 || this.#maximumConcurrentLoads > 256) throw new Error("AUDIO_INVALID_LOAD_LIMIT");
  }
  get count(): number { return this.#cache.size; }
  get bytes(): number { return this.#bytes; }

  async load(asset: GameAudioAssetRef, context: WebAudioContextLike, signal: AbortSignal): Promise<unknown> {
    if (this.#disposed || signal.aborted) throw new Error("AUDIO_CANCELLED");
    const uri = asset.uri;
    if (!uri || !validAudioUri(uri)) throw new Error("AUDIO_INVALID_URI");
    const key = JSON.stringify([asset.assetId, asset.contentHash ?? "", uri]);
    const cached = this.#cache.get(key);
    if (cached) { this.#cache.delete(key); this.#cache.set(key, cached); return cached.buffer; }
    let flight = this.#flights.get(key);
    if (flight?.controller.signal.aborted) throw new Error("AUDIO_LOAD_BACKPRESSURE");
    if (!flight) {
      if (this.#outstandingLoads >= this.#maximumConcurrentLoads) throw new Error("AUDIO_LOAD_BACKPRESSURE");
      // Reserve before invoking an injected provider, including synchronous re-entry.
      this.#outstandingLoads += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.#options.timeoutMs);
      const promise = this.#decode(uri, context, controller.signal).then((decoded) => {
        if (this.#disposed || controller.signal.aborted || current.users === 0
          || this.#flights.get(key) !== current) throw new Error("AUDIO_CANCELLED");
        this.#insert(key, decoded);
        return decoded.buffer;
      });
      flight = { controller, promise, timer, users: 0, settled: false };
      const current = flight;
      this.#flights.set(key, flight);
      // Both branches handle settlement: no detached rejection from finally().
      const finish = (): void => {
        current.settled = true;
        this.#outstandingLoads -= 1;
        clearTimeout(timer);
        if (this.#flights.get(key) === current) this.#flights.delete(key);
      };
      promise.then(finish, finish);
    }
    flight.users += 1;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      flight.users -= 1;
      if (!flight.settled && flight.users === 0) {
        flight.controller.abort();
        // Native decode cannot be aborted. Keep its slot and identity until the
        // real provider promise settles; a new command must not pile on more work.
      }
    };
    signal.addEventListener("abort", release, { once: true });
    if (signal.aborted) release();
    try { return await abortable(abortable(flight.promise, flight.controller.signal), signal); }
    finally {
      signal.removeEventListener("abort", release);
      release();
    }
  }

  dispose(): void {
    this.#disposed = true;
    for (const flight of this.#flights.values()) {
      clearTimeout(flight.timer);
      flight.controller.abort();
    }
    this.#flights.clear(); this.#cache.clear(); this.#bytes = 0;
  }

  async #decode(uri: string, context: WebAudioContextLike, signal: AbortSignal): Promise<CachedBuffer> {
    // This promise tracks actual work. Consumer-facing cancellation wraps it in
    // load(), so cancellation is prompt without falsely releasing native capacity.
    const bytes = await (this.#options.fetchAsset ? this.#options.fetchAsset(uri, signal) : this.#fetch(uri, signal));
    if (signal.aborted) throw new Error("AUDIO_CANCELLED");
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength === 0 || bytes.byteLength > this.#options.maximumEncodedBytes) throw new Error("AUDIO_ENCODED_BUDGET");
    const buffer = await context.decodeAudioData(bytes.slice(0));
    if (signal.aborted) throw new Error("AUDIO_CANCELLED");
    // Native AudioBuffer reports exact PCM storage. Minimal legacy injected contexts
    // may omit metadata; their conservative encoded-size estimate is test-only.
    if (typeof buffer !== "object" || buffer === null || Array.isArray(buffer)) throw new Error("AUDIO_DECODED_BUDGET");
    const metadata = buffer as { length?: unknown; numberOfChannels?: unknown; duration?: unknown; sampleRate?: unknown };
    const { length, numberOfChannels: channels, duration, sampleRate } = metadata;
    const hasPcmMetadata = length !== undefined || channels !== undefined;
    if ((hasPcmMetadata && (typeof length !== "number" || !Number.isSafeInteger(length) || length <= 0
      || typeof channels !== "number" || !Number.isInteger(channels) || channels < 1 || channels > 32))
      || (duration !== undefined && (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0 || duration > 86_400))
      || (sampleRate !== undefined && (typeof sampleRate !== "number" || !Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 384_000))) {
      throw new Error("AUDIO_DECODED_BUDGET");
    }
    const size = typeof length === "number" && typeof channels === "number" ? length * channels * Float32Array.BYTES_PER_ELEMENT : bytes.byteLength;
    if (!Number.isSafeInteger(size) || size < 1 || size > this.#options.maximumDecodedBytes) throw new Error("AUDIO_DECODED_BUDGET");
    if (signal.aborted) throw new Error("AUDIO_CANCELLED");
    return { buffer, bytes: size };
  }

  async #fetch(uri: string, signal: AbortSignal): Promise<ArrayBuffer> {
    const response = await fetch(uri, { signal, credentials: "omit", cache: "force-cache" });
    if (signal.aborted || !response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(signal.aborted ? "AUDIO_CANCELLED" : "AUDIO_FETCH_FAILED");
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > this.#options.maximumEncodedBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("AUDIO_ENCODED_BUDGET");
    }
    if (!response.body) return response.arrayBuffer();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let cancellation: Promise<void> | undefined;
    const cancel = (): void => { cancellation ??= reader.cancel().catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    try {
      while (true) {
        if (signal.aborted) throw new Error("AUDIO_CANCELLED");
        const next = await reader.read();
        if (signal.aborted) throw new Error("AUDIO_CANCELLED");
        if (next.done) break;
        total += next.value.byteLength;
        if (total > this.#options.maximumEncodedBytes) throw new Error("AUDIO_ENCODED_BUDGET");
        chunks.push(next.value);
      }
    } catch (error) { cancel(); await cancellation; throw error; }
    finally { signal.removeEventListener("abort", cancel); reader.releaseLock(); }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length; }
    return merged.buffer;
  }

  #insert(key: string, entry: CachedBuffer): void {
    const existing = this.#cache.get(key);
    if (existing) { this.#cache.delete(key); this.#bytes -= existing.bytes; }
    while (this.#cache.size >= this.#options.maximumAssets || this.#bytes + entry.bytes > this.#options.maximumDecodedBytes) {
      const oldest = this.#cache.entries().next().value;
      if (!oldest) break;
      this.#cache.delete(oldest[0]); this.#bytes -= oldest[1].bytes;
    }
    this.#cache.set(key, entry); this.#bytes += entry.bytes;
  }
}
