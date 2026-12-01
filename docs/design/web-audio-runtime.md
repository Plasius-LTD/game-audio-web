# Bounded Web Audio runtime design

## Requirements

- Product hosts provide the stored `game.audio.foundation.enabled` decision; this package never reads rollout environment variables.
- `AudioContext` is created only after explicit user activation and is lazily resumed.
- Play and stop commands use the portable `@plasius/game-audio` contract.
- Asset identifiers, URIs, encoded bytes, decoded cache entries, concurrent voices and timeouts are bounded.
- Decode, fetch, browser-policy and unsupported-asset failures return controlled outcomes and caption events rather than breaking gameplay.
- Mute, stop, and disposal are idempotent. Audio is never required for deterministic game completion.
- Asset-free cues use five fixed original oscillator envelopes, no fetch, and the same activation/mute/fallback lifecycle.

## Data flow

### Complete portable runtime (Stories 890, 893, 895, 896, 2557)

Transport operations carry a local intent revision so stale resume completion
cannot reopen output after a newer pause. Asynchronous mixer command transactions
reject overlapping updates with a bounded busy result rather than queueing or
reordering preference mutations.

The released core reducer validates mixer commands atomically before native
effects. Named snapshots are idempotent. Native resume/suspend/close operations
have finite deadlines and retain their in-flight slot when an underlying browser
promise ignores cancellation. A master output gate preserves mute/pause even if
the device does not suspend. Device readiness is never fabricated.

Authored music states contain at most eight stable layers. Unchanged live layers
are retained across region/state updates; replaced layers fade out while new
layers fade in, subject to the global voice bound. Missing/ended layers can retry.
Concurrent state changes are rejected rather than queued without bounds. The
shared core ducking policy preserves critical warnings and effects.

Spatial rollback keeps basic distance and pan. Spread narrows stereo pan toward
the center as a documented presentation approximation, not physical diffraction.
An optional trusted host-supplied, bounded impulse response enables one shared
convolver; each voice has a bounded wet send, and both paths pass through the
master gate and limiter. No arbitrary worklet or provider code is loaded.

Telemetry is opt-in and uses only the core content-free whitelist. Raw captions,
URLs, provider failures and world coordinates never enter telemetry. Remote flags
are host-evaluated; revocation stops only affected voices, except foundation
revocation which stops everything. React must project its own disable decision
into foundation before calling this adapter.

A host creates one runtime with a feature decision, context factory and optional asset fetcher. `activate()` is called synchronously from a user gesture. The first play command fetches and decodes a bounded buffer, connects a source through the master gain, records the voice, and emits a caption. Stop commands target a command or bus. Muting changes only the master gain; rendering and captions continue.

No credentials, user identifiers, learner source, or asset bodies are logged or returned in failures.

## Generated cue flow

`createGeneratedGameCuePlayer` is inert until `activate(true)` is called from a
trusted user gesture. `play()` maps `bounce`, `brick`, `life-loss`,
`level-clear`, or `win` to a bounded oscillator frequency and gain envelope.
At most the configured number of voices can run. Natural completion, mute,
explicit stop and disposal disconnect both oscillator and gain nodes.

Generated cues never fetch, decode, log, inspect learner source, or become
assessment evidence. A host renders equivalent visual and semantic feedback and
continues gameplay for every disabled, muted, unavailable or dropped result.
