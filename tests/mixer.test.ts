import { describe, expect, it, vi } from "vitest";
import { createWebAudioRuntime, type WebAudioContextLike } from "../src/index.js";

function fixture(fetchAsset = async () => new ArrayBuffer(8)) {
  const gains: { gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> }; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  const sources: { loop: boolean; buffer: unknown; onended: (() => void) | null; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  const filter = { type: "lowpass", frequency: { value: 20000, setTargetAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() };
  const panner = { pan: { value: 0, setTargetAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() };
  const context: WebAudioContextLike = {
    state: "running", currentTime: 2, destination: {}, resume: vi.fn(async () => {}), close: vi.fn(async () => {}),
    createGain: () => { const gain = { gain: { value: 1, setTargetAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() }; gains.push(gain); return gain; },
    createBufferSource: () => { const source = { loop: false, buffer: undefined, onended: null, start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() }; sources.push(source); return source; },
    createBiquadFilter: () => filter, createStereoPanner: () => panner,
    decodeAudioData: async () => ({ duration: 1 }),
  };
  const caption = vi.fn();
  const runtime = createWebAudioRuntime({ featureEnabled: true, flags: { ttsPlayback: true, music: true, systemSounds: true, sfxOcclusion: true }, contextFactory: () => context, fetchAsset, now: () => 100, onCaption: caption });
  const play = (commandId: string, category: "sfx" | "music" | "tts" = "sfx") => ({ type: "play" as const, commandId, category, priority: "normal" as const, issuedAtEpochMs: 100, asset: { assetId: commandId, kind: "buffer" as const, uri: "/cue.wav" } });
  return { runtime, play, context, gains, sources, filter, panner, caption };
}

describe("category mixer", () => {
  it("advances queued dialogue when the first speech asset fails", async () => {
    let fail!: (reason: Error) => void;
    let calls = 0;
    const f = fixture(() => ++calls === 1 ? new Promise((_resolve, reject) => { fail = reject; }) : Promise.resolve(new ArrayBuffer(8)));
    await f.runtime.activate(true);
    const first = f.runtime.execute(f.play("failed-first", "tts"));
    expect((await f.runtime.execute(f.play("queued-next", "tts"))).status).toBe("deferred");
    fail(new Error("unavailable")); await first;
    await vi.waitFor(() => expect(f.sources).toHaveLength(1));
    await f.runtime.dispose();
  });
  it("bounds stream startup and cancels a pending media play on stop", async () => {
    const f = fixture();
    const media = { src: "", loop: false, currentTime: 0, crossOrigin: null as string | null, preload: "", onended: null, play: vi.fn(() => new Promise<void>(() => {})), pause: vi.fn(), load: vi.fn() };
    f.context.createMediaElementSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    const runtime = createWebAudioRuntime({ featureEnabled: true, flags: { music: true }, contextFactory: () => f.context, mediaFactory: () => media, fetchTimeoutMs: 100 });
    await runtime.activate(true);
    const pending = runtime.execute({ ...f.play("pending-stream", "music"), asset: { assetId: "stream", kind: "stream", uri: "/music.ogg" } });
    runtime.stopAll();
    expect((await pending).status).toBe("stopped");
    await runtime.dispose();
  });
  it("streams music through the same graph and releases media resources", async () => {
    const f = fixture();
    const media = { src: "", loop: false, currentTime: 0, crossOrigin: null as string | null, preload: "", onended: null as ((event: Event) => void) | null, play: vi.fn(async () => {}), pause: vi.fn(), load: vi.fn() };
    f.context.createMediaElementSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
    f.context.createDynamicsCompressor = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
    f.context.suspend = vi.fn(async () => {});
    const runtime = createWebAudioRuntime({ featureEnabled: true, flags: { music: true }, contextFactory: () => f.context, mediaFactory: () => media });
    await runtime.activate(true);
    expect((await runtime.execute({ ...f.play("stream", "music"), asset: { assetId: "stream", kind: "stream", uri: "/music.ogg" }, loop: true })).status).toBe("played");
    expect(media.loop).toBe(true);
    expect(media.play).toHaveBeenCalledOnce();
    await runtime.pause();
    expect(media.pause).toHaveBeenCalledOnce();
    await runtime.resume();
    expect(media.play).toHaveBeenCalledTimes(2);
    media.onended?.(new Event("ended"));
    expect(media.pause).toHaveBeenCalled();
    await runtime.dispose();
    expect(f.context.createDynamicsCompressor).toHaveBeenCalled();
  });
  it("loops music and ducks/restores music during speech with natural cleanup", async () => {
    const f = fixture(); await f.runtime.activate(true);
    await f.runtime.execute({ ...f.play("music", "music"), loop: true, transitionId: "region-one" });
    expect(f.sources[0]?.loop).toBe(true);
    await f.runtime.execute({ ...f.play("speech", "tts"), asset: { assetId: "utterance", kind: "tts", uri: "/speech.wav" }, fallback: { caption: "Hello" } });
    expect(f.caption).toHaveBeenCalledWith(expect.objectContaining({ caption: "Hello" }));
    expect(f.runtime.snapshot().ducked).toBe(true);
    f.sources[1]?.onended?.();
    expect(f.runtime.snapshot().ducked).toBe(false);
    f.runtime.setVolume("music", 0.3);
    expect(f.runtime.snapshot().volumes.music).toBe(0.3);
    await f.runtime.dispose();
    expect(f.sources[0]?.stop).toHaveBeenCalled();
  });
  it("applies and updates smoothed spatial parameters, respecting rollback", async () => {
    const f = fixture(); await f.runtime.activate(true);
    await f.runtime.execute({ ...f.play("spatial"), spatial: { gain: 0.2, lowPassHz: 2200, pan: -0.5 } });
    f.runtime.updateSpatial("spatial", { gain: 0, lowPassHz: 400, pan: 1, hardClipped: true });
    expect(f.filter.frequency.setTargetAtTime).toHaveBeenCalledWith(400, 2, 0.08);
    expect(f.panner.pan.setTargetAtTime).toHaveBeenCalledWith(1, 2, 0.08);
    f.runtime.setFlags({ foundation: false });
    expect(f.runtime.snapshot().activeVoices).toBe(0);
    expect((await f.runtime.execute(f.play("disabled"))).status).toBe("disabled");
    await f.runtime.dispose();
  });
  it("cancels pending loads and rechecks mute and deadlines after decode", async () => {
    let finish!: (value: ArrayBuffer) => void;
    const f = fixture(() => new Promise(resolve => { finish = resolve; }));
    await f.runtime.activate(true);
    const pending = f.runtime.execute(f.play("pending"));
    await f.runtime.execute({ type: "stop", commandId: "cancel", category: "sfx", priority: "normal", issuedAtEpochMs: 100, targetCommandId: "pending" });
    finish(new ArrayBuffer(8));
    expect((await pending).status).toBe("stopped");
    expect(f.sources).toHaveLength(0);
    const muted = f.runtime.execute(f.play("muting"));
    f.runtime.setMuted(true); finish(new ArrayBuffer(8));
    expect((await muted).status).toBe("muted");
    await f.runtime.dispose();
  });
  it("bounds deferred dialogue and isolates throwing caption observers", async () => {
    const f = fixture(); await f.runtime.activate(true);
    await f.runtime.execute(f.play("first", "tts"));
    expect((await f.runtime.execute(f.play("second", "tts"))).status).toBe("deferred");
    expect(f.runtime.snapshot().queuedVoices).toBe(1);
    f.sources[0]?.onended?.();
    await vi.waitFor(() => expect(f.sources).toHaveLength(2));
    f.caption.mockImplementation(() => { throw new Error("observer"); });
    expect((await f.runtime.execute(f.play("observer"))).status).toBe("played");
    await f.runtime.dispose();
  });
});
