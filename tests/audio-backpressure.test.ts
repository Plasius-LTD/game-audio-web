import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameAudioAssetRef } from "@plasius/game-audio";
import { AudioAssetCache, type AudioAssetCacheOptions } from "../src/audio-assets.js";
import { FakeContext, deferred, flushAsync } from "./fake-web-audio.js";

const caches: AudioAssetCache[] = [];
const pcm = { length: 48_000, numberOfChannels: 1, sampleRate: 48_000, duration: 1 };

function asset(assetId: string): GameAudioAssetRef {
  return { assetId, kind: "buffer", uri: `/${assetId}.ogg` };
}

function setup(options: Partial<AudioAssetCacheOptions> = {}) {
  const context = new FakeContext();
  const fetchAsset = vi.fn(async () => new ArrayBuffer(16));
  const cache = new AudioAssetCache({
    maximumAssets: 8,
    maximumEncodedBytes: 1024,
    maximumDecodedBytes: 1024 * 1024,
    timeoutMs: 100,
    maximumConcurrentLoads: 1,
    fetchAsset,
    ...options,
  });
  caches.push(cache);
  return { cache, context, fetchAsset };
}

afterEach(() => {
  for (const cache of caches.splice(0)) cache.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("underlying audio work backpressure", () => {
  it("retains the slot for an ignored-abort fetch and admits retries only after it actually completes", async () => {
    const firstFetch = deferred<ArrayBuffer>();
    const fetchAsset = vi.fn(async () => new ArrayBuffer(16)).mockImplementationOnce(() => firstFetch.promise);
    const { cache, context } = setup({ fetchAsset });
    const controller = new AbortController();
    const first = cache.load(asset("first"), context, controller.signal);
    const cancelled = expect(first).rejects.toThrow("AUDIO_CANCELLED");
    controller.abort();
    await cancelled;

    await expect(cache.load(asset("first"), context, new AbortController().signal)).rejects.toThrow("AUDIO_LOAD_BACKPRESSURE");
    await expect(cache.load(asset("second"), context, new AbortController().signal)).rejects.toThrow("AUDIO_LOAD_BACKPRESSURE");
    expect(fetchAsset).toHaveBeenCalledOnce();
    firstFetch.resolve(new ArrayBuffer(16));
    await flushAsync();
    expect(context.decodeAudioData).not.toHaveBeenCalled();
    expect(cache.count).toBe(0);
    await expect(cache.load(asset("first"), context, new AbortController().signal)).resolves.toEqual(pcm);
    expect(fetchAsset).toHaveBeenCalledTimes(2);
  });

  it("does not free timed-out fetch slots while the provider remains unresolved", async () => {
    vi.useFakeTimers();
    const native = deferred<ArrayBuffer>();
    const fetchAsset = vi.fn(async () => new ArrayBuffer(16)).mockImplementationOnce(() => native.promise);
    const { cache, context } = setup({ fetchAsset });
    const result = cache.load(asset("slow"), context, new AbortController().signal);
    const timedOut = expect(result).rejects.toThrow("AUDIO_CANCELLED");
    await vi.advanceTimersByTimeAsync(101);
    await timedOut;
    await expect(cache.load(asset("other"), context, new AbortController().signal)).rejects.toThrow("AUDIO_LOAD_BACKPRESSURE");
    expect(fetchAsset).toHaveBeenCalledOnce();
    native.resolve(new ArrayBuffer(16));
    await flushAsync();
    await expect(cache.load(asset("other"), context, new AbortController().signal)).resolves.toEqual(pcm);
    expect(fetchAsset).toHaveBeenCalledTimes(2);
  });

  it("retains cancelled decoder slots until the browser decoder finishes", async () => {
    const decode = deferred<unknown>();
    const { cache, context, fetchAsset } = setup();
    context.decodeAudioData.mockImplementationOnce(() => decode.promise);
    const controller = new AbortController();
    const result = cache.load(asset("speech"), context, controller.signal);
    const cancelled = expect(result).rejects.toThrow("AUDIO_CANCELLED");
    await flushAsync();
    expect(context.decodeAudioData).toHaveBeenCalledOnce();
    controller.abort();
    await cancelled;
    await expect(cache.load(asset("next"), context, new AbortController().signal)).rejects.toThrow("AUDIO_LOAD_BACKPRESSURE");
    expect(fetchAsset).toHaveBeenCalledOnce();
    decode.resolve(pcm);
    await flushAsync();
    expect(cache.bytes).toBe(0);
    await expect(cache.load(asset("next"), context, new AbortController().signal)).resolves.toEqual(pcm);
    expect(context.decodeAudioData).toHaveBeenCalledTimes(2);
  });

  it("retains timed-out decoder slots and contains late decoder rejection", async () => {
    vi.useFakeTimers();
    const decode = deferred<unknown>();
    const { cache, context, fetchAsset } = setup();
    context.decodeAudioData.mockImplementationOnce(() => decode.promise);
    const result = cache.load(asset("speech"), context, new AbortController().signal);
    const timedOut = expect(result).rejects.toThrow("AUDIO_CANCELLED");
    await flushAsync();
    await vi.advanceTimersByTimeAsync(101);
    await timedOut;
    await expect(cache.load(asset("next"), context, new AbortController().signal)).rejects.toThrow("AUDIO_LOAD_BACKPRESSURE");
    expect(fetchAsset).toHaveBeenCalledOnce();
    decode.reject(new Error("synthetic decoder failure after timeout"));
    await flushAsync();
    await expect(cache.load(asset("next"), context, new AbortController().signal)).resolves.toEqual(pcm);
  });

  it("counts a deduplicated asset once and lets cached assets play when the native queue is full", async () => {
    const native = deferred<ArrayBuffer>();
    const fetchAsset = vi.fn(async () => new ArrayBuffer(16));
    const { cache, context } = setup({ fetchAsset });
    await cache.load(asset("cached"), context, new AbortController().signal);
    fetchAsset.mockImplementationOnce(() => native.promise);
    const one = cache.load(asset("loading"), context, new AbortController().signal);
    const two = cache.load(asset("loading"), context, new AbortController().signal);
    await expect(cache.load(asset("cached"), context, new AbortController().signal)).resolves.toEqual(pcm);
    await expect(cache.load(asset("overflow"), context, new AbortController().signal)).rejects.toThrow("AUDIO_LOAD_BACKPRESSURE");
    native.resolve(new ArrayBuffer(16));
    const [first, second] = await Promise.all([one, two]);
    expect(first).toBe(second);
    expect(fetchAsset).toHaveBeenCalledTimes(2);
  });

  it("bounds repeated cancel-and-replace commands across different assets", async () => {
    const natives = [deferred<ArrayBuffer>(), deferred<ArrayBuffer>()];
    const fetchAsset = vi.fn()
      .mockImplementationOnce(() => natives[0]!.promise)
      .mockImplementationOnce(() => natives[1]!.promise);
    const { cache, context } = setup({ fetchAsset, maximumConcurrentLoads: 2 });
    for (let index = 0; index < 2; index += 1) {
      const controller = new AbortController();
      const result = cache.load(asset(`voice-${index}`), context, controller.signal);
      const cancelled = expect(result).rejects.toThrow("AUDIO_CANCELLED");
      controller.abort();
      await cancelled;
    }
    for (let index = 2; index < 20; index += 1) {
      await expect(cache.load(asset(`voice-${index}`), context, new AbortController().signal)).rejects.toThrow("AUDIO_LOAD_BACKPRESSURE");
    }
    expect(fetchAsset).toHaveBeenCalledTimes(2);
    natives[0]!.reject(new Error("synthetic late fetch rejection"));
    natives[1]!.resolve(new ArrayBuffer(16));
    await flushAsync();
    expect(cache.count).toBe(0);
    expect(context.decodeAudioData).not.toHaveBeenCalled();
  });

  it("keeps disposal prompt and observes later provider failures without retaining timers", async () => {
    vi.useFakeTimers();
    const native = deferred<ArrayBuffer>();
    const { cache, context } = setup({ fetchAsset: () => native.promise });
    const result = cache.load(asset("disposed"), context, new AbortController().signal);
    const cancelled = expect(result).rejects.toThrow("AUDIO_CANCELLED");
    cache.dispose();
    await cancelled;
    expect(vi.getTimerCount()).toBe(0);
    native.reject(new Error("synthetic late rejection after disposal"));
    await flushAsync();
    expect(cache.count).toBe(0);
    await expect(cache.load(asset("again"), context, new AbortController().signal)).rejects.toThrow("AUDIO_CANCELLED");
  });

  it("retains a native response slot until its underlying body cancellation finishes", async () => {
    const cancelledBody = deferred<void>();
    const cancel = vi.fn(() => cancelledBody.promise);
    const nativeFetch = vi.fn()
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ cancel })))
      .mockResolvedValueOnce(new Response(new Uint8Array(16)));
    vi.stubGlobal("fetch", nativeFetch);
    const { cache, context } = setup({ fetchAsset: undefined });
    const controller = new AbortController();
    const result = cache.load(asset("native"), context, controller.signal);
    const cancelled = expect(result).rejects.toThrow("AUDIO_CANCELLED");
    await flushAsync();
    controller.abort();
    await cancelled;
    expect(cancel).toHaveBeenCalledOnce();
    await expect(cache.load(asset("other"), context, new AbortController().signal)).rejects.toThrow("AUDIO_LOAD_BACKPRESSURE");
    expect(nativeFetch).toHaveBeenCalledOnce();
    cancelledBody.resolve();
    await flushAsync();
    await expect(cache.load(asset("other"), context, new AbortController().signal)).resolves.toEqual(pcm);
  });

  it("defaults to eight real operations across cancelled requests", async () => {
    const native = deferred<ArrayBuffer>();
    const fetchAsset = vi.fn(() => native.promise);
    const { cache, context } = setup({ fetchAsset, maximumConcurrentLoads: undefined });
    for (let index = 0; index < 8; index += 1) {
      const controller = new AbortController();
      const result = cache.load(asset(`default-${index}`), context, controller.signal);
      const cancelled = expect(result).rejects.toThrow("AUDIO_CANCELLED");
      controller.abort();
      await cancelled;
    }
    await expect(cache.load(asset("ninth"), context, new AbortController().signal)).rejects.toThrow("AUDIO_LOAD_BACKPRESSURE");
    expect(fetchAsset).toHaveBeenCalledTimes(8);
    native.resolve(new ArrayBuffer(16));
    await flushAsync();
    expect(context.decodeAudioData).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 257])("rejects an invalid native concurrency cap %s", (maximumConcurrentLoads) => {
    expect(() => setup({ maximumConcurrentLoads })).toThrow("AUDIO_INVALID_LOAD_LIMIT");
  });
});
