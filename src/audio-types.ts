import type { GameAudioBus, GameAudioCommand, GameAudioVector3 } from "@plasius/game-audio";

/** Injectable Web Audio surfaces. Optional methods preserve basic legacy adapters. */
export interface WebAudioParamLike {
  value: number;
  cancelScheduledValues?(time: number): void;
  cancelAndHoldAtTime?(time: number): void;
  setValueAtTime?(value: number, time: number): unknown;
  setTargetAtTime?(value: number, time: number, timeConstant: number): unknown;
  linearRampToValueAtTime?(value: number, endTime: number): unknown;
}
export interface WebAudioConnectableLike { connect(destination: unknown): unknown; disconnect(): void; }
export interface WebAudioGainLike extends WebAudioConnectableLike { readonly gain: WebAudioParamLike; }
export interface WebAudioBufferSourceLike extends WebAudioConnectableLike {
  buffer: unknown;
  onended: (() => void) | null;
  loop?: boolean;
  loopStart?: number;
  loopEnd?: number;
  readonly playbackRate?: WebAudioParamLike;
  start(when?: number, offset?: number, duration?: number): void;
  stop(when?: number): void;
}
export interface WebAudioPannerLike extends WebAudioConnectableLike {
  panningModel: "HRTF" | "equalpower";
  distanceModel: "inverse" | "linear" | "exponential";
  refDistance: number; maxDistance: number; rolloffFactor: number;
  coneInnerAngle: number; coneOuterAngle: number; coneOuterGain: number;
  readonly positionX: WebAudioParamLike; readonly positionY: WebAudioParamLike; readonly positionZ: WebAudioParamLike;
  readonly orientationX: WebAudioParamLike; readonly orientationY: WebAudioParamLike; readonly orientationZ: WebAudioParamLike;
}
export interface WebAudioFilterLike extends WebAudioConnectableLike {
  type: "lowpass";
  readonly frequency: WebAudioParamLike;
  readonly Q: WebAudioParamLike;
}
export interface WebAudioConvolverLike extends WebAudioConnectableLike { buffer: unknown; normalize: boolean; }
export interface WebAudioCompressorLike extends WebAudioConnectableLike {
  readonly threshold: WebAudioParamLike; readonly knee: WebAudioParamLike;
  readonly ratio: WebAudioParamLike; readonly attack: WebAudioParamLike; readonly release: WebAudioParamLike;
}
export interface WebAudioListenerLike {
  readonly positionX: WebAudioParamLike; readonly positionY: WebAudioParamLike; readonly positionZ: WebAudioParamLike;
  readonly forwardX: WebAudioParamLike; readonly forwardY: WebAudioParamLike; readonly forwardZ: WebAudioParamLike;
  readonly upX: WebAudioParamLike; readonly upY: WebAudioParamLike; readonly upZ: WebAudioParamLike;
}
export interface WebAudioMediaElementLike {
  src: string; crossOrigin: string | null; preload: string; loop: boolean; currentTime: number; playbackRate: number;
  onended: (() => void) | null; onerror: (() => void) | null;
  play(): Promise<void>; pause(): void; load(): void; removeAttribute(name: string): void;
}
export interface WebAudioContextLike {
  state: "suspended" | "running" | "closed" | "interrupted";
  readonly currentTime: number; readonly destination: unknown;
  readonly sampleRate?: number; readonly listener?: WebAudioListenerLike;
  createGain(): WebAudioGainLike;
  createBufferSource(): WebAudioBufferSourceLike;
  createPanner?(): WebAudioPannerLike;
  createBiquadFilter?(): WebAudioFilterLike;
  createConvolver?(): WebAudioConvolverLike;
  createDynamicsCompressor?(): WebAudioCompressorLike;
  createMediaElementSource?(element: WebAudioMediaElementLike): WebAudioConnectableLike;
  decodeAudioData(bytes: ArrayBuffer): Promise<unknown>;
  resume(): Promise<void>; close(): Promise<void>;
}
export type WebAudioActivationStatus = "ready" | "waiting-for-user-activation" | "disabled" | "muted" | "unavailable" | "disposed";
export interface WebAudioActivationResult { readonly status: WebAudioActivationStatus; readonly reasonCode: string; }
export type WebAudioCommandStatus = "played" | "stopped" | "disabled" | "waiting-for-user-activation" | "muted" | "expired" | "dropped-limit" | "failed" | "disposed";
export interface WebAudioCommandResult {
  readonly commandId: string; readonly status: WebAudioCommandStatus; readonly reasonCode: string; readonly affectedVoices: number;
}
export interface WebAudioCaptionEvent { readonly commandId: string; readonly status: WebAudioCommandStatus; readonly caption: string; }
/** Playback lifetime only: no asset data, speech text or world position is included. */
export interface WebAudioVoiceEndedEvent {
  readonly commandId: string;
  readonly status: "ended" | "stopped";
}
export interface WebAudioListenerPose {
  readonly position: GameAudioVector3; readonly forward?: GameAudioVector3; readonly up?: GameAudioVector3;
}
/** Direct-path material attenuation ONLY. The native panner applies distance once. */
export interface WebAudioOcclusion {
  readonly gain: number; readonly lowPassHz: number; readonly hardClipped?: boolean; readonly reverbSend?: number;
}
export interface WebAudioRuntimeSnapshot {
  readonly activeVoices: number; readonly pendingVoices: number; readonly cachedAssets: number; readonly cachedBytes: number;
  readonly featureEnabled: boolean; readonly occlusionEnabled: boolean; readonly muted: boolean; readonly disposed: boolean;
}
export interface CreateWebAudioRuntimeOptions {
  /** The host's stored foundation flag decision; can change through setFeatureEnabled. */
  readonly featureEnabled: boolean;
  readonly occlusionEnabled?: boolean;
  readonly muted?: boolean;
  readonly maximumVoices?: number;
  readonly maximumCachedAssets?: number;
  readonly maximumAssetBytes?: number;
  /** Byte bound on decoded PCM, independent of compressed transfer size. */
  readonly maximumDecodedBytes?: number;
  readonly fetchTimeoutMs?: number;
  readonly smoothingSeconds?: number;
  /** Convert renderer world positions into metres without changing renderer coordinates. */
  readonly metersPerUnit?: number;
  readonly contextFactory?: () => WebAudioContextLike;
  /** Defaults to true. Set false when supplying a context shared with another owner. */
  readonly closeContextOnDispose?: boolean;
  readonly mediaElementFactory?: () => WebAudioMediaElementLike;
  readonly fetchAsset?: (uri: string, signal: AbortSignal) => Promise<ArrayBuffer>;
  readonly onCaption?: (event: WebAudioCaptionEvent) => void;
  /** Release host emitter tracking after natural completion or cancellation. Observer failures are isolated. */
  readonly onVoiceEnded?: (event: WebAudioVoiceEndedEvent) => void;
  readonly now?: () => number;
}
export interface WebAudioRuntime {
  activate(hasUserActivation: boolean): Promise<WebAudioActivationResult>;
  execute(command: GameAudioCommand): Promise<WebAudioCommandResult>;
  setMuted(muted: boolean): void;
  setFeatureEnabled(enabled: boolean): void;
  setOcclusionEnabled(enabled: boolean): void;
  setBusVolume(bus: GameAudioBus, volume: number): void;
  setListenerPose(pose: WebAudioListenerPose): void;
  setEmitterPose(commandId: string, position: GameAudioVector3, orientation?: GameAudioVector3): boolean;
  applyOcclusion(commandId: string, estimate: WebAudioOcclusion): boolean;
  /** Authored AudioBuffer at the context sample rate, or null to disable the room response. */
  setReverbImpulseResponse(buffer: unknown | null): void;
  getSnapshot(): WebAudioRuntimeSnapshot;
  stopAll(): number;
  dispose(): Promise<void>;
}
