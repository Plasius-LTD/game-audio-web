# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.3.3] - 2026-12-13

- Refresh npm dependency lockfile to current supported stable versions (weekly maintenance, 2026-12-13). Refresh published Plasius package baselines after upstream releases.

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.3.2] - 2026-12-06

- Refresh npm dependency lockfile to current supported stable versions (weekly maintenance, 2026-12-06). Refresh published Plasius package baselines after upstream releases.

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.3.1] - 2026-12-01

- Preserve newer pause intent across delayed resume completion and reject
  overlapping asynchronous mixer transactions instead of reordering preferences (#55).

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.3.0] - 2026-12-01

- Add typed mixer/snapshot commands, stable authored music/ambience layers,
  bounded native-device operations and selective feature rollback (#53, #55).
- Apply shared critical ducking, distance/spread/trusted-room sends and strict
  opt-in content-free telemetry (#2, #54; core telemetry Story #893).

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.2.2] - 2026-11-30

### Fixed
- Preserve streamed music position by pausing and resuming media elements alongside the audio context (#48).

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.2.1] - 2026-11-30

### Fixed
- Bound streamed playback startup by cancellation/deadline and advance queued dialogue after predecessor loading failure (#48).

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.2.0] - 2026-11-30

### Added
- Published-core policy integration, TTS queue/interruptions, music streaming/loops/transport, category volume, speech/System ducking, smoothed acoustic filtering/panning, captions and remote rollback for tasks #1 and #2.

### Fixed
- Stop now cancels pending loads; mute, cancellation and deadlines are rechecked after fetch/decode, and caption observers cannot break playback cleanup.

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.15] - 2026-11-29

- Refresh npm dependency lockfile to current supported stable versions (weekly maintenance, 2026-11-29). Refresh published Plasius package baselines after upstream releases.

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.14] - 2026-11-22

- Refresh supported npm dependency and security tooling baselines; preserve runtime API contracts (weekly maintenance, 2026-11-22).

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.13] - 2026-10-25

- Refresh npm dependency lockfile to current supported stable versions (weekly maintenance, 2026-10-25). Refresh published Plasius package baselines after upstream releases.

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.12] - 2026-10-18

- Refresh npm dependency lockfile to current supported stable versions (weekly maintenance, 2026-10-18). Refresh published Plasius package baselines after upstream releases.

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.11] - 2026-10-11

- Refresh npm dependency lockfile to current supported stable versions (weekly maintenance, 2026-10-11). Refresh published Plasius package baselines after upstream releases.

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.10] - 2026-10-04

- Refresh npm dependency lockfile to current supported stable versions (weekly maintenance, 2026-10-04). Refresh published Plasius package baselines after upstream releases.

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.9] - 2026-09-27

- Refresh npm dependency lockfile to current supported stable versions (weekly maintenance, 2026-09-27). Refresh published Plasius package baselines after upstream releases.

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.8] - 2026-09-20

- Refresh npm dependency lockfile to current supported stable versions (weekly maintenance, 2026-09-20). Refresh published Plasius package baselines after upstream releases.

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.7] - 2026-09-13

### Changed
- Refresh compatible npm dependencies from the registry for the weekly dependency maintenance wave.


- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.6] - 2026-08-31

- **Added**
  - (placeholder)

- **Changed**
  - Restored exact-main npm publication on a GitHub-hosted runner through
    short-lived OIDC, with an enforced Node/npm runtime and no long-lived
    write-token fallback.
  - Moved public package CI to GitHub-hosted capacity so internal and external
    branches cannot queue on or execute against company-managed runners.
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - Pinned patched transitive npm dependencies to clear the current audit baseline.
  - (placeholder)

## [0.1.5] - 2026-08-11

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.4] - 2026-08-11

- **Added**
  - Add a user-activated Web Audio runtime for portable `@plasius/game-audio`
    play and stop commands.
  - Add bounded lazy decoding, decoded-buffer caching, simultaneous voices,
    mute/stop lifecycle, and captioned visual alternatives.
  - Add runtime design documentation and failure/limit/lifecycle coverage.
  - Add lazy `createGeneratedGameCuePlayer` support for original asset-free
    bounce, brick, life-loss, level-clear and win oscillator cues.

- **Changed**
  - Accept the product host's feature decision rather than reading rollout
    configuration inside the adapter.
  - Keep generated cues behind the same explicit activation, remote feature
    decision and mute lifecycle as buffer playback.

- **Fixed**
  - Return controlled outcomes for browser-policy, fetch, decode, timeout, and
    unsupported-command failures so audio cannot interrupt gameplay.
  - Stop active generated oscillators immediately on mute or disposal.

- **Security**
  - Bound asset identifiers, encoded bytes, decoded cache entries, concurrent
    voices, and fetch timeouts without reflecting sensitive failure details.
  - Generate fixed local envelopes without network, learner data, external
    assets or score authority.

## [0.1.3] - 2026-06-22

- **Added**
  - (placeholder)

- **Changed**
  - (placeholder)

- **Fixed**
  - (placeholder)

- **Security**
  - (placeholder)

## [0.1.2] - 2026-06-21

### Added

- Initial @plasius/game-audio-web package scaffold from the Plasius package template.
- Package boundary ADR and baseline validation scripts.
- Feature flag contract for `game.audio.foundation.enabled`.


[0.1.2]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.2
[0.1.3]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.3
[0.1.4]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.4
[0.1.5]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.5
[0.1.6]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.6
[0.1.7]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.7
[0.1.8]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.8
[0.1.9]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.9
[0.1.10]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.10
[0.1.11]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.11
[0.1.12]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.12
[0.1.13]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.13
[0.1.14]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.14
[0.1.15]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.1.15
[0.2.0]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.2.0
[0.2.1]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.2.1
[0.2.2]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.2.2
[0.3.0]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.3.0
[0.3.1]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.3.1
[0.3.2]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.3.2
[0.3.3]: https://github.com/Plasius-LTD/game-audio-web/releases/tag/v0.3.3
