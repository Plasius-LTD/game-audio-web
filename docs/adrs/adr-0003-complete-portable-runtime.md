# ADR 0003: Complete Portable Runtime Adaptation

Status: Accepted

Context: Stories 890, 893, 895, 896 and 2557 require portable mixer commands,
authored score/ambience transitions, acoustic hints and bounded device failures.

Decision: Consume the released core reducer, music validator, ducking policy and
telemetry whitelist. Keep world truth and impulse-response authorship external.
Use bounded native operations that retain ignored-work slots, a master mute/pause
gate, at most eight authored layers within global capacity, and one optional
trusted shared convolver. Preserve unchanged live layers by authored identity.

Consequences: No provider credentials or arbitrary worklet URLs enter the client.
Room sends and narrowed stereo spread are presentation approximations, not a
full physical reflection/diffraction solver. Hosts evaluate foundation, music,
TTS, System and occlusion flags remotely; foundation rollback stops all audio,
while category rollback preserves unaffected playback. No new capability grant
is synthesized. README and runtime design define bounds and failure outcomes.
