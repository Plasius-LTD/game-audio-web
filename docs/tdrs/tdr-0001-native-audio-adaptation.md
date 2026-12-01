# TDR 0001: Native Audio Adaptation

Status: Accepted

Consume published core commands, reducer, authored-layer validator, ducking and
telemetry policy instead of duplicating domain admission. Keep fetch/decode and
media startup bounded; separately bound native device operations while retaining
ignored-work slots. Both dry and optional trusted room-response sends pass through
the same pause/mute gate and limiter. Occlusion rollback preserves basic distance
and pan. Authored layers use stable identities, at most eight layers and the
global voice limit; transitions never create an unbounded work queue.

Native browser qualification must use actual activation gestures and decoded
nonzero fixtures against a clocked device. Test doubles cover deterministic error,
timeout, cancellation, rollback and cleanup cases but do not constitute native
playback evidence. Never weaken autoplay or release gates to qualify the adapter.
