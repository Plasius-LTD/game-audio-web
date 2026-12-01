# @plasius/game-audio-web

Transport honors the latest pause/resume intent: a delayed resume cannot reopen
output after a newer pause. Overlapping asynchronous mixer commands fail with
`audio-mixer-update-busy`; callers can submit again after the active update ends.

## Complete Mixer And Authored Music

`execute()` accepts core `pause`, `resume`, `update-bus` and `update-snapshot`
commands as well as play/stop. Successful preference commands return `updated`;
invalid snapshots do not partially change preferences. Repeated snapshot IDs are
idempotent. `nativeTimeoutMs` defaults to 2000 (100..10000); unavailable native
operations fail closed, and ignored promises retain their in-flight slot.

```ts
await runtime.setMusicState({
  stateId: "forest-day", regionId: "forest", transitionSeconds: 1,
  layers: [
    { layerId: "score", asset: { assetId: "forest-score", kind: "stream", uri: "/score.ogg" } },
    { layerId: "birds", bus: "ambient", gain: 0.3,
      asset: { assetId: "forest-birds", kind: "stream", uri: "/birds.ogg" } },
  ],
});
```

At most eight authored layers run within the configured global voice bound.
Unchanged live layers retain their source and position; missing/ended layers can
retry. Overlapping transitions reject rather than queue. `transitionSeconds`
smooths new/replaced layers; `stop.fadeSeconds` bounds delayed cleanup to 30s.
Critical gameplay, System warnings and speech use the shared core ducking policy.

Spatial parameters accept `distanceGain`, `spread`, `reverbSend`. Occlusion-off
keeps distance/pan, disables filtering/wet sends, and preserves unaffected voices.
Spread narrows stereo pan, not physically exact diffraction. Optional
`roomImpulseResponse` is a trusted host-decoded AudioBuffer (max 10s, two channels,
1,920,000 samples). Both dry/wet paths use the master gate/limiter. No external
worklet or provider code is loaded.

Optional `onTelemetry` receives only core-whitelisted content-free events.
`includeSpeechTelemetryMetadata: true` explicitly permits bounded opaque
utterance/voice-profile IDs and language, never transcripts, URLs or positions.
Observer failures cannot interrupt playback. See the
[runtime design](docs/design/web-audio-runtime.md) and
[ADR 0003](docs/adrs/adr-0003-complete-portable-runtime.md).

## Category Mixer

```ts
const audio = createWebAudioRuntime({
  featureEnabled: remoteFlags.foundation,
  flags: remoteFlags,
  onCaption: event => showCaption(event.caption),
});
await audio.activate(true); // call from a user gesture
await audio.execute({
  type: "play", commandId: "region-music", category: "music",
  priority: "background", issuedAtEpochMs: Date.now(),
  asset: { assetId: "region", kind: "stream", uri: "/audio/region.ogg" },
  loop: true, gain: 0.2, transitionId: "region-one",
});
audio.setVolume("music", 0.3);
```

The runtime accepts playable TTS references (including `kind: "tts"`) from
`@plasius/ai-speech`; synthesis and provider credentials remain outside this
package. Speech serializes through a bounded queue and ducks music/ambience/SFX.
Critical System cues also duck those categories. Master mute applies to all buses.
Music can loop, stream through browser media elements, pause/resume, and suppress
repeated transitions. Offset playback is supported for decoded buffers.
Pause freezes both context processing and media-element playback positions;
resume restarts those streams through the same bounded startup/cancellation path.

Attach `spatial` from `@plasius/game-audio-spatial` and call
`updateSpatial(commandId, estimate)` when geometry or poses change. Gain, low-pass
and stereo pan are smoothed over 80 ms. Missing spatial node support degrades to
gain; occlusion rollback bypasses material filtering. `setFlags` stops active,
queued and pending playback immediately, ready for a fresh remote decision.
`snapshot()` exposes bounded voice/queue and mixer state. Caption callbacks are
isolated from audio lifecycle failures. `dispose()` closes resources on route exit.

Decoded assets have byte/cache/voice limits and a shared fetch/decode deadline.
Use `kind: "stream"` for long music; media fetch/codec behavior is browser-owned.
Cross-origin streams require CORS. Stream startup shares the configured loading
deadline and stop cancellation; queued dialogue progresses after failed loading.
Pass semantic `fallback.caption` values;
captions are presentation data and are not logged by this package.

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
