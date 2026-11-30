# @plasius/game-audio-web

[![npm version](https://img.shields.io/npm/v/@plasius/game-audio-web.svg)](https://www.npmjs.com/package/@plasius/game-audio-web)
[![Build Status](https://img.shields.io/github/actions/workflow/status/Plasius-LTD/game-audio-web/ci.yml?branch=main&label=build&style=flat)](https://github.com/Plasius-LTD/game-audio-web/actions/workflows/ci.yml)
[![coverage](https://img.shields.io/codecov/c/github/Plasius-LTD/game-audio-web)](https://codecov.io/gh/Plasius-LTD/game-audio-web)
[![License](https://img.shields.io/github/license/Plasius-LTD/game-audio-web)](./LICENSE)
[![Code of Conduct](https://img.shields.io/badge/code%20of%20conduct-yes-blue.svg)](./CODE_OF_CONDUCT.md)
[![Security Policy](https://img.shields.io/badge/security%20policy-yes-orange.svg)](./SECURITY.md)
[![Changelog](https://img.shields.io/badge/changelog-md-blue.svg)](./CHANGELOG.md)

Bounded Web Audio runtime adapter for portable Plasius game-audio commands.

Apache-2.0. ESM + CJS builds. TypeScript types included.

## Installation

```bash
npm install @plasius/game-audio-web
```

## Scope

This repository is part of the Plasius in-game audio package suite.

It owns:

- Web Audio lifecycle planning and runtime activation
- lazy context creation and asset decoding after user activation
- bounded decoded-buffer caching and simultaneous voices
- mute, command/bus/all stop, and idempotent disposal
- captioned visual alternatives and controlled fallback outcomes
- lazy asset-free oscillator cues for bounce, brick, life-loss, level-clear and win events

It does not own game-world authority, speech provider credentials, raw TTS generation, or product-specific feature-flag evaluation.

## Feature Flag

- `game.audio.foundation.enabled`

## Usage

```ts
import {
  createGeneratedGameCuePlayer,
  createWebAudioRuntime,
  packageDescriptor,
  GAME_AUDIO_WEB_PACKAGE,
  GAME_AUDIO_WEB_FEATURE_FLAG_ID,
} from "@plasius/game-audio-web";

console.log(packageDescriptor.packageName === GAME_AUDIO_WEB_PACKAGE);
console.log(packageDescriptor.featureFlagId === GAME_AUDIO_WEB_FEATURE_FLAG_ID);

const runtime = createWebAudioRuntime({
  featureEnabled: true,
  onCaption: ({ caption }) => showVisualAudioCaption(caption),
});

// Call synchronously from a trusted click/touch/keyboard handler.
await runtime.activate(navigator.userActivation?.isActive === true);

await runtime.execute({
  type: "play",
  commandId: "home-filled",
  category: "sfx",
  priority: "normal",
  issuedAtEpochMs: Date.now(),
  bus: "sfx",
  asset: {
    assetId: "home-filled",
    kind: "buffer",
    uri: "/audio/home-filled.ogg",
  },
});

const cues = createGeneratedGameCuePlayer({ featureEnabled: true });
await cues.activate(true); // call from the same explicit user activation
cues.play("bounce");
cues.setMuted(true);
```

The host owns the stored feature decision and calls `activate()` from an explicit
user gesture. The runtime does not read rollout configuration, credentials, or
account state. Audio failures return controlled outcomes and caption events so
gameplay and deterministic assessment continue without sound.

`createGeneratedGameCuePlayer` creates no `AudioContext` until
`activate(true)`. It synthesizes five short original oscillator envelopes and
performs no network fetch or decode. Cue failures and voice-limit drops return
controlled status codes. The game must still render equivalent semantic and
visual feedback; generated cues are never assessment-critical.

## Collision-aware spatial playback

The runtime now supports spatial speech/dialogue, local effects and ambience, streamed music,
category mixing and authored room responses. Positions use the same right-handed, Y-up tuples as
Plasius collision geometry; set `metersPerUnit` explicitly when a world unit is not a metre.
The audio graph uses native HRTF panning and distance attenuation. `applyOcclusion` accepts
**material-only** gain and low-pass cutoff, preventing duplicate distance attenuation.

```ts
const audio = createWebAudioRuntime({
  featureEnabled: storedFlags.foundation,
  occlusionEnabled: storedFlags.sfxOcclusion,
  metersPerUnit: 1,
  maximumVoices: 64,
  maximumDecodedBytes: 128 * 1024 * 1024,
  onCaption: event => captions.show(event),
});

// Inside the game's trusted start/unmute gesture:
await audio.activate(navigator.userActivation.isActive);
audio.setListenerPose({ position: camera.position, forward: camera.forward, up: camera.up });
audio.setBusVolume("music", 0.6);

await audio.execute({
  type: "play", commandId: "forge-loop", category: "ambient", priority: "background",
  issuedAtEpochMs: Date.now(),
  asset: { assetId: "forge", kind: "buffer", uri: "/audio/forge.ogg" },
  playback: { loop: true, volume: 0.6, fadeInSeconds: 0.2, reverbSend: 0.15 },
  spatial: { emitterId: "forge", position: [12, 1.5, -8], refDistanceMeters: 2 },
  caption: "A nearby forge is burning.",
});

// Move with the existing world transform update:
audio.setEmitterPose("forge-loop", [12, 1.5, -7]);
// Result of the independent collision-world solver:
audio.applyOcclusion("forge-loop", { gain: 0.35, lowPassHz: 1800 });
```

### Connect the existing performance governor

`@plasius/game-audio-spatial` owns the collision adapter, sampling and quality profiles.
The renderer/physics host supplies the same immutable world snapshot used for collision.
The following integration uses shared box colliders; the spatial package also documents its
renderer triangle/BVH adapter for higher geometry fidelity.

```ts
import {
  createSharedAabbCollisionWorld,
  createAcousticOcclusionScheduler,
  createAcousticPerformanceAdapter,
} from "@plasius/game-audio-spatial";
import { createQualityLadderAdapter } from "@plasius/gpu-performance";

const world = createSharedAabbCollisionWorld({
  getSnapshot: () => collisionWorld.acousticSnapshot,
  metersPerUnit: 1,
});
const acoustics = createAcousticOcclusionScheduler({
  world,
  enabled: storedFlags.sfxOcclusion,
  onEstimate: (commandId, estimate) => audio.applyOcclusion(commandId, estimate),
});
const adapter = createAcousticPerformanceAdapter(
  options => createQualityLadderAdapter(options), acoustics,
);
governor.registerModule(adapter);
acoustics.upsertEmitter({ id: "forge-loop", position: [12, 1.5, -8], radiusMeters: 0.4 });

// In the existing host update, without awaiting collision work in the rendering loop:
acoustics.setListener(camera.position);
void acoustics.update(performance.now());
```

`collisionWorld.acousticSnapshot` above is a **host-owned adapter view**, not a method
exported by the renderer. Populate it from the shared colliders and their acoustic bindings.
Use the playback command ID as the scheduler ID. Supply
`onVoiceEnded: ({ commandId }) => acoustics.removeEmitter(commandId)` when constructing
the playback runtime, so natural completion, stop, disposal and cancellation remove the query work.
Initialize the two objects before starting playback; their callbacks can close over the peer object.
Register an emitter before submitting its unique playback command, and remove that registration if
`execute()` returns any status other than `played`. Failed loads, expired commands and admission
rejections need this result handling; `onVoiceEnded` is not a general command-result callback.
Register each voice separately when several sounds share one entity emitter. If a host coalesces
by entity ID, it must reference-count those voices. Both components expose independent `dispose()` methods.

| Profile | Samples per source | Update cadence | Global query cap per update |
|---|---:|---:|---:|
| High (initial) | 9 | 20 Hz | 72 |
| Balanced | 5 | 12 Hz | 40 |
| Low | 1 | 5 Hz | 16 |

These are maximum per-source cadences subject to the global budget and fair scheduling,
not a promise that every source receives that update rate. They are initial authoring budgets,
not measured device guarantees. The existing governor
owns adaptation and hysteresis. Audio does not create an independent FPS controller or change
sample rate during a quality change. Low quality retains wall occlusion.

### Playback and mix behavior

- `asset.kind: "stream"` uses a real media element and no full-file decode. It supports whole-track
  loops, offset and playback rate. Precise loop regions, duration-limited starts and delayed starts
  require buffered sources; stream requests for those features fail with a controlled outcome.
- `kind: "tts"` is a playable generated speech URI. Speech synthesis, provider calls and credentials
  stay in `@plasius/ai-speech`. For long generated speech, pass a stream asset with category `tts`.
- Buffered sources support start delay, source offset, source-content duration, rate and loop regions.
  Delays are relative to readiness, not a shared absolute music clock: independent loads do not
  promise sample-synchronous stems. Use preloaded/batched host scheduling for that later feature.
- Dialogue/TTS duck music to 25%, ambience to 35% and ordinary effects to 60%. Critical sounds and
  System/UI cues are protected. Critical voices duck other non-protected sources to 25%.
  Overlapping speech releases ducking only after the last speech source ends.
- Every bus has its own volume and both dry and wet paths obey it. Master mute is immediate;
  other gain/filter transitions are smoothed. Priority admission may replace a lower-priority source,
  while equal-priority overflow returns `dropped-limit`.
- `setReverbImpulseResponse(audioBuffer)` installs an authored room response at the context sample
  rate; `null` disables it. Replacement is crossfaded. This is room convolution, not geometry-traced
  reflections or diffraction. The output compressor controls peaks but is not a true-peak limiter.
- `getSnapshot()` reports resource counts only. Captions remain local presentation data and are
  deliberately absent from snapshots. The host should also provide its own visual event feedback.

### Resource limits and lifecycle

Defaults: 64 active/pending voices, 64 cached assets, 16 MiB compressed per asset,
128 MiB decoded PCM **cache**, and 10-second fetch/decode/media-play timeout. Cache size
is not a total browser-memory guarantee: playing buffers and browser decoder scratch space
also consume memory. Timed-out native decodes cannot be forcibly cancelled; late results are
ignored. At most eight underlying fetch/decode operations run per runtime; cancelled operations
retain capacity until they actually settle. New loads receive a controlled failure under backpressure;
there is no automatic retry. Fetches are deduplicated and stopped when their last waiting consumer cancels.

`setFeatureEnabled(false)` stops sources and pending work. `setOcclusionEnabled(false)`
restores neutral material filtering while retaining distance and panning. The host must propagate
remote flag changes to both the playback runtime and the spatial scheduler. Additional music,
TTS and System flags remain host policy. Mute keeps already-playing timelines but cancels pending
commands, preventing a delayed sound from appearing unexpectedly after unmute.

A context returned by `contextFactory` is owned by this runtime by default. Set
`closeContextOnDispose: false` when sharing a context owned by the host. Activation and owned
context teardown are bounded by `fetchTimeoutMs`; a failure plus cleanup can use two such bounds.

Cross-origin streams require the asset server's CORS policy; the media element uses anonymous
CORS before setting its source. A successful network request alone does not establish that a
cross-origin media source is audible. Run real browser/asset checks on supported platforms.

### Coordinated candidate and release order

This branch consumes new portable contracts from the companion `game-audio` branch. The
currently published `@plasius/game-audio@0.1.12` does not provide them. Local integration is
validated with an unpublished archive of that branch; no archive/file/git dependency is committed.
The browser PR must remain a draft until the core change is released through approved `cd.yml`,
then its dependency minimum and lockfile must be updated to that actual released version and CI
rerun. Publish the spatial package before the game host consumes its new adapter. No production
feature flag is enabled by these changes.

For optional real Chromium validation, install Playwright as local verification tooling and run
`node scripts/verify-browser-audio.mjs` with a sibling spatial checkout. `PLAYWRIGHT_MODULE_PATH`
and `CHROMIUM_PATH` allow an existing installation; `AUDIO_BROWSER_EVIDENCE` saves the measured
result. The script renders native Web Audio samples and checks wall attenuation, low-pass loss,
low-quality occlusion and disabled fallback; it is not a listening evaluation.

## Development

```bash
npm install
npm run build
npm test
npm run test:coverage
npm run pack:check
```

## Governance

- Architecture decisions: [docs/adrs](./docs/adrs)
- Runtime design: [docs/design/web-audio-runtime.md](./docs/design/web-audio-runtime.md)
- Security policy: [SECURITY.md](./SECURITY.md)
- Code of conduct: [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)
- CLA and legal docs: [legal](./legal)

## License

Apache-2.0
<!-- BEGIN PLASIUS RELEASE INTEGRITY -->
## Release integrity

Production package publication runs only from `.github/workflows/cd.yml` on
protected `main`. The job verifies that the prepared commit is still the
current main commit and has an exact successful `ci.yml` push result before it
mutates release state. Public package CI runs on GitHub-hosted capacity so it
cannot execute on company-managed runners. npm publication runs on
GitHub-hosted Node.js 24 with
npm 11.5.1 or newer, uses the protected `production` environment and
short-lived npm OIDC with provenance, and has no long-lived npm write-token
fallback. Rollback disables CD; it never rewrites published package history.
<!-- END PLASIUS RELEASE INTEGRITY -->
