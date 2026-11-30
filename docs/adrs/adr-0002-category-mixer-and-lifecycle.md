# ADR 0002: Category Mixer and Playback Lifecycle

Status: Accepted
Date: 2026-11-30

Reuse the portable game-audio admission policy. Each voice has a gain node and
optional low-pass/pan nodes feeding the master gain and browser compressor.
Speech and critical System voices duck music, ambience and effects. Streams use
media-element sources through the same graph; short assets use bounded decoding.
Stop, rollback and disposal cancel queued/pending work. Recheck mute and deadlines
after asynchronous loading. Isolate caption observers from resource cleanup.
Spatial adapters remain outside the Web Audio graph and supply numeric estimates.
