/** Optional real-Chromium integration check. Requires Playwright and sibling spatial checkout. */
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { build } from "esbuild";

const playwright = process.env.PLAYWRIGHT_MODULE_PATH ?? "playwright";
const { chromium } = await import(playwright.startsWith("/") ? pathToFileURL(playwright).href : playwright);
const spatial = resolve(process.env.AUDIO_SPATIAL_SOURCE ?? "../game-audio-spatial/src/index.ts");
const bundle = await build({
  stdin: {
    contents: `import { createWebAudioRuntime } from './src/index.ts'; import { createSharedAabbCollisionWorld, createAcousticOcclusionScheduler, ACOUSTIC_QUALITY_PROFILES, DEFAULT_ACOUSTIC_MATERIALS } from ${JSON.stringify(spatial)}; globalThis.audioCandidate = {createWebAudioRuntime,createSharedAabbCollisionWorld,createAcousticOcclusionScheduler,ACOUSTIC_QUALITY_PROFILES,DEFAULT_ACOUSTIC_MATERIALS};`,
    resolveDir: process.cwd(), loader: "ts",
  }, bundle: true, format: "iife", platform: "browser", write: false,
});
const javascript = bundle.outputFiles[0].text;
const server = createServer((request, response) => {
  if (request.url === "/candidate.js") { response.setHeader("content-type", "text/javascript"); response.end(javascript); }
  else { response.setHeader("content-type", "text/html"); response.end('<!doctype html><html lang="en"><title>Audio validation</title><button id="start">Activate audio</button><script src="/candidate.js"></script></html>'); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  // Exercise native lazy activation from an actual browser gesture as well as offline DSP.
  await page.evaluate(() => {
    globalThis.document.querySelector("#start").onclick = async () => {
      const runtime = globalThis.audioCandidate.createWebAudioRuntime({ featureEnabled: true });
      globalThis.activationEvidence = await runtime.activate(navigator.userActivation.isActive);
      await runtime.dispose();
    };
  });
  await page.click("#start");
  await page.waitForFunction(() => globalThis.activationEvidence !== undefined);
  const evidence = await page.evaluate(async () => {
    const { createWebAudioRuntime, createSharedAabbCollisionWorld, createAcousticOcclusionScheduler, ACOUSTIC_QUALITY_PROFILES, DEFAULT_ACOUSTIC_MATERIALS } = globalThis.audioCandidate;
    const rate = 48_000; const duration = 0.5;
    function wav() {
      const count = rate * duration; const bytes = new ArrayBuffer(44 + count * 2); const view = new DataView(bytes);
      const ascii = (offset, text) => { [...text].forEach((letter, index) => view.setUint8(offset + index, letter.charCodeAt(0))); };
      ascii(0, "RIFF"); view.setUint32(4, bytes.byteLength - 8, true); ascii(8, "WAVE"); ascii(12, "fmt ");
      view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
      view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      ascii(36, "data"); view.setUint32(40, count * 2, true);
      for (let i = 0; i < count; i++) view.setInt16(44 + i * 2, Math.round(32767 * 0.08 * (Math.sin(2 * Math.PI * 500 * i / rate) + Math.sin(2 * Math.PI * 8000 * i / rate))), true);
      return bytes;
    }
    async function render(blocked, quality = "high", enabled = true) {
      const offline = new globalThis.OfflineAudioContext(2, rate * duration, rate);
      const context = {
        state: "running", sampleRate: rate, currentTime: 0, destination: offline.destination, listener: offline.listener,
        createGain: () => offline.createGain(), createBufferSource: () => offline.createBufferSource(),
        createPanner: () => offline.createPanner(), createBiquadFilter: () => offline.createBiquadFilter(),
        createConvolver: () => offline.createConvolver(), createDynamicsCompressor: () => offline.createDynamicsCompressor(),
        decodeAudioData: bytes => offline.decodeAudioData(bytes), resume: async () => {}, close: async () => {},
      };
      const runtime = createWebAudioRuntime({ featureEnabled: true, contextFactory: () => context, fetchAsset: async () => wav(), now: () => 0 });
      await runtime.activate(true);
      const played = await runtime.execute({ type: "play", commandId: "tone", category: "sfx", priority: "normal", issuedAtEpochMs: 0, asset: { assetId: "tone", kind: "buffer", uri: "/tone.wav" }, spatial: { position: [0, 0, -1] } });
      if (played.status !== "played") throw new Error(JSON.stringify(played));
      const world = createSharedAabbCollisionWorld({ getSnapshot: () => ({ revision: 1, colliders: blocked ? [{ id: "wall", min: [-2, -2, -0.6], max: [2, 2, -0.4], material: DEFAULT_ACOUSTIC_MATERIALS.stone }] : [] }) });
      const scheduler = createAcousticOcclusionScheduler({ world, enabled, quality: ACOUSTIC_QUALITY_PROFILES[quality], onEstimate: (id, estimate) => runtime.applyOcclusion(id, estimate) });
      scheduler.setListener([0, 0, 0]); scheduler.upsertEmitter({ id: "tone", position: [0, 0, -1], radiusMeters: 0.1 });
      const report = await scheduler.update(0);
      const rendered = await offline.startRendering();
      const samples = rendered.getChannelData(0);
      const start = rate * 0.2; const end = rate * 0.4;
      let sum = 0; for (let i = start; i < end; i++) sum += samples[i] ** 2;
      const amplitude = frequency => {
        let real = 0; let imaginary = 0;
        for (let i = start; i < end; i++) { const phase = 2 * Math.PI * frequency * i / rate; real += samples[i] * Math.cos(phase); imaginary += samples[i] * Math.sin(phase); }
        return 2 * Math.hypot(real, imaginary) / (end - start);
      };
      const result = { rms: Math.sqrt(sum / (end - start)), lowAmplitude: amplitude(500), highAmplitude: amplitude(8000), queries: report.queriesStarted, estimatesApplied: report.estimatesApplied, estimate: scheduler.getEstimate("tone") };
      scheduler.dispose(); await runtime.dispose();
      return result;
    }
    return { activation: globalThis.activationEvidence, sampleRate: rate, clear: await render(false), blockedHigh: await render(true), blockedLow: await render(true, "low"), occlusionDisabled: await render(true, "high", false), browser: navigator.userAgent };
  });
  assert.equal(evidence.activation.status, "ready");
  assert.ok(evidence.clear.rms > 0.01, "Native rendering must produce audible-scale PCM");
  assert.equal(evidence.blockedHigh.queries, 9);
  assert.equal(evidence.blockedLow.queries, 1);
  assert.equal(evidence.occlusionDisabled.queries, 0);
  assert.ok(evidence.blockedHigh.rms < evidence.clear.rms * 0.5, "Wall must attenuate actual rendered samples");
  assert.ok(evidence.blockedHigh.highAmplitude / evidence.clear.highAmplitude < evidence.blockedHigh.lowAmplitude / evidence.clear.lowAmplitude * 0.25, "Wall must muffle high frequencies more strongly");
  assert.ok(evidence.blockedLow.rms < evidence.clear.rms * 0.5, "Low quality must retain wall occlusion");
  assert.ok(Math.abs(evidence.occlusionDisabled.rms / evidence.clear.rms - 1) < 0.02, "Disabled collision must restore neutral material attenuation");
  console.log(JSON.stringify(evidence, null, 2));
  if (process.env.AUDIO_BROWSER_EVIDENCE) await writeFile(process.env.AUDIO_BROWSER_EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`);
} finally {
  await browser.close(); await new Promise(resolve => server.close(resolve));
}
