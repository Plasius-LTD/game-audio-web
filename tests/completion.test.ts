import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebAudioRuntime, type WebAudioContextLike, type CreateWebAudioRuntimeOptions } from "../src/index.js";

function fixture(options: Partial<CreateWebAudioRuntimeOptions> = {}) {
  const nodes: { gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> }; disconnect: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> }[] = [];
  const node = () => ({ gain: { value: 1, setTargetAtTime: vi.fn() }, disconnect: vi.fn(), connect: vi.fn() });
  const sources: { onended: (() => void) | null; buffer: unknown; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  const context: WebAudioContextLike = { state: "running", currentTime: 1, destination: {},
    createGain: () => { const value = node(); nodes.push(value); return value; },
    createBufferSource: () => { const value = { ...node(), buffer: undefined, onended: null, start: vi.fn(), stop: vi.fn() }; sources.push(value); return value; },
    decodeAudioData: async () => ({}), resume: vi.fn(async () => { context.state = "running"; }), suspend: vi.fn(async () => { context.state = "suspended"; }), close: vi.fn(async () => { context.state = "closed"; }),
  };
  const runtime = createWebAudioRuntime({ featureEnabled: true, flags: { music: true, ttsPlayback: true, systemSounds: true, sfxOcclusion: true }, contextFactory: () => context, fetchAsset: async () => new ArrayBuffer(8), now: () => 100, ...options });
  const play = (id: string, category: "sfx" | "music" | "tts" = "sfx") => ({ type: "play" as const, commandId: id, category, priority: "normal" as const, issuedAtEpochMs: 100, asset: { assetId: id, kind: "buffer" as const, uri: "/sound.wav" } });
  return { runtime, context, nodes, sources, play };
}
afterEach(() => vi.useRealTimers());

describe("complete browser contracts", () => {
  it("does not let a delayed resume reopen output after a newer pause", async () => {
    const f = fixture(); await f.runtime.activate(true); await f.runtime.pause();
    let finish!: () => void; f.context.resume = () => new Promise<void>(resolve => { finish = resolve; });
    const resume = f.runtime.resume(); await f.runtime.pause(); finish(); await resume;
    expect(f.runtime.snapshot().paused).toBe(true); expect(f.nodes[0]?.gain.value).toBe(0);
    await f.runtime.dispose();
  });
  it("rejects overlapping asynchronous mixer transactions instead of reordering preferences", async () => {
    const f = fixture(); await f.runtime.activate(true); let finish!: () => void;
    f.context.suspend = () => new Promise<void>(resolve => { finish = resolve; });
    const base = { category: "system" as const, priority: "normal" as const, issuedAtEpochMs: 100 };
    const pending = f.runtime.execute({ ...base, type: "pause", commandId: "first" });
    expect((await f.runtime.execute({ ...base, type: "update-bus", commandId: "second", bus: "music", volume: 0.2 })).status).toBe("failed");
    finish(); expect((await pending).status).toBe("updated"); await f.runtime.dispose();
  });
  it("bounds native activation, retains ignored work capacity and cancels on disposal", async () => {
    vi.useFakeTimers();
    const f = fixture({ nativeTimeoutMs: 100 }); f.context.state = "suspended";
    let finish!: () => void; f.context.resume = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const activation = f.runtime.activate(true); await vi.advanceTimersByTimeAsync(100);
    expect((await activation).status).toBe("unavailable");
    expect((await f.runtime.activate(true)).status).toBe("unavailable"); expect(f.context.resume).toHaveBeenCalledOnce();
    finish(); await vi.runAllTimersAsync(); f.context.state = "running";
    expect((await f.runtime.activate(true)).status).toBe("ready");
    f.context.suspend = () => new Promise(() => {});
    const pause = f.runtime.pause(); const rejected = expect(pause).rejects.toThrow(/NATIVE/u); await vi.advanceTimersByTimeAsync(100); await rejected;
    expect(f.runtime.snapshot().paused).toBe(true); expect(f.nodes[0]?.gain.value).toBe(0);
    await f.runtime.dispose(); expect((await f.runtime.activate(true)).status).toBe("disposed");
  });
  it("cancels pending activation without claiming readiness and bounds close", async () => {
    vi.useFakeTimers(); const f = fixture({ nativeTimeoutMs: 100 }); f.context.state = "suspended"; f.context.resume = () => new Promise(() => {}); f.context.close = () => new Promise(() => {});
    const activation = f.runtime.activate(true); const disposal = f.runtime.dispose(); await vi.advanceTimersByTimeAsync(100);
    expect((await activation).status).not.toBe("ready"); await disposal;
  });
  it("applies typed bus and snapshot commands atomically with idempotent identity", async () => {
    const f = fixture(); await f.runtime.activate(true); const base = { category: "system" as const, priority: "normal" as const, issuedAtEpochMs: 100 };
    expect((await f.runtime.execute({ ...base, type: "update-bus", commandId: "bus", bus: "music", volume: 0.3 })).status).toBe("updated");
    const command = { ...base, type: "update-snapshot" as const, commandId: "snapshot", snapshot: { snapshotId: "quiet", paused: true, muted: true, volumes: { sfx: 0.2 } } };
    expect((await f.runtime.execute(command)).status).toBe("updated"); expect(f.runtime.snapshot()).toMatchObject({ paused: true, muted: true, volumes: { music: 0.3, sfx: 0.2 }, snapshotId: "quiet" });
    await f.runtime.execute(command); expect(f.context.suspend).toHaveBeenCalledOnce();
    expect((await f.runtime.execute({ ...command, snapshot: { ...command.snapshot, snapshotId: "bad", volumes: { music: 9 } } })).status).toBe("failed"); expect(f.runtime.snapshot().volumes.music).toBe(0.3);
    await f.runtime.dispose();
  });
  it("keeps unaffected voices and distance when occlusion is rolled back", async () => {
    const f = fixture(); await f.runtime.activate(true); await f.runtime.execute({ ...f.play("sfx"), spatial: { gain: 0.1, distanceGain: 0.5, lowPassHz: 1000, pan: 0.2 } });
    await f.runtime.execute(f.play("music", "music")); f.runtime.setFlags({ foundation: true, music: false, sfxOcclusion: false });
    expect(f.runtime.snapshot().activeVoices).toBe(1); expect(f.sources[0]?.stop).not.toHaveBeenCalled();
    expect(f.nodes[1]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(0.5, 1, 0.08); await f.runtime.dispose();
  });
  it("retains unchanged score layers, retries failed layers and bounds transitions", async () => {
    const f = fixture(); await f.runtime.activate(true);
    const layer = { layerId: "bed", asset: { assetId: "bed", kind: "buffer" as const, uri: "/music.wav" } };
    expect((await f.runtime.setMusicState({ stateId: "forest", regionId: "forest", layers: [layer] }))[0]?.status).toBe("played");
    await f.runtime.setMusicState({ stateId: "forest", layers: [layer] }); expect(f.sources).toHaveLength(1);
    await f.runtime.setMusicState({ stateId: "cave", transitionSeconds: 0, layers: [layer, { ...layer, layerId: "cave", asset: { ...layer.asset, assetId: "cave" } }] }); expect(f.sources).toHaveLength(2);
    f.sources[0]?.onended?.(); await f.runtime.setMusicState({ stateId: "cave", layers: [layer] }); expect(f.sources).toHaveLength(3);
    await expect(f.runtime.setMusicState({ stateId: "invalid", layers: Array(9).fill(layer) })).rejects.toThrow();
    f.runtime.stopAll(); await f.runtime.setMusicState({ stateId: "cave", layers: [layer] }); expect(f.sources).toHaveLength(4);
    await f.runtime.dispose();
  });
  it("uses shared critical ducking and content-free opt-in telemetry", async () => {
    const telemetry = vi.fn(); const f = fixture({ onTelemetry: telemetry, includeSpeechTelemetryMetadata: true }); await f.runtime.activate(true);
    await f.runtime.execute(f.play("music", "music")); await f.runtime.execute({ ...f.play("critical"), priority: "critical" }); expect(f.runtime.snapshot().ducked).toBe(true);
    expect(f.nodes[1]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(0.25, 1, 0.08);
    await f.runtime.execute({ ...f.play("speech", "tts"), speech: { utteranceId: "hello", voiceProfileId: "guide", language: "en-GB" }, fallback: { caption: "private transcript" } });
    expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ utteranceId: "hello", reasonCode: "played" })); expect(JSON.stringify(telemetry.mock.calls)).not.toMatch(/private transcript|sound.wav/u); await f.runtime.dispose();
  });
  it("routes bounded trusted room sends and spread through the gated master graph", async () => {
    const f = fixture(); const convolver = { buffer: undefined as unknown, connect: vi.fn(), disconnect: vi.fn() }; const pan = { pan: { value: 0, setTargetAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() };
    f.context.createConvolver = () => convolver; f.context.createStereoPanner = () => pan;
    const runtime = createWebAudioRuntime({ featureEnabled: true, flags: { sfxOcclusion: true }, contextFactory: () => f.context, fetchAsset: async () => new ArrayBuffer(8), roomImpulseResponse: { duration: 1, numberOfChannels: 2, length: 48000 } }); await runtime.activate(true);
    await runtime.execute({ ...f.play("room"), spatial: { gain: 0.4, distanceGain: 0.6, pan: 1, lowPassHz: 1200, spread: 0.5, reverbSend: 0.3 } });
    expect(pan.pan.setTargetAtTime).toHaveBeenLastCalledWith(0.5, 1, 0.08); expect(convolver.buffer).toBeDefined();
    runtime.setMuted(true); expect(f.nodes[0]?.gain.value).toBe(0); await runtime.dispose(); expect(convolver.disconnect).toHaveBeenCalled();
    expect(() => createWebAudioRuntime({ featureEnabled: true, roomImpulseResponse: { duration: 100, length: 100, numberOfChannels: 2 } })).toThrow();
  });
  it("rejects overlapping transitions, retries missing assets and cleans fade timers", async () => {
    vi.useFakeTimers(); let finish!: (bytes: ArrayBuffer) => void;
    const f = fixture({ fetchAsset: () => new Promise(resolve => { finish = resolve; }) }); await f.runtime.activate(true);
    const layer = { layerId: "score", asset: { assetId: "score", kind: "buffer" as const, uri: "/music.wav" } };
    const pending = f.runtime.setMusicState({ stateId: "first", layers: [layer] });
    await expect(f.runtime.setMusicState({ stateId: "overlap", layers: [] })).rejects.toThrow(/BUSY/u);
    finish(new ArrayBuffer(8)); await pending;
    await f.runtime.setMusicState({ stateId: "silence", transitionSeconds: 0.1, layers: [] }); expect(f.runtime.snapshot().activeVoices).toBe(1);
    await vi.advanceTimersByTimeAsync(100); expect(f.runtime.snapshot().activeVoices).toBe(0);
    const next = f.runtime.setMusicState({ stateId: "return", layers: [layer] }); await next;
    await f.runtime.execute({ type: "stop", commandId: "fade", category: "music", priority: "normal", issuedAtEpochMs: 100, bus: "music", fadeSeconds: 0.1 });
    await vi.advanceTimersByTimeAsync(100); expect(f.runtime.snapshot().activeVoices).toBe(0);
    await f.runtime.dispose(); expect(await f.runtime.setMusicState({ stateId: "after-disposal", layers: [] })).toEqual([]);
  });
  it("rejects native exceptions and invalid preferences without mutating output", async () => {
    const f = fixture(); f.context.state = "suspended"; f.context.resume = () => { throw new Error("private device error"); };
    expect((await f.runtime.activate(true)).status).toBe("unavailable");
    f.context.state = "running"; await f.runtime.activate(true);
    const base = { category: "system" as const, priority: "normal" as const, issuedAtEpochMs: 100 };
    expect((await f.runtime.execute({ ...base, commandId: "old", type: "pause", deadlineEpochMs: 99 })).status).toBe("expired");
    expect((await f.runtime.execute({ ...base, commandId: "bad", type: "update-bus", bus: "music", volume: NaN })).status).toBe("failed");
    f.runtime.setFlags({ foundation: false }); expect((await f.runtime.execute({ ...base, commandId: "off", type: "resume" })).status).toBe("disabled");
    await f.runtime.dispose();
  });
  it("preserves non-audio fallback and recovers a failed authored layer", async () => {
    let fail = true; const f = fixture({ fetchAsset: async () => { if (fail) throw new Error("secret provider detail"); return new ArrayBuffer(8); }, onTelemetry: () => { throw new Error("observer"); } });
    await f.runtime.activate(true); const state = { stateId: "retry", layers: [{ layerId: "bed", asset: { assetId: "bed", kind: "buffer" as const, uri: "/bed.wav" } }] };
    expect((await f.runtime.setMusicState(state))[0]?.status).toBe("failed"); fail = false; expect((await f.runtime.setMusicState(state))[0]?.status).toBe("played");
    expect(() => f.runtime.updateSpatial("missing", { gain: 1, pan: 0, lowPassHz: 2000, spread: 2 })).toThrow();
    await f.runtime.dispose();
  });
});
