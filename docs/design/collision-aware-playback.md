# Collision-aware playback

Status: implementation candidate, 2026-11-30. Extends the existing audio runtime design and Epic Plasius-LTD/plasius-ltd-site#884; package Tasks #1 and #2 remain the delivery records.

## Intent and boundaries

The browser runtime owns continuous playback, asset lifecycle and mixing. `@plasius/game-audio` owns portable commands. `@plasius/game-audio-spatial` samples the host's collision world independently and returns material attenuation. The host connects these packages using stable emitter IDs. Audio never changes authoritative collision geometry.

Speech, dialogue, effects, ambience, music, System/UI and diagnostic sounds retain their existing buses. World-attached speech and effects use HRTF panning, directional cones, inverse-distance attenuation and smoothed material gain/low-pass filtering. Music, ambience beds and System/UI playback are non-positional unless the command explicitly supplies an emitter. Long tracks use media-element streaming; decoded buffers support repeatable loop regions and starts delayed relative to asset readiness. Independent commands do not share an absolute music transport, so synchronised stems require further host scheduling support.

## Fidelity and budgets

Start with the spatial package's high profile: nine deterministic visibility samples per emitter at 20 Hz, under a global ray budget. The existing GPU performance governor selects balanced (five samples, 12 Hz) and low (one sample, 5 Hz) profiles. Every tier retains occlusion. Playback never waits for collision work. Results apply only to the current world/emitter revision; missing work retains the last valid estimate. The host must measure performance on target devices before treating these initial values as qualified budgets.

Collision queries use the renderer's world coordinates, right-handed with Y up. A host adapter supplies metre conversion, current world revision, acoustic materials and collider exclusions. The current GPU packages expose collider data and reference intersections but no reusable collision-world query service. The spatial package therefore provides shared-AABB and shared-renderer-BVH implementations plus a typed query port. The BVH adapter reuses the renderer triangle intersector and existing CPU-accessible world-space arrays. GPU-only and instanced layouts remain explicit backend limitations rather than fabricated renderer methods.

Native panners own distance attenuation. Spatial estimates passed into `applyOcclusion` must exclude distance attenuation. Multi-ray material transmission is a direct-path approximation, not diffraction or physically traced reflections. A shared, authored impulse response provides optional room reverberation; acoustic coefficients are authored game parameters, not optical renderer material values.

## Lifecycle and resource rules

- Context creation and resume occur only after host-confirmed user activation and an enabled foundation flag.
- Feature disable cancels pending loads and stops playback; occlusion disable resets material filters while preserving distance/panning.
- Pending commands reserve voice capacity. Higher-priority arrivals may replace lower-priority voices; equal-priority overflow is dropped.
- Asset fetch/decode work is deduplicated, cancellable, time-bounded and limited. Compressed bytes and decoded PCM cache bytes have separate caps.
- Stop, mute, deadlines and disposal are rechecked after asynchronous work. No late callback may resurrect a source or disposed graph.
- Category volume and mute affect both dry and reverberant paths. Speech and critical alerts duck only appropriate lower-priority buses, with smoothed recovery after the final ducking source ends.
- Callers provide playable speech assets; provider credentials and speech synthesis remain in `@plasius/ai-speech`.
- Captions are local presentation events and never analytics payloads. Diagnostic snapshots contain counts and reason codes, not utterances, URLs or player coordinates.

## Verification and release

Tests cover category routing, streaming, panning/filter parameters, overlapping ducking, flag fallback, cache and voice budgets, and cancellation races. A real-browser/offline rendering check is required before claiming audible quality; mocked nodes establish graph/lifecycle correctness only. Run package tests, coverage, lint, types, build and public package checks. Coordinate the new portable command release before publishing the browser consumer. Publication remains through the approved `cd.yml` path.

No production flags or active game runtime have been changed. Host wiring and listening/device qualification must be recorded before claiming a live game integration.
