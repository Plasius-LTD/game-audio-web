# ADR 0003: Collision-aware browser playback

Status: accepted for implementation candidate; production adoption pending.
Date: 2026-11-30.

## Context

The existing adapter decodes short buffers and routes every source to one gain. It cannot
provide world-localized dialogue/effects, long streaming tracks, category mixing or collision
filtering. Its asynchronous loads can outlive cancellation and mute. The existing package suite
already assigns commands to `game-audio`, acoustic sampling to `game-audio-spatial`, playback to
this package and product composition to the host.

## Decision

Keep the public runtime factory and original command categories. Add optional portable playback
and emitter contracts upstream, then implement native Web Audio panners, low-pass filters,
category buses, smoothed material gain, per-voice priority-aware ducking and authored convolution.
Use separate modules for graph construction, asset cache/lifecycle and runtime command ownership.
Each playback creates its own source; reusable decoded buffers are cached by asset/hash/URI.

World queries never execute on the audio rendering thread. The host shares its collision snapshot
through the spatial package and applies estimates by command ID. Native panners apply distance;
collision estimates apply material transmission only. The existing GPU performance governor owns
the high/balanced/low workload decisions, preserving one-ray occlusion under pressure.

Stream assets use browser media elements with anonymous CORS. Precise regions, delayed starts and
source-content duration use buffer sources. Independent media elements and independently loaded
buffers do not constitute a synchronized music-stem transport.

Rollout keys remain `game.audio.foundation.enabled` and `game.audio.sfx-occlusion.enabled`, evaluated
by the product's stored flag service. TTS/music/System access flags remain host admission policy.
Disabling foundation stops all active and pending sources. Disabling occlusion restores neutral
material filtering and retains panning/distance. The host propagates occlusion changes to the
scheduler as well. No local environment variable is a production rollout control.

## Consequences

- The high-tier path offers HRTF direction, authored material muffling and room convolution.
  It does not claim diffraction, wave simulation, reflected acoustic paths or calibrated materials.
- Retained audio nodes are bounded by voice admission; decoded cache and compressed fetches have
  separate byte limits. Browser decoder scratch and currently-playing PCM are additional memory.
- Stop, mute, disable, deadlines and disposal invalidate pending work. Native decode or browser
  tasks already executing may finish, but their results cannot resurrect a cancelled command.
- Critical/UI sounds and master mute remain protected while overlapping dialogue ducks background
  sources. Captions are local presentation data, not telemetry.
- Runtime snapshots contain counts/flags only, with no speech, source URLs or world coordinates.
- Real device listening and performance qualification remain release evidence requirements.

## Verification and delivery

Tracked under package Tasks #1/#2 and site Epic #884. New requirement-derived tests reproduce the
previous loading races and cover graph routing, HRTF/filter parameters, stream lifecycle, memory
bounds, ducking, recovery and remote flag rollback. The optional browser harness verifies native
rendered PCM, rather than relying only on node mocks.

This candidate depends on unpublished upstream core additions. Validate the coordinated source
archives locally, release core through the approved `cd.yml`, then update this package's actual
dependency minimum/lockfile and rerun CI before merging/publishing the browser consumer. No local
package publication, fabricated release version, or production flag activation is part of this ADR.
