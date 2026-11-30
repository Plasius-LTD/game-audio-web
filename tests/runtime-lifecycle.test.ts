import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlayGameAudioCommand } from "@plasius/game-audio";
import { createWebAudioRuntime, type CreateWebAudioRuntimeOptions, type WebAudioRuntime } from "../src/index.js";
import { FakeContext, FakeMedia, deferred, flushAsync } from "./fake-web-audio.js";

const runtimes: WebAudioRuntime[] = [];
const command: PlayGameAudioCommand = {
  type: "play", commandId: "sample", category: "sfx", priority: "normal", issuedAtEpochMs: 1,
  asset: { assetId: "sample", kind: "buffer", uri: "/sample.wav" },
};

function create(options: Partial<CreateWebAudioRuntimeOptions> = {}) {
  const context = new FakeContext();
  const runtime = createWebAudioRuntime({
    featureEnabled: true, contextFactory: () => context,
    fetchAsset: async () => new ArrayBuffer(8), now: () => 1, ...options,
  });
  runtimes.push(runtime);
  return { runtime, context };
}

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  vi.useRealTimers();
});

describe("bounded runtime activation and ownership", () => {
  it("deduplicates activation and times out a browser resume that never resolves", async () => {
    vi.useFakeTimers();
    const context = new FakeContext();
    context.resume.mockImplementation(() => new Promise<void>(() => {}));
    const factory = vi.fn(() => context);
    const { runtime } = create({ contextFactory: factory, fetchTimeoutMs: 100 });
    const first = runtime.activate(true);
    const second = runtime.activate(true);
    await vi.advanceTimersByTimeAsync(100);
    expect((await first).status).toBe("unavailable");
    expect((await second).status).toBe("unavailable");
    expect(factory).toHaveBeenCalledOnce();
    expect(context.resume).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
  });

  it("cancels activation on disposal and observes a late resume rejection", async () => {
    const { runtime, context } = create();
    const resume = deferred<void>();
    context.resume.mockImplementation(() => resume.promise);
    const activated = runtime.activate(true);
    await runtime.dispose();
    expect((await activated).status).toBe("disposed");
    expect(context.close).toHaveBeenCalledOnce();
    resume.reject(new Error("synthetic late rejection"));
    await flushAsync();
  });

  it("cleans a failed candidate context before retrying activation", async () => {
    const failed = new FakeContext();
    const next = new FakeContext();
    failed.createGain.mockImplementationOnce(() => { throw new Error("synthetic graph failure"); });
    const factory = vi.fn().mockReturnValueOnce(failed).mockReturnValue(next);
    const { runtime } = create({ contextFactory: factory });
    expect((await runtime.activate(true)).status).toBe("unavailable");
    expect(failed.close).toHaveBeenCalledOnce();
    expect((await runtime.activate(true)).status).toBe("ready");
    expect((await runtime.execute(command)).status).toBe("played");
    expect(next.sources).toHaveLength(1);
  });

  it("never closes a caller-shared context, including a failed initialization", async () => {
    const context = new FakeContext();
    context.createGain.mockImplementationOnce(() => { throw new Error("synthetic graph failure"); });
    const { runtime } = create({ contextFactory: () => context, closeContextOnDispose: false });
    expect((await runtime.activate(true)).status).toBe("unavailable");
    expect((await runtime.activate(true)).status).toBe("ready");
    await runtime.dispose();
    expect(context.close).not.toHaveBeenCalled();
    expect(context.state).toBe("running");
  });

  it("cancels pending activation when muted or remotely disabled", async () => {
    for (const action of ["mute", "disable"] as const) {
      const { runtime, context } = create();
      context.resume.mockImplementation(() => new Promise<void>(() => {}));
      const activated = runtime.activate(true);
      if (action === "mute") runtime.setMuted(true);
      else runtime.setFeatureEnabled(false);
      expect((await activated).status).toBe(action === "mute" ? "muted" : "disabled");
      expect(context.close).toHaveBeenCalledOnce();
    }
  });

  it("bounds teardown when an owned context never finishes closing", async () => {
    vi.useFakeTimers();
    const { runtime, context } = create({ fetchTimeoutMs: 100 });
    await runtime.activate(true);
    context.close.mockImplementation(() => new Promise<void>(() => {}));
    const disposed = runtime.dispose();
    await vi.advanceTimersByTimeAsync(100);
    await disposed;
    expect(runtime.getSnapshot().disposed).toBe(true);
  });
});

describe("runtime setup failure isolation", () => {
  it("releases media if a setter fails after assigning its URL", async () => {
    const media = new FakeMedia();
    Object.defineProperty(media, "currentTime", { get: () => 0, set: () => { throw new Error("synthetic seek failure"); } });
    const { runtime } = create({ mediaElementFactory: () => media });
    await runtime.activate(true);
    expect((await runtime.execute({ ...command, asset: { ...command.asset, kind: "stream" } })).status).toBe("failed");
    expect(media.pause).toHaveBeenCalled();
    expect(media.removeAttribute).toHaveBeenCalledWith("src");
    expect(media.load).toHaveBeenCalled();
    expect(runtime.getSnapshot().pendingVoices).toBe(0);
  });

  it("ignores unrelated command getters while copying portable known fields", async () => {
    const { runtime } = create();
    await runtime.activate(true);
    const input = { ...command };
    Object.defineProperty(input, "unrelated", { enumerable: true, get: () => { throw new Error("do not retain this payload"); } });
    expect((await runtime.execute(input)).status).toBe("played");
  });

  it("rejects invalid listener orientation without poisoning future activation", async () => {
    const { runtime } = create();
    expect(() => runtime.setListenerPose({
      position: [0, 0, 0], forward: [Number.MAX_VALUE, Number.MAX_VALUE, 0], up: [Number.MAX_VALUE, Number.MAX_VALUE, 0],
    })).toThrow();
    runtime.setListenerPose({ position: [2, 1, 0], unrelated: () => {} } as { position: readonly [number, number, number] });
    expect((await runtime.activate(true)).status).toBe("ready");
  });
});

describe("voice lifetime notifications", () => {
  it("removes a spatial scheduler entry on natural completion exactly once", async () => {
    const emitters = new Set([command.commandId]);
    const onVoiceEnded = vi.fn((event: { commandId: string; status: "ended" | "stopped" }) => {
      emitters.delete(event.commandId);
    });
    const { runtime, context } = create({ onVoiceEnded });
    await runtime.activate(true);
    expect((await runtime.execute(command)).status).toBe("played");
    const nativeEnded = context.sources[0]!.onended!;
    nativeEnded();
    nativeEnded();
    expect(emitters.size).toBe(0);
    expect(onVoiceEnded).toHaveBeenCalledExactlyOnceWith({ commandId: command.commandId, status: "ended" });
    expect(runtime.getSnapshot().activeVoices).toBe(0);
  });

  it("reports pending cancellation once even when the provider completes late", async () => {
    const fetch = deferred<ArrayBuffer>();
    const onVoiceEnded = vi.fn();
    const { runtime } = create({ onVoiceEnded, fetchAsset: () => fetch.promise });
    await runtime.activate(true);
    const playing = runtime.execute(command);
    await flushAsync();
    expect(runtime.stopAll()).toBe(1);
    expect(runtime.stopAll()).toBe(0);
    fetch.resolve(new ArrayBuffer(8));
    expect((await playing).status).toBe("stopped");
    expect(onVoiceEnded).toHaveBeenCalledExactlyOnceWith({ commandId: command.commandId, status: "stopped" });
  });

  it("reports priority replacement and disposal without repeating a stale native callback", async () => {
    const onVoiceEnded = vi.fn();
    const { runtime, context } = create({ onVoiceEnded, maximumVoices: 1 });
    await runtime.activate(true);
    await runtime.execute(command);
    const staleEnded = context.sources[0]!.onended!;
    await runtime.execute({ ...command, commandId: "critical", priority: "critical" });
    staleEnded();
    expect(onVoiceEnded).toHaveBeenCalledExactlyOnceWith({ commandId: command.commandId, status: "stopped" });
    await runtime.dispose();
    expect(onVoiceEnded).toHaveBeenCalledTimes(2);
    expect(onVoiceEnded).toHaveBeenLastCalledWith({ commandId: "critical", status: "stopped" });
  });

  it("contains lifecycle callback failures after releasing playback resources", async () => {
    const onVoiceEnded = vi.fn(() => { throw new Error("synthetic host observer failure"); });
    const { runtime, context } = create({ onVoiceEnded });
    await runtime.activate(true);
    await runtime.execute(command);
    expect(() => context.sources[0]!.onended!()).not.toThrow();
    expect(runtime.getSnapshot().activeVoices).toBe(0);
    expect(context.sources[0]!.disconnect).toHaveBeenCalled();
    expect(onVoiceEnded).toHaveBeenCalledOnce();
  });
});
