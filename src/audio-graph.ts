import { GAME_AUDIO_BUSES, getDefaultGameAudioBus, type GameAudioBus, type GameAudioVector3, type PlayGameAudioCommand } from "@plasius/game-audio";
import type { WebAudioConnectableLike, WebAudioContextLike, WebAudioConvolverLike, WebAudioFilterLike, WebAudioGainLike, WebAudioListenerPose, WebAudioOcclusion, WebAudioPannerLike, WebAudioParamLike } from "./audio-types.js";

/** Set an AudioParam without restarting its transition on every animation frame. */
function parameter(param: WebAudioParamLike, value: number, time: number, smoothing: number): void {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(time);
  else { param.cancelScheduledValues?.(time); param.setValueAtTime?.(param.value, time); }
  if (smoothing > 0 && param.setTargetAtTime) param.setTargetAtTime(value, time, smoothing / 3);
  else if (param.setValueAtTime) param.setValueAtTime(value, time);
  else param.value = value;
}

export function validVector(vector: unknown): vector is GameAudioVector3 {
  return Array.isArray(vector) && vector.length === 3
    && Number.isFinite(vector[0]) && Number.isFinite(vector[1]) && Number.isFinite(vector[2]);
}
function unitVector(vector: GameAudioVector3): GameAudioVector3 {
  if (!validVector(vector)) throw new Error("AUDIO_INVALID_ORIENTATION");
  const maximum = Math.max(Math.abs(vector[0]), Math.abs(vector[1]), Math.abs(vector[2]));
  if (maximum === 0) throw new Error("AUDIO_INVALID_ORIENTATION");
  const scaled: GameAudioVector3 = [vector[0] / maximum, vector[1] / maximum, vector[2] / maximum];
  const length = Math.hypot(...scaled);
  return [scaled[0] / length, scaled[1] / length, scaled[2] / length];
}
function setVector(params: readonly [WebAudioParamLike, WebAudioParamLike, WebAudioParamLike], vector: GameAudioVector3, time: number, smoothing: number, scale = 1): void {
  const scaled: GameAudioVector3 = [vector[0] * scale, vector[1] * scale, vector[2] * scale];
  if (!validVector(scaled)) throw new Error("AUDIO_INVALID_POSITION");
  for (let i = 0; i < 3; i += 1) parameter(params[i]!, scaled[i]!, time, smoothing);
}
function disconnect(node: WebAudioConnectableLike): void { try { node.disconnect(); } catch { /* Idempotent browser teardown. */ } }

export interface AudioVoiceGraph {
  readonly command: PlayGameAudioCommand;
  readonly input: WebAudioGainLike;
  readonly materialGain: WebAudioGainLike;
  readonly filter?: WebAudioFilterLike;
  readonly panner?: WebAudioPannerLike;
  readonly send: WebAudioGainLike;
  readonly nodes: readonly WebAudioConnectableLike[];
  estimate: WebAudioOcclusion;
  duckFactor: number;
}
interface BusGraph { readonly dry: WebAudioGainLike; readonly wet: WebAudioGainLike; volume: number; }
interface RoomGraph { readonly convolver: WebAudioConvolverLike; readonly gain: WebAudioGainLike; }

/** The browser's native audio graph remains independent from collision work. */
export class AudioMixerGraph {
  readonly #context: WebAudioContextLike;
  readonly #smoothing: number;
  readonly #metersPerUnit: number;
  readonly #sampleRate: number;
  readonly #master: WebAudioGainLike;
  readonly #output: WebAudioConnectableLike | undefined;
  readonly #wet: WebAudioGainLike;
  readonly #buses = new Map<GameAudioBus, BusGraph>();
  readonly #voices = new Set<AudioVoiceGraph>();
  readonly #duckGains = new WeakMap<AudioVoiceGraph, WebAudioGainLike>();
  readonly #orientations = new WeakMap<AudioVoiceGraph, GameAudioVector3>();
  #room: RoomGraph | undefined;
  #retiring: RoomGraph | undefined;
  #roomTimer: ReturnType<typeof setTimeout> | undefined;
  #masterVolume = 1;
  #muted = false;
  #occlusionEnabled: boolean;

  constructor(context: WebAudioContextLike, smoothing: number, metersPerUnit: number, occlusionEnabled: boolean) {
    this.#context = context; this.#smoothing = smoothing; this.#metersPerUnit = metersPerUnit; this.#occlusionEnabled = occlusionEnabled;
    this.#sampleRate = context.sampleRate ?? 48_000;
    if (!Number.isInteger(this.#sampleRate) || this.#sampleRate < 8_000 || this.#sampleRate > 384_000
      || !Number.isFinite(smoothing) || smoothing < 0 || !Number.isFinite(metersPerUnit) || metersPerUnit <= 0) throw new Error("AUDIO_INVALID_GRAPH_OPTIONS");
    const nodes: WebAudioConnectableLike[] = [];
    const own = <T extends WebAudioConnectableLike>(node: T): T => { nodes.push(node); return node; };
    try {
      this.#master = own(context.createGain()); this.#master.gain.value = 1;
      const compressor = context.createDynamicsCompressor ? own(context.createDynamicsCompressor()) : undefined;
      this.#output = compressor;
      if (compressor) {
        compressor.threshold.value = -6; compressor.knee.value = 12; compressor.ratio.value = 12;
        compressor.attack.value = 0.003; compressor.release.value = 0.15;
        this.#master.connect(compressor); compressor.connect(context.destination);
      } else this.#master.connect(context.destination);
      this.#wet = own(context.createGain());
      for (const bus of GAME_AUDIO_BUSES) {
        if (bus === "master") continue;
        const dry = own(context.createGain()); const wet = own(context.createGain());
        dry.gain.value = 1; wet.gain.value = 1;
        dry.connect(this.#master); wet.connect(this.#wet);
        this.#buses.set(bus, { dry, wet, volume: 1 });
      }
    } catch (error) {
      for (const node of nodes) disconnect(node);
      throw error;
    }
  }

  createVoice(command: PlayGameAudioCommand, startTime: number): AudioVoiceGraph {
    const context = this.#context;
    const nodes: WebAudioConnectableLike[] = [];
    const own = <T extends WebAudioConnectableLike>(node: T): T => { nodes.push(node); return node; };
    try {
      const input = own(context.createGain()); const duckGain = own(context.createGain());
      const materialGain = own(context.createGain()); const send = own(context.createGain());
      const filter = command.spatial && context.createBiquadFilter ? own(context.createBiquadFilter()) : undefined;
      const panner = command.spatial && context.createPanner ? own(context.createPanner()) : undefined;
      if (filter) { filter.type = "lowpass"; filter.frequency.value = this.#cutoff(20_000); filter.Q.value = 0.707; }
      if (panner && command.spatial) {
        panner.panningModel = "HRTF"; panner.distanceModel = "inverse";
        panner.refDistance = command.spatial.refDistanceMeters ?? 1;
        panner.maxDistance = Math.max(panner.refDistance, command.spatial.maxDistanceMeters ?? 10_000);
        panner.rolloffFactor = command.spatial.rolloffFactor ?? 1;
        panner.coneOuterAngle = command.spatial.coneOuterAngle ?? 360;
        panner.coneInnerAngle = command.spatial.coneInnerAngle ?? panner.coneOuterAngle;
        panner.coneOuterGain = command.spatial.coneOuterGain ?? 0;
      }
      const busName = command.bus ?? getDefaultGameAudioBus(command.category);
      const bus = this.#buses.get(busName === "master" ? getDefaultGameAudioBus(command.category) : busName)!;
      input.gain.value = command.playback?.volume ?? 1;
      duckGain.gain.value = 1; materialGain.gain.value = 1; send.gain.value = command.playback?.reverbSend ?? 0;
      input.connect(duckGain); duckGain.connect(materialGain);
      let tail: WebAudioConnectableLike = materialGain;
      if (filter) { tail.connect(filter); tail = filter; }
      if (panner) { tail.connect(panner); tail = panner; }
      tail.connect(bus.dry); tail.connect(send); send.connect(bus.wet);
      const voice: AudioVoiceGraph = { command, input, materialGain, send, nodes, estimate: { gain: 1, lowPassHz: 20_000 }, duckFactor: 1, ...(filter ? { filter } : {}), ...(panner ? { panner } : {}) };
      if (command.spatial) this.setEmitter(voice, command.spatial.position, command.spatial.orientation, 0);
      const fade = command.playback?.fadeInSeconds ?? 0;
      if (fade > 0 && input.gain.linearRampToValueAtTime && input.gain.setValueAtTime) {
        input.gain.setValueAtTime(0, startTime);
        input.gain.linearRampToValueAtTime(command.playback?.volume ?? 1, startTime + fade);
      }
      this.#duckGains.set(voice, duckGain);
      this.#voices.add(voice);
      return voice;
    } catch (error) {
      for (const node of nodes) disconnect(node);
      throw error;
    }
  }

  release(voice: AudioVoiceGraph): void {
    this.#voices.delete(voice);
    this.#duckGains.delete(voice); this.#orientations.delete(voice);
    for (const node of voice.nodes) disconnect(node);
  }

  setMuted(muted: boolean): void {
    this.#muted = muted;
    // Mute must be immediate, including during a suspended audio clock.
    parameter(this.#master.gain, muted ? 0 : this.#masterVolume, this.#context.currentTime, muted ? 0 : this.#smoothing);
  }

  setBusVolume(bus: GameAudioBus, volume: number): void {
    if (!Number.isFinite(volume) || volume < 0 || volume > 1 || !GAME_AUDIO_BUSES.includes(bus)) throw new Error("AUDIO_INVALID_VOLUME");
    if (bus === "master") { this.#masterVolume = volume; this.setMuted(this.#muted); return; }
    const target = this.#buses.get(bus)!; target.volume = volume;
    parameter(target.dry.gain, volume, this.#context.currentTime, this.#smoothing);
    parameter(target.wet.gain, volume, this.#context.currentTime, this.#smoothing);
  }

  setListener(pose: WebAudioListenerPose): void {
    if (!validVector(pose.position)) throw new Error("AUDIO_INVALID_POSITION");
    const forward = unitVector(pose.forward ?? [0, 0, -1]);
    const rawUp = unitVector(pose.up ?? [0, 1, 0]);
    const dot = forward[0] * rawUp[0] + forward[1] * rawUp[1] + forward[2] * rawUp[2];
    const up = unitVector([rawUp[0] - dot * forward[0], rawUp[1] - dot * forward[1], rawUp[2] - dot * forward[2]]);
    const listener = this.#context.listener;
    if (!listener) return;
    const time = this.#context.currentTime;
    setVector([listener.positionX, listener.positionY, listener.positionZ], pose.position, time, this.#smoothing, this.#metersPerUnit);
    setVector([listener.forwardX, listener.forwardY, listener.forwardZ], forward, time, this.#smoothing);
    setVector([listener.upX, listener.upY, listener.upZ], up, time, this.#smoothing);
  }

  setEmitter(voice: AudioVoiceGraph, position: GameAudioVector3, orientation?: GameAudioVector3, smoothing = this.#smoothing): boolean {
    if (!validVector(position)) throw new Error("AUDIO_INVALID_POSITION");
    const direction = unitVector(orientation ?? this.#orientations.get(voice) ?? [0, 0, -1]);
    if (!voice.panner) return false;
    const panner = voice.panner; const time = this.#context.currentTime;
    setVector([panner.positionX, panner.positionY, panner.positionZ], position, time, smoothing, this.#metersPerUnit);
    setVector([panner.orientationX, panner.orientationY, panner.orientationZ], direction, time, smoothing);
    this.#orientations.set(voice, direction);
    return true;
  }

  setOcclusionEnabled(enabled: boolean): void {
    this.#occlusionEnabled = enabled;
    // Reset stale estimates on both transitions; the scheduler will repopulate.
    for (const voice of this.#voices) this.applyOcclusion(voice, { gain: 1, lowPassHz: 20_000 });
  }

  applyOcclusion(voice: AudioVoiceGraph, estimate: WebAudioOcclusion): boolean {
    if (!voice.command.spatial || voice.command.spatial.occlusion === false) return false;
    if (!Number.isFinite(estimate.gain) || estimate.gain < 0 || estimate.gain > 1 || !Number.isFinite(estimate.lowPassHz) || estimate.lowPassHz < 20 || (estimate.reverbSend !== undefined && (!Number.isFinite(estimate.reverbSend) || estimate.reverbSend < 0 || estimate.reverbSend > 1))) throw new Error("AUDIO_INVALID_OCCLUSION");
    const enabled = this.#occlusionEnabled;
    voice.estimate = estimate;
    parameter(voice.materialGain.gain, enabled ? (estimate.hardClipped ? 0 : estimate.gain) : 1, this.#context.currentTime, estimate.hardClipped && enabled ? 0 : this.#smoothing);
    if (voice.filter) parameter(voice.filter.frequency, this.#cutoff(enabled ? estimate.lowPassHz : 20_000), this.#context.currentTime, this.#smoothing);
    parameter(voice.send.gain, enabled ? (estimate.reverbSend ?? voice.command.playback?.reverbSend ?? 0) : (voice.command.playback?.reverbSend ?? 0), this.#context.currentTime, this.#smoothing);
    return true;
  }

  updateDucking(audible: readonly AudioVoiceGraph[]): void {
    const speech = audible.some(({ command }) => command.category === "tts" || command.category === "dialogue");
    const critical = audible.some(({ command }) => command.priority === "critical");
    for (const voice of this.#voices) {
      const { command } = voice;
      const protectedVoice = command.priority === "critical" || command.category === "system" || command.category === "ui";
      let factor = 1;
      if (!protectedVoice && critical) factor = 0.25;
      else if (!protectedVoice && speech) {
        if (command.category === "music") factor = 0.25;
        else if (command.category === "ambient") factor = 0.35;
        else if (command.category === "sfx") factor = 0.6;
      }
      if (factor === voice.duckFactor) continue;
      voice.duckFactor = factor;
      const duckGain = this.#duckGains.get(voice);
      if (duckGain) parameter(duckGain.gain, factor, this.#context.currentTime, factor < 1 ? this.#smoothing : Math.max(0.15, this.#smoothing));
    }
  }

  setImpulseResponse(buffer: unknown | null): void {
    if (buffer !== null && !this.#context.createConvolver) throw new Error("AUDIO_REVERB_UNAVAILABLE");
    const metadata = buffer as { sampleRate?: number; numberOfChannels?: number; duration?: number; length?: number } | null;
    if (buffer !== null && (typeof buffer !== "object" || Array.isArray(buffer))) throw new Error("AUDIO_INVALID_IMPULSE_RESPONSE");
    if (metadata && ((metadata.sampleRate !== undefined && metadata.sampleRate !== this.#sampleRate)
      || (metadata.numberOfChannels !== undefined && ![1, 2, 4].includes(metadata.numberOfChannels))
      || (metadata.duration !== undefined && (!Number.isFinite(metadata.duration) || metadata.duration <= 0 || metadata.duration > 20))
      || (metadata.length !== undefined && (!Number.isSafeInteger(metadata.length) || metadata.length <= 0 || metadata.length > this.#sampleRate * 20))
      || (metadata.duration === undefined && metadata.length === undefined))) throw new Error("AUDIO_INVALID_IMPULSE_RESPONSE");
    // Prepare the replacement before altering the audible room or its retirement timer.
    let nextRoom: RoomGraph | undefined;
    if (buffer !== null) {
      const nodes: WebAudioConnectableLike[] = [];
      try {
        const convolver = this.#context.createConvolver!(); nodes.push(convolver);
        const gain = this.#context.createGain(); nodes.push(gain);
        convolver.normalize = true; convolver.buffer = buffer; gain.gain.value = 0;
        convolver.connect(gain); gain.connect(this.#master);
        nextRoom = { convolver, gain };
      } catch (error) {
        for (const node of nodes) disconnect(node);
        throw error;
      }
    }
    if (this.#roomTimer !== undefined) clearTimeout(this.#roomTimer);
    if (this.#retiring) { disconnect(this.#retiring.convolver); disconnect(this.#retiring.gain); }
    this.#retiring = this.#room;
    this.#room = undefined;
    // Reconnect only current room nodes so retired impulse responses do not retain input edges.
    disconnect(this.#wet);
    if (this.#retiring) {
      this.#wet.connect(this.#retiring.convolver);
      parameter(this.#retiring.gain.gain, 0, this.#context.currentTime, 0.05);
    }
    if (nextRoom) {
      this.#wet.connect(nextRoom.convolver);
      this.#room = nextRoom;
      parameter(nextRoom.gain.gain, 1, this.#context.currentTime, 0.05);
    }
    this.#roomTimer = setTimeout(() => {
      if (this.#retiring) { disconnect(this.#retiring.convolver); disconnect(this.#retiring.gain); this.#retiring = undefined; }
      disconnect(this.#wet);
      if (this.#room) this.#wet.connect(this.#room.convolver);
      this.#roomTimer = undefined;
    }, 200);
  }

  dispose(): void {
    if (this.#roomTimer !== undefined) clearTimeout(this.#roomTimer);
    for (const voice of this.#voices) this.release(voice);
    for (const bus of this.#buses.values()) { disconnect(bus.dry); disconnect(bus.wet); }
    for (const room of [this.#room, this.#retiring]) if (room) { disconnect(room.convolver); disconnect(room.gain); }
    disconnect(this.#wet); disconnect(this.#master); if (this.#output) disconnect(this.#output);
  }

  #cutoff(frequency: number): number { return Math.min(frequency, this.#sampleRate * 0.49); }
}
