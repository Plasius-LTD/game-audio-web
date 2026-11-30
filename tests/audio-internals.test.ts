import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameAudioAssetRef, PlayGameAudioCommand } from "@plasius/game-audio";
import { AudioAssetCache, abortable, validAudioUri } from "../src/audio-assets.js";
import { AudioMixerGraph, validVector } from "../src/audio-graph.js";
import { FakeContext, deferred, directGain, flushAsync } from "./fake-web-audio.js";

const mixers: AudioMixerGraph[] = [];
const caches: AudioAssetCache[] = [];
const asset: GameAudioAssetRef = { assetId: "test", kind: "buffer", uri: "/test.ogg" };
const command: PlayGameAudioCommand = {
  type: "play", commandId: "test", category: "sfx", priority: "normal",
  issuedAtEpochMs: 1, asset, spatial: { position: [0, 0, 0] },
};

function setupMixer(context = new FakeContext()) {
  const mixer = new AudioMixerGraph(context, 0.03, 1, true);
  mixers.push(mixer);
  return { mixer, context };
}

function setupCache(context = new FakeContext()) {
  const cache = new AudioAssetCache({
    maximumAssets: 2, maximumEncodedBytes: 1024, maximumDecodedBytes: 1024 * 1024,
    timeoutMs: 5000, fetchAsset: async () => new ArrayBuffer(16),
  });
  caches.push(cache);
  return { cache, context };
}

afterEach(() => {
  for (const mixer of mixers.splice(0)) mixer.dispose();
  for (const cache of caches.splice(0)) cache.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("audio graph integrity", () => {
  it("rejects sparse vectors before changing any audio parameter", () => {
    expect(validVector(new Array<number>(3))).toBe(false);
    const { mixer, context } = setupMixer();
    expect(() => mixer.setListener({ position: new Array(3) as unknown as readonly [number, number, number] })).toThrow();
    expect(context.listener.positionX.setValueAtTime).not.toHaveBeenCalled();
  });

  it("preserves the latest emitter orientation on a position-only update", () => {
    const { mixer } = setupMixer();
    const voice = mixer.createVoice(command, 2);
    mixer.setEmitter(voice, [1, 2, 3], [1, 0, 0]);
    mixer.setEmitter(voice, [4, 5, 6]);
    expect([voice.panner!.orientationX.value, voice.panner!.orientationY.value, voice.panner!.orientationZ.value]).toEqual([1, 0, 0]);
  });

  it("cleans all partially-created nodes when a browser factory rejects a voice", () => {
    const { mixer, context } = setupMixer();
    const before = context.gains.length;
    context.createPanner.mockImplementationOnce(() => { throw new Error("synthetic allocation failure"); });
    expect(() => mixer.createVoice(command, 2)).toThrow("synthetic allocation failure");
    for (const node of [...context.gains.slice(before), ...context.filters]) {
      expect(node.disconnect).toHaveBeenCalled();
      expect(node.outputs.size).toBe(0);
    }
  });

  it("cleans connected voice nodes when emitter validation fails", () => {
    const { mixer, context } = setupMixer();
    const before = context.gains.length;
    expect(() => mixer.createVoice({ ...command, spatial: { position: [0, 0, 0], orientation: [0, 0, 0] } }, 2)).toThrow();
    for (const node of [...context.gains.slice(before), ...context.filters, ...context.panners]) {
      expect(node.disconnect).toHaveBeenCalled();
      expect(node.outputs.size).toBe(0);
    }
  });

  it("ducks music without cancelling its authored fade envelope", () => {
    const { mixer, context } = setupMixer();
    const score = mixer.createVoice({ ...command, spatial: undefined, category: "music", playback: { volume: 0.8, fadeInSeconds: 4 } }, 2);
    const speech = mixer.createVoice({ ...command, commandId: "speaker", category: "dialogue" }, 2);
    const gain = context.gains.find((candidate) => candidate === score.input)!.gain;
    gain.cancelAndHoldAtTime.mockClear();
    gain.cancelScheduledValues.mockClear();
    mixer.updateDucking([score, speech]);
    expect(gain.cancelAndHoldAtTime).not.toHaveBeenCalled();
    expect(gain.cancelScheduledValues).not.toHaveBeenCalled();
    expect(gain.value).toBe(0.8);
    expect(directGain(score.input as import("./fake-web-audio.js").FakeGain, context.destination)).toBeCloseTo(0.2);
  });

  it("normalizes finite large orientations without collapsing them to zero", () => {
    const { mixer } = setupMixer();
    const voice = mixer.createVoice(command, 2);
    mixer.setEmitter(voice, [1, 1, 1], [Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE]);
    expect(Math.hypot(voice.panner!.orientationX.value, voice.panner!.orientationY.value, voice.panner!.orientationZ.value)).toBeCloseTo(1);
  });

  it("bounds response sample rates and rejects malformed impulses without losing the current room", () => {
    const { mixer, context } = setupMixer();
    const impulse = { length: 48_000, duration: 1, numberOfChannels: 2, sampleRate: 48_000 };
    mixer.setImpulseResponse(impulse);
    expect(() => mixer.setImpulseResponse({ ...impulse, length: Infinity })).toThrow();
    expect(context.convolvers[0]!.buffer).toBe(impulse);
    expect(() => new AudioMixerGraph({ ...context, sampleRate: Number.NaN }, 0.03, 1, true)).toThrow();
  });

  it("disconnects partially-created mixer nodes if initialization fails", () => {
    const context = new FakeContext();
    context.createDynamicsCompressor.mockImplementationOnce(() => { throw new Error("synthetic compressor failure"); });
    expect(() => new AudioMixerGraph(context, 0.03, 1, true)).toThrow();
    expect(context.gains[0]!.disconnect).toHaveBeenCalled();
  });

  it("preserves the existing room when a replacement convolver cannot be created", () => {
    const { mixer, context } = setupMixer();
    mixer.setImpulseResponse({ duration: 1, numberOfChannels: 2, sampleRate: 48_000 });
    const current = context.convolvers[0]!;
    const before = [...current.outputs];
    context.createConvolver.mockImplementationOnce(() => { throw new Error("synthetic convolver failure"); });
    expect(() => mixer.setImpulseResponse({ duration: 2, numberOfChannels: 2, sampleRate: 48_000 })).toThrow();
    expect([...current.outputs]).toEqual(before);
    // Its output must keep full gain: failed replacement must not start retirement.
    expect((before[0] as import("./fake-web-audio.js").FakeGain).gain.value).toBe(1);
  });
});

describe("audio asset resource boundaries", () => {
  it.each([
    { duration: 1, length: -48_000, numberOfChannels: -1 },
    { duration: 1, length: 48_000, numberOfChannels: 0.5 },
    { duration: 1, length: 48_000 },
    { duration: 1, length: 48_000, numberOfChannels: 1, sampleRate: Infinity },
    { duration: -1, length: 48_000, numberOfChannels: 1 },
    "not-an-audio-buffer",
  ])("rejects malformed decoded metadata %j", async (buffer) => {
    const { cache, context } = setupCache();
    context.decodeAudioData.mockResolvedValue(buffer);
    await expect(cache.load(asset, context, new AbortController().signal)).rejects.toThrow();
    expect(cache.bytes).toBe(0);
  });

  it("does not retain a decoded buffer when its last consumer cancels", async () => {
    const { cache, context } = setupCache();
    const decode = deferred<unknown>();
    context.decodeAudioData.mockImplementation(() => decode.promise);
    const controller = new AbortController();
    const result = cache.load(asset, context, controller.signal);
    const rejected = expect(result).rejects.toThrow("AUDIO_CANCELLED");
    await flushAsync();
    decode.resolve({ duration: 1, length: 48_000, numberOfChannels: 1 });
    controller.abort();
    await rejected;
    await flushAsync();
    expect(cache.count).toBe(0);
    expect(cache.bytes).toBe(0);
  });

  it("removes a cancellation listener immediately even if a provider never settles", async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const result = abortable(new Promise<never>(() => {}), controller.signal);
    controller.abort();
    await expect(result).rejects.toThrow("AUDIO_CANCELLED");
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("rejects controls, whitespace and slash-confusion URIs", () => {
    for (const uri of ["/audio\u0000.wav", "/audio\n.wav", "/audio x.wav", "/\\evil.test/a", "//evil.test/a"]) {
      expect(validAudioUri(uri)).toBe(false);
    }
    expect(validAudioUri("/audio/test.ogg")).toBe(true);
  });
});
