import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlayGameAudioCommand } from "@plasius/game-audio";
import {
  createWebAudioRuntime,
  type CreateWebAudioRuntimeOptions,
  type WebAudioRuntime,
} from "../src/index.js";
import {
  FakeContext,
  FakeMedia,
  deferred,
  directGain,
  flushAsync,
  hasRoute,
} from "./fake-web-audio.js";

function play(
  commandId: string,
  overrides: Partial<PlayGameAudioCommand> = {},
): PlayGameAudioCommand {
  return {
    type: "play",
    commandId,
    category: "sfx",
    priority: "normal",
    issuedAtEpochMs: 100,
    asset: { assetId: "sample", kind: "buffer", uri: "/sample.wav" },
    ...overrides,
  };
}

const ownedRuntimes: WebAudioRuntime[] = [];

function setup(options: Partial<CreateWebAudioRuntimeOptions> = {}) {
  const context = new FakeContext();
  const media: FakeMedia[] = [];
  const fetchAsset = vi.fn(async (_uri: string, _signal: AbortSignal) => new ArrayBuffer(16));
  const mediaElementFactory = vi.fn(() => {
    const element = new FakeMedia();
    media.push(element);
    return element;
  });
  const runtime = createWebAudioRuntime({
    featureEnabled: true,
    contextFactory: () => context,
    mediaElementFactory,
    fetchAsset,
    now: () => 100,
    ...options,
  });
  ownedRuntimes.push(runtime);
  return { runtime, context, fetchAsset, media, mediaElementFactory };
}

afterEach(async () => {
  await Promise.all(ownedRuntimes.splice(0).map((runtime) => runtime.dispose()));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("independent game-audio buses and speech", () => {
  it("routes each category through its own volume and the shared master exactly once", async () => {
    const { runtime, context } = setup();
    runtime.setBusVolume("music", 0.4);
    runtime.setBusVolume("sfx", 0.7);
    runtime.setBusVolume("master", 0.5);
    await runtime.activate(true);
    await runtime.execute(play("music", { category: "music" }));
    await runtime.execute(play("effect"));
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(0.2);
    expect(directGain(context.sources[1]!, context.destination)).toBeCloseTo(0.35);

    runtime.setBusVolume("music", 0.2);
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(0.1);
    expect(directGain(context.sources[1]!, context.destination)).toBeCloseTo(0.35);
    runtime.setMuted(true);
    expect(directGain(context.sources[1]!, context.destination)).toBe(0);
    runtime.setMuted(false);
    expect(directGain(context.sources[1]!, context.destination)).toBeCloseTo(0.35);
  });

  it("keeps ducking until the final overlapping speech voice ends and preserves chosen music volume", async () => {
    const { runtime, context } = setup();
    await runtime.activate(true);
    runtime.setBusVolume("music", 0.6);
    await runtime.execute(play("score", { category: "music" }));
    await runtime.execute(play("speaker-one", { category: "dialogue" }));
    const duckedGain = directGain(context.sources[0]!, context.destination);
    expect(duckedGain).toBeGreaterThan(0);
    expect(duckedGain).toBeLessThan(0.6);
    await runtime.execute(play("speaker-two", { category: "tts", asset: { assetId: "speech", kind: "tts", uri: "/speech.wav" } }));
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(duckedGain);
    context.sources[1]!.onended?.();
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(duckedGain);
    context.sources[2]!.onended?.();
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(0.6);
  });

  it("honours an explicit bus override when stopping a category", async () => {
    const { runtime, context } = setup();
    await runtime.activate(true);
    await runtime.execute(play("dialogue-as-system", { category: "dialogue", bus: "system" }));
    await runtime.execute(play("effect"));
    const result = await runtime.execute({
      type: "stop", commandId: "stop-system", category: "system", priority: "normal",
      issuedAtEpochMs: 100, bus: "system",
    });
    expect(result.affectedVoices).toBe(1);
    expect(context.sources[0]!.stop).toHaveBeenCalledOnce();
    expect(context.sources[1]!.stop).not.toHaveBeenCalled();
  });

  it("emits the supplied subtitle in muted fallback without creating audio resources", async () => {
    const onCaption = vi.fn();
    const { runtime, context } = setup({ muted: true, onCaption });
    expect((await runtime.execute(play("spoken", { category: "dialogue", caption: "The gate is opening." }))).status).toBe("muted");
    expect(onCaption).toHaveBeenCalledWith(expect.objectContaining({
      commandId: "spoken", status: "muted", caption: "The gate is opening.",
    }));
    expect(context.createBufferSource).not.toHaveBeenCalled();
  });

  it("contains presentation callback failures without misreporting or leaking successful audio", async () => {
    const { runtime, context } = setup({ onCaption: () => { throw new Error("synthetic subtitle failure"); } });
    await runtime.activate(true);
    expect((await runtime.execute(play("spoken"))).status).toBe("played");
    expect(runtime.stopAll()).toBe(1);
    expect(context.sources[0]!.disconnect).toHaveBeenCalled();
  });
});

describe("world-space playback and material filtering", () => {
  it("positions sources with HRTF and changes material loss without applying distance attenuation twice", async () => {
    const { runtime, context } = setup();
    await runtime.activate(true);
    const response = await runtime.execute(play("fountain", {
      category: "ambient",
      spatial: {
        position: [4, 2, -8], orientation: [0, 0, -1],
        refDistanceMeters: 2, maxDistanceMeters: 40, rolloffFactor: 1,
        coneInnerAngle: 90, coneOuterAngle: 180, coneOuterGain: 0.3,
      },
      playback: { volume: 0.8, loop: true },
    }));
    expect(response.status).toBe("played");
    const panner = context.panners[0]!;
    expect(panner.panningModel).toBe("HRTF");
    expect([panner.positionX.value, panner.positionY.value, panner.positionZ.value]).toEqual([4, 2, -8]);
    expect(panner.refDistance).toBe(2);
    expect(panner.maxDistance).toBe(40);
    expect(panner.coneOuterGain).toBe(0.3);
    expect(hasRoute(context.sources[0]!, panner)).toBe(true);
    expect(context.sources[0]!.loop).toBe(true);
    runtime.applyOcclusion("fountain", { gain: 0.25, lowPassHz: 900 });
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(0.2);
    expect(context.filters.some((filter) => filter.frequency.value === 900)).toBe(true);
    runtime.setEmitterPose("fountain", [-3, 1, 5], [1, 0, 0]);
    expect([panner.positionX.value, panner.positionY.value, panner.positionZ.value]).toEqual([-3, 1, 5]);
    expect([panner.orientationX.value, panner.orientationY.value, panner.orientationZ.value]).toEqual([1, 0, 0]);
  });

  it("updates listener position and heading in the same coordinate system", async () => {
    const { runtime, context } = setup();
    runtime.setListenerPose({ position: [10, 2, -3], forward: [1, 0, 0], up: [0, 1, 0] });
    await runtime.activate(true);
    expect([context.listener.positionX.value, context.listener.positionY.value, context.listener.positionZ.value]).toEqual([10, 2, -3]);
    expect([context.listener.forwardX.value, context.listener.forwardY.value, context.listener.forwardZ.value]).toEqual([1, 0, 0]);
    runtime.setListenerPose({ position: [0, 1, 4], forward: [0, 0, -1], up: [0, 1, 0] });
    expect(context.listener.positionZ.value).toBe(4);
    expect(context.listener.forwardZ.value).toBe(-1);
  });

  it("rolls back occlusion without destroying positional playback", async () => {
    const { runtime, context } = setup();
    await runtime.activate(true);
    await runtime.execute(play("steps", { spatial: { position: [8, 0, 0] } }));
    runtime.applyOcclusion("steps", { gain: 0.1, lowPassHz: 800 });
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(0.1);
    runtime.setOcclusionEnabled(false);
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(1);
    expect(context.filters[0]!.frequency.value).toBeGreaterThan(15_000);
    expect(hasRoute(context.sources[0]!, context.panners[0]!)).toBe(true);
    runtime.applyOcclusion("steps", { gain: 0.01, lowPassHz: 300 });
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(1);
    runtime.setOcclusionEnabled(true);
    runtime.applyOcclusion("steps", { gain: 0.5, lowPassHz: 2_000 });
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(0.5);
  });

  it("honours explicit non-occluding sources and safely clips fully blocked sources", async () => {
    const { runtime, context } = setup();
    await runtime.activate(true);
    await runtime.execute(play("narration", { spatial: { position: [2, 0, 0], occlusion: false } }));
    expect(runtime.applyOcclusion("narration", { gain: 0, lowPassHz: 20, hardClipped: true })).toBe(false);
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(1);
    await runtime.execute(play("hidden", { spatial: { position: [2, 0, 0] } }));
    runtime.applyOcclusion("hidden", { gain: 0.5, lowPassHz: 500, hardClipped: true });
    expect(directGain(context.sources[1]!, context.destination)).toBe(0);
    expect(runtime.applyOcclusion("unknown", { gain: 0.5, lowPassHz: 500 })).toBe(false);
    expect(runtime.setEmitterPose("unknown", [0, 0, 0])).toBe(false);
  });

  it("validates material estimates and listener bases before writing invalid AudioParams", async () => {
    const { runtime, context } = setup();
    await runtime.activate(true);
    await runtime.execute(play("effect", { spatial: { position: [2, 0, 0] } }));
    expect(() => runtime.applyOcclusion("effect", { gain: Number.NaN, lowPassHz: 500 })).toThrow();
    expect(() => runtime.applyOcclusion("effect", { gain: 0.5, lowPassHz: -1 })).toThrow();
    expect(() => runtime.applyOcclusion("effect", { gain: 0.5, lowPassHz: 500, reverbSend: 2 })).toThrow();
    expect(() => runtime.setListenerPose({ position: [0, 0, 0], forward: [0, 0, 0] })).toThrow();
    expect(() => runtime.setListenerPose({ position: [0, 0, 0], forward: [0, 1, 0], up: [0, 1, 0] })).toThrow();
    expect(() => runtime.setEmitterPose("effect", [Number.POSITIVE_INFINITY, 0, 0])).toThrow();
    runtime.applyOcclusion("effect", { gain: 0.5, lowPassHz: 1_000_000 });
    expect(context.filters[0]!.frequency.value).toBeLessThanOrEqual(context.sampleRate / 2);
  });

  it("avoids panners for ordinary music, UI sounds and ambient beds", async () => {
    const { runtime, context } = setup();
    await runtime.activate(true);
    for (const category of ["music", "ui", "ambient"] as const) {
      await runtime.execute(play(category, { category }));
    }
    expect(context.panners).toHaveLength(0);
    expect(context.sources).toHaveLength(3);
  });

  it("uses audio-clock timing for looping buffers and synchronised music stems", async () => {
    const { runtime, context } = setup();
    await runtime.activate(true);
    const response = await runtime.execute(play("stem", {
      category: "music",
      asset: { assetId: "stem", kind: "music-stem", uri: "/stem.wav" },
      playback: {
        startDelaySeconds: 0.5, offsetSeconds: 0.2, durationSeconds: 2,
        loop: true, loopStartSeconds: 0.1, loopEndSeconds: 0.8, playbackRate: 1.25,
      },
    }));
    expect(response.status).toBe("played");
    expect(context.sources[0]!.start).toHaveBeenCalledWith(2.5, 0.2, 2);
    expect(context.sources[0]!.loopStart).toBe(0.1);
    expect(context.sources[0]!.loopEnd).toBe(0.8);
    expect(context.sources[0]!.playbackRate.value).toBe(1.25);
  });

  it("does not route reverberation around category mute", async () => {
    const { runtime, context } = setup();
    await runtime.activate(true);
    runtime.setReverbImpulseResponse({ length: 48_000, numberOfChannels: 2, sampleRate: 48_000 });
    await runtime.execute(play("cave", { category: "ambient", playback: { reverbSend: 0.5 } }));
    expect(context.convolvers.some((node) => node.buffer !== null)).toBe(true);
    expect(context.convolvers.some((node) => hasRoute(context.sources[0]!, node))).toBe(true);
    runtime.setBusVolume("ambient", 0);
    expect(directGain(context.sources[0]!, context.destination)).toBe(0);
    // The parent bus is upstream of the shared reverb, or a per-bus wet gain is muted.
    const activeInputs = context.convolvers.filter((node) => hasRoute(context.sources[0]!, node));
    for (const convolver of activeInputs) expect(directGain(context.sources[0]!, convolver)).toBe(0);
    runtime.setReverbImpulseResponse(null);
  });

  it("retires old room responses after their crossfade and disconnects every response on disposal", async () => {
    vi.useFakeTimers();
    const { runtime, context } = setup();
    await runtime.activate(true);
    const impulse = { duration: 1, numberOfChannels: 2, sampleRate: 48_000 };
    runtime.setReverbImpulseResponse(impulse);
    runtime.setReverbImpulseResponse({ ...impulse, duration: 2 });
    expect(context.convolvers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(250);
    expect(context.convolvers[0]!.disconnect).toHaveBeenCalled();
    await runtime.dispose();
    expect(context.convolvers[1]!.disconnect).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects incompatible impulse responses without replacing the current room", async () => {
    const { runtime, context } = setup();
    await runtime.activate(true);
    const impulse = { duration: 1, numberOfChannels: 2, sampleRate: 48_000 };
    runtime.setReverbImpulseResponse(impulse);
    expect(() => runtime.setReverbImpulseResponse({ ...impulse, sampleRate: 44_100 })).toThrow();
    expect(() => runtime.setReverbImpulseResponse({ ...impulse, numberOfChannels: 3 })).toThrow();
    expect(() => runtime.setReverbImpulseResponse({ ...impulse, duration: 30 })).toThrow();
    expect(context.convolvers).toHaveLength(1);
    expect(context.convolvers[0]!.buffer).toBe(impulse);
  });
});

describe("long-form streaming", () => {
  it("streams through the selected bus without downloading and decoding the whole asset", async () => {
    const { runtime, context, fetchAsset, media } = setup();
    await runtime.activate(true);
    runtime.setBusVolume("music", 0.4);
    const response = await runtime.execute(play("music-stream", {
      category: "music",
      asset: { assetId: "score", kind: "stream", uri: "https://audio.example.test/score.ogg" },
      playback: { loop: true, offsetSeconds: 5, playbackRate: 1.1 },
    }));
    expect(response.status).toBe("played");
    expect(fetchAsset).not.toHaveBeenCalled();
    expect(context.decodeAudioData).not.toHaveBeenCalled();
    expect(media[0]!.crossOrigin).toBe("anonymous");
    expect(media[0]!.loop).toBe(true);
    expect(media[0]!.currentTime).toBe(5);
    expect(media[0]!.playbackRate).toBe(1.1);
    expect(media[0]!.play).toHaveBeenCalledOnce();
    expect(directGain(context.mediaSources[0]!, context.destination)).toBeCloseTo(0.4);
    runtime.stopAll();
    expect(media[0]!.pause).toHaveBeenCalled();
    expect(context.mediaSources[0]!.disconnect).toHaveBeenCalled();
  });

  it("releases the voice when media playback rejects and permits a later retry", async () => {
    const failedMedia = new FakeMedia();
    failedMedia.play.mockRejectedValueOnce(new Error("synthetic playback rejection"));
    const { runtime, context } = setup({ mediaElementFactory: () => failedMedia, maximumVoices: 1 });
    await runtime.activate(true);
    const command = play("stream", { category: "music", asset: { assetId: "score", kind: "stream", uri: "/score.ogg" } });
    expect((await runtime.execute(command)).status).toBe("failed");
    expect(context.mediaSources[0]!.disconnect).toHaveBeenCalled();
    expect((await runtime.execute(play("replacement"))).status).toBe("played");
  });

  it("does not restore a stopped stream when its play promise resolves late", async () => {
    const started = deferred<void>();
    const element = new FakeMedia();
    element.play.mockImplementation(() => started.promise);
    const { runtime, context } = setup({ mediaElementFactory: () => element });
    await runtime.activate(true);
    const pending = runtime.execute(play("stream", { category: "music", asset: { assetId: "score", kind: "stream", uri: "/score.ogg" } }));
    await flushAsync();
    runtime.stopAll();
    started.resolve();
    expect((await pending).status).not.toBe("played");
    expect(element.pause).toHaveBeenCalled();
    expect(context.mediaSources[0]!.disconnect).toHaveBeenCalled();
    expect(runtime.stopAll()).toBe(0);
  });
});

describe("bounded asynchronous command lifetime", () => {
  it("deduplicates concurrent loads while creating a distinct source for each playback", async () => {
    const bytes = deferred<ArrayBuffer>();
    const fetchAsset = vi.fn(() => bytes.promise);
    const { runtime, context } = setup({ fetchAsset });
    await runtime.activate(true);
    const one = runtime.execute(play("one"));
    const two = runtime.execute(play("two"));
    await flushAsync();
    expect(fetchAsset).toHaveBeenCalledOnce();
    bytes.resolve(new ArrayBuffer(16));
    expect((await one).status).toBe("played");
    expect((await two).status).toBe("played");
    expect(context.decodeAudioData).toHaveBeenCalledOnce();
    expect(context.sources).toHaveLength(2);
  });

  it("reserves capacity before awaiting a download", async () => {
    const bytes = deferred<ArrayBuffer>();
    const fetchAsset = vi.fn(() => bytes.promise);
    const { runtime, context } = setup({ fetchAsset, maximumVoices: 1 });
    await runtime.activate(true);
    const pending = runtime.execute(play("one"));
    expect((await runtime.execute(play("two"))).status).toBe("dropped-limit");
    expect(fetchAsset).toHaveBeenCalledOnce();
    bytes.resolve(new ArrayBuffer(16));
    expect((await pending).status).toBe("played");
    expect(context.sources).toHaveLength(1);
  });

  it("rejects a duplicate command while pending and while playing without orphaning its source", async () => {
    const bytes = deferred<ArrayBuffer>();
    const fetchAsset = vi.fn(() => bytes.promise);
    const { runtime, context } = setup({ fetchAsset });
    await runtime.activate(true);
    const pending = runtime.execute(play("same"));
    expect((await runtime.execute(play("same"))).status).not.toBe("played");
    bytes.resolve(new ArrayBuffer(16));
    expect((await pending).status).toBe("played");
    expect((await runtime.execute(play("same"))).status).not.toBe("played");
    expect(fetchAsset).toHaveBeenCalledOnce();
    expect(context.sources).toHaveLength(1);
    expect(runtime.stopAll()).toBe(1);
  });

  it("stops a command before its download completes without cancelling another consumer", async () => {
    const bytes = deferred<ArrayBuffer>();
    const { runtime, context } = setup({ fetchAsset: () => bytes.promise });
    await runtime.activate(true);
    const one = runtime.execute(play("one"));
    const two = runtime.execute(play("two"));
    const stopped = await runtime.execute({ type: "stop", commandId: "stop-one", targetCommandId: "one", category: "sfx", priority: "normal", issuedAtEpochMs: 100 });
    expect(stopped.affectedVoices).toBe(1);
    bytes.resolve(new ArrayBuffer(16));
    expect((await one).status).not.toBe("played");
    expect((await two).status).toBe("played");
    expect(context.sources).toHaveLength(1);
  });

  it("honours stopAll even if an injected fetch ignores its abort signal", async () => {
    const bytes = deferred<ArrayBuffer>();
    const { runtime, context } = setup({ fetchAsset: () => bytes.promise });
    await runtime.activate(true);
    const pending = runtime.execute(play("late"));
    expect(runtime.stopAll()).toBe(1);
    bytes.resolve(new ArrayBuffer(16));
    expect((await pending).status).not.toBe("played");
    expect(context.sources).toHaveLength(0);
  });

  it("does not resurrect a muted pending voice after unmuting", async () => {
    const bytes = deferred<ArrayBuffer>();
    const { runtime, context } = setup({ fetchAsset: () => bytes.promise });
    await runtime.activate(true);
    const pending = runtime.execute(play("late"));
    runtime.setMuted(true);
    runtime.setMuted(false);
    bytes.resolve(new ArrayBuffer(16));
    expect((await pending).status).not.toBe("played");
    expect(context.sources).toHaveLength(0);
  });

  it("rechecks a deadline after decoding", async () => {
    const bytes = deferred<ArrayBuffer>();
    let now = 100;
    const { runtime, context } = setup({ fetchAsset: () => bytes.promise, now: () => now });
    await runtime.activate(true);
    const pending = runtime.execute(play("late", { deadlineEpochMs: 120 }));
    now = 121;
    bytes.resolve(new ArrayBuffer(16));
    expect((await pending).status).toBe("expired");
    expect(context.sources).toHaveLength(0);
  });

  it("remotely disables active and pending playback and can be re-enabled", async () => {
    const bytes = deferred<ArrayBuffer>();
    const { runtime, context } = setup({ fetchAsset: (uri) => uri === "/slow.wav" ? bytes.promise : Promise.resolve(new ArrayBuffer(16)) });
    await runtime.activate(true);
    await runtime.execute(play("active"));
    const pending = runtime.execute(play("late", { asset: { assetId: "slow", kind: "buffer", uri: "/slow.wav" } }));
    runtime.setFeatureEnabled(false);
    expect(context.sources[0]!.stop).toHaveBeenCalled();
    bytes.resolve(new ArrayBuffer(16));
    expect((await pending).status).not.toBe("played");
    expect((await runtime.execute(play("disabled"))).status).toBe("disabled");
    runtime.setFeatureEnabled(true);
    await runtime.activate(true);
    expect((await runtime.execute(play("enabled"))).status).toBe("played");
  });

  it("does not play or repopulate resources after disposal during decode", async () => {
    const decoded = deferred<unknown>();
    const { runtime, context } = setup();
    context.decodeAudioData.mockImplementation(() => decoded.promise);
    await runtime.activate(true);
    const pending = runtime.execute(play("late"));
    await flushAsync();
    expect(context.decodeAudioData).toHaveBeenCalledOnce();
    await runtime.dispose();
    decoded.resolve({ duration: 1, length: 48_000, numberOfChannels: 1 });
    expect((await pending).status).not.toBe("played");
    expect(context.sources).toHaveLength(0);
    expect(context.close).toHaveBeenCalledOnce();
    expect(runtime.stopAll()).toBe(0);
  });

  it("times out a fetch implementation that does not reject on abort", async () => {
    vi.useFakeTimers();
    const bytes = deferred<ArrayBuffer>();
    const { runtime, context } = setup({ fetchAsset: () => bytes.promise, fetchTimeoutMs: 100 });
    await runtime.activate(true);
    const pending = runtime.execute(play("timeout"));
    await vi.advanceTimersByTimeAsync(101);
    expect((await pending).status).toBe("failed");
    expect(context.sources).toHaveLength(0);
    bytes.resolve(new ArrayBuffer(16));
    await flushAsync();
    expect(context.sources).toHaveLength(0);
  });

  it("steals a background voice for critical audio and protects equal or higher priorities", async () => {
    const { runtime, context } = setup({ maximumVoices: 1 });
    await runtime.activate(true);
    await runtime.execute(play("background", { priority: "background", category: "ambient" }));
    expect((await runtime.execute(play("critical", { priority: "critical", category: "system" }))).status).toBe("played");
    expect(context.sources[0]!.stop).toHaveBeenCalledOnce();
    expect((await runtime.execute(play("normal"))).status).toBe("dropped-limit");
    expect((await runtime.execute(play("another-critical", { priority: "critical" }))).status).toBe("dropped-limit");
  });

  it("releases failed starts so a subsequent command can use the voice slot", async () => {
    const { runtime, context } = setup({ maximumVoices: 1 });
    await runtime.activate(true);
    const originalCreateSource = context.createBufferSource.getMockImplementation()!;
    context.createBufferSource.mockImplementationOnce(() => {
      const source = originalCreateSource();
      source.start.mockImplementation(() => { throw new Error("synthetic source start failure"); });
      return source;
    });
    expect((await runtime.execute(play("broken"))).status).toBe("failed");
    expect(context.sources[0]!.disconnect).toHaveBeenCalled();
    expect((await runtime.execute(play("replacement"))).status).toBe("played");
  });

  it("releases all per-voice graph nodes on natural completion", async () => {
    const { runtime, context } = setup({ maximumVoices: 1 });
    await runtime.activate(true);
    await runtime.execute(play("finished", { spatial: { position: [2, 0, 0] } }));
    const ended = context.sources[0]!.onended!;
    ended();
    ended();
    expect(context.sources[0]!.disconnect).toHaveBeenCalled();
    expect(context.panners[0]!.disconnect).toHaveBeenCalled();
    expect(context.filters[0]!.disconnect).toHaveBeenCalled();
    expect(runtime.stopAll()).toBe(0);
    expect((await runtime.execute(play("replacement"))).status).toBe("played");
  });
});

describe("activation and invalid input fallback", () => {
  it("converts positions to metres consistently for the source and listener", async () => {
    const { runtime, context } = setup({ metersPerUnit: 0.01 });
    runtime.setListenerPose({ position: [100, 200, 300] });
    await runtime.activate(true);
    await runtime.execute(play("centimetres", { spatial: { position: [-200, 500, 100] } }));
    expect([context.listener.positionX.value, context.listener.positionY.value, context.listener.positionZ.value]).toEqual([1, 2, 3]);
    expect([context.panners[0]!.positionX.value, context.panners[0]!.positionY.value, context.panners[0]!.positionZ.value]).toEqual([-2, 5, 1]);
    runtime.setEmitterPose("centimetres", [400, 0, -100]);
    expect(context.panners[0]!.positionX.value).toBe(4);
    expect(context.panners[0]!.positionZ.value).toBe(-1);
  });

  it("never claims readiness if resume leaves the browser context suspended", async () => {
    const { runtime, context } = setup();
    context.resume.mockImplementation(async () => {});
    expect((await runtime.activate(true)).status).not.toBe("ready");
    expect((await runtime.execute(play("blocked"))).status).not.toBe("played");
  });

  it("does not claim readiness when disposed during an in-flight resume", async () => {
    const resumed = deferred<void>();
    const { runtime, context } = setup();
    context.resume.mockImplementation(() => resumed.promise);
    const pending = runtime.activate(true);
    await runtime.dispose();
    resumed.resolve();
    expect((await pending).status).not.toBe("ready");
  });

  it("releases voices belonging to a closed context before replacing its graph", async () => {
    const original = new FakeContext();
    const replacement = new FakeContext();
    const contextFactory = vi.fn().mockReturnValueOnce(original).mockReturnValueOnce(replacement);
    const { runtime } = setup({ contextFactory, maximumVoices: 1 });
    await runtime.activate(true);
    await runtime.execute(play("old-context"));
    original.state = "closed";
    expect((await runtime.activate(true)).status).toBe("ready");
    expect(runtime.getSnapshot().activeVoices).toBe(0);
    expect(original.sources[0]!.disconnect).toHaveBeenCalled();
    expect((await runtime.execute(play("new-context"))).status).toBe("played");
    expect(replacement.sources).toHaveLength(1);
  });

  it("recovers after an initial graph-construction failure instead of retaining an unusable context", async () => {
    const { runtime, context } = setup();
    context.createGain.mockImplementationOnce(() => { throw new Error("synthetic graph allocation failure"); });
    expect((await runtime.activate(true)).status).toBe("unavailable");
    expect((await runtime.activate(true)).status).toBe("ready");
    expect((await runtime.execute(play("retry-after-allocation-failure"))).status).toBe("played");
  });

  it("rejects invalid per-source transforms before allocating or loading audio", async () => {
    const { runtime, fetchAsset } = setup();
    await runtime.activate(true);
    expect((await runtime.execute(play("invalid", { spatial: { position: [Number.NaN, 0, 0] } }))).status).toBe("failed");
    expect((await runtime.execute(play("bad-volume", { playback: { volume: -1 } }))).status).toBe("failed");
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it("keeps diagnostics free of audio URLs and subtitle text", async () => {
    const { runtime } = setup();
    await runtime.activate(true);
    await runtime.execute(play("spoken", { caption: "Private utterance marker.", asset: { assetId: "speech", kind: "buffer", uri: "/private-audio-marker.wav" } }));
    const diagnostic = JSON.stringify(runtime.getSnapshot());
    expect(diagnostic).not.toContain("Private utterance marker");
    expect(diagnostic).not.toContain("private-audio-marker");
  });

  it.each([
    { maximumVoices: 0 },
    { maximumCachedAssets: 1.5 },
    { maximumDecodedBytes: -1 },
    { maximumAssetBytes: 0 },
    { fetchTimeoutMs: Number.POSITIVE_INFINITY },
    { metersPerUnit: 0 },
    { smoothingSeconds: Number.NaN },
  ])("rejects invalid runtime budgets or coordinate scale %j", (options) => {
    expect(() => setup(options)).toThrow();
  });

  it("rejects unsafe volume changes without modifying existing playback", async () => {
    const { runtime, context } = setup();
    await runtime.activate(true);
    await runtime.execute(play("effect"));
    for (const volume of [-1, 2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => runtime.setBusVolume("sfx", volume)).toThrow();
    }
    expect(directGain(context.sources[0]!, context.destination)).toBeCloseTo(1);
  });
});

describe("decoded audio memory budget", () => {
  it("refuses a small compressed file whose decoded PCM exceeds the configured budget", async () => {
    const { runtime, context } = setup({ maximumDecodedBytes: 192_000 });
    context.decodeAudioData.mockResolvedValue({ duration: 2, length: 96_000, numberOfChannels: 2 });
    await runtime.activate(true);
    expect((await runtime.execute(play("too-large"))).status).toBe("failed");
    expect(context.sources).toHaveLength(0);
    expect(runtime.getSnapshot()).toMatchObject({ activeVoices: 0, pendingVoices: 0, cachedAssets: 0, cachedBytes: 0 });
  });

  it("bounds retained decoded PCM separately from compressed transfer bytes", async () => {
    const { runtime, fetchAsset } = setup({ maximumDecodedBytes: 192_000, maximumAssetBytes: 32 });
    await runtime.activate(true);
    await runtime.execute(play("first", { asset: { assetId: "first", kind: "buffer", uri: "/first.wav" } }));
    runtime.stopAll();
    expect(runtime.getSnapshot().cachedBytes).toBe(192_000);
    await runtime.execute(play("second", { asset: { assetId: "second", kind: "buffer", uri: "/second.wav" } }));
    runtime.stopAll();
    expect(runtime.getSnapshot()).toMatchObject({ cachedAssets: 1, cachedBytes: 192_000 });
    await runtime.execute(play("first-again", { asset: { assetId: "first", kind: "buffer", uri: "/first.wav" } }));
    expect(fetchAsset).toHaveBeenCalledTimes(3);
    await runtime.dispose();
    expect(runtime.getSnapshot()).toMatchObject({ cachedAssets: 0, cachedBytes: 0, activeVoices: 0, pendingVoices: 0, disposed: true });
  });

  it("evicts the least recently used asset when the entry cap is reached", async () => {
    const { runtime, fetchAsset } = setup({ maximumCachedAssets: 2 });
    await runtime.activate(true);
    async function playAndStop(id: string, assetId: string) {
      await runtime.execute(play(id, { asset: { assetId, kind: "buffer", uri: `/${assetId}.wav` } }));
      runtime.stopAll();
    }
    await playAndStop("a-first", "a");
    await playAndStop("b-first", "b");
    await playAndStop("a-use", "a");
    await playAndStop("c-first", "c");
    expect(runtime.getSnapshot().cachedAssets).toBe(2);
    await playAndStop("a-retained", "a");
    expect(fetchAsset).toHaveBeenCalledTimes(3);
    await playAndStop("b-evicted", "b");
    expect(fetchAsset).toHaveBeenCalledTimes(4);
  });

  it("does not retain failed requests and permits retrying the same asset", async () => {
    const fetchAsset = vi.fn(async () => new ArrayBuffer(16));
    fetchAsset.mockRejectedValueOnce(new Error("synthetic temporary download failure"));
    const { runtime } = setup({ fetchAsset });
    await runtime.activate(true);
    expect((await runtime.execute(play("failed"))).status).toBe("failed");
    expect(runtime.getSnapshot()).toMatchObject({ pendingVoices: 0, cachedAssets: 0 });
    expect((await runtime.execute(play("retry"))).status).toBe("played");
    expect(fetchAsset).toHaveBeenCalledTimes(2);
  });
});

describe("native asset transfer boundary", () => {
  it("fetches with omitted credentials and streams a bounded response before decoding", async () => {
    const nativeFetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4])));
    vi.stubGlobal("fetch", nativeFetch);
    const { runtime, context } = setup({ fetchAsset: undefined, maximumAssetBytes: 32 });
    await runtime.activate(true);
    expect((await runtime.execute(play("native-fetch"))).status).toBe("played");
    expect(nativeFetch).toHaveBeenCalledWith("/sample.wav", expect.objectContaining({ credentials: "omit", signal: expect.any(AbortSignal) }));
    expect(context.decodeAudioData).toHaveBeenCalledWith(expect.any(ArrayBuffer));
  });

  it("rejects failed HTTP responses without attempting to decode them", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    const { runtime, context } = setup({ fetchAsset: undefined });
    await runtime.activate(true);
    expect((await runtime.execute(play("missing"))).status).toBe("failed");
    expect(context.decodeAudioData).not.toHaveBeenCalled();
  });

  it("checks both declared length and actual streamed bytes against the transfer budget", async () => {
    const cancel = vi.fn();
    const nativeFetch = vi.fn()
      .mockResolvedValueOnce(new Response(new Uint8Array(1), { headers: { "content-length": "1" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array(1), { headers: { "content-length": "100" } }))
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array(33)); },
        cancel,
      })));
    vi.stubGlobal("fetch", nativeFetch);
    const { runtime, context } = setup({ fetchAsset: undefined, maximumAssetBytes: 32 });
    await runtime.activate(true);
    expect((await runtime.execute(play("okay"))).status).toBe("played");
    runtime.stopAll();
    expect((await runtime.execute(play("declared", { asset: { assetId: "declared", kind: "buffer", uri: "/declared.wav" } }))).status).toBe("failed");
    expect((await runtime.execute(play("actual", { asset: { assetId: "actual", kind: "buffer", uri: "/actual.wav" } }))).status).toBe("failed");
    expect(context.decodeAudioData).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });
});
