import {
  createGameAudioPolicy,
  createAudioTelemetry,
  getGameAudioDuckingGain,
  reduceGameAudioMixerSnapshot,
  validateGameAudioMusicState,
  getDefaultGameAudioBus,
  type GameAudioPolicy,
  type GameAudioFlags,
  type GameAudioSpatialParameters,
  type GameAudioMixerSnapshot,
  type GameAudioBus,
  type GameAudioCommand,
  type PlayGameAudioCommand,
  type StopGameAudioCommand,
  type GameAudioMixerCommand,
  type GameAudioMusicState,
  type GameAudioTelemetry,
} from "@plasius/game-audio";
import { NativeAudioOperations } from "./native-operations.js";

export * from "./generated-game-cue-player.js";

export interface GameAudioPackageDescriptor {
  readonly packageName: string;
  readonly featureFlagId: string;
  readonly envPrefix: string;
  readonly summary: string;
}

export const GAME_AUDIO_WEB_PACKAGE = "@plasius/game-audio-web";
export const GAME_AUDIO_WEB_ENV_PREFIX = "GAME_AUDIO_WEB";
export const GAME_AUDIO_WEB_FEATURE_FLAG_ID = "game.audio.foundation.enabled";

export type WebAudioRuntimePlanStatus =
  | "ready-to-initialize"
  | "waiting-for-user-activation"
  | "disabled-by-feature-flag"
  | "muted-fallback";

export interface WebAudioRuntimePlanInput {
  readonly featureEnabled: boolean;
  readonly hasUserActivation: boolean;
  readonly muted: boolean;
}

export interface WebAudioRuntimePlan {
  readonly status: WebAudioRuntimePlanStatus;
  readonly shouldCreateAudioContext: boolean;
  readonly reasonCode: string;
}

export const packageDescriptor: GameAudioPackageDescriptor = Object.freeze({
  packageName: GAME_AUDIO_WEB_PACKAGE,
  featureFlagId: GAME_AUDIO_WEB_FEATURE_FLAG_ID,
  envPrefix: GAME_AUDIO_WEB_ENV_PREFIX,
  summary:
    "Bounded, lazy, user-activated Web Audio playback for Plasius game-audio commands.",
});

/** Plan lifecycle without touching a browser global. */
export function planWebAudioRuntime(
  input: WebAudioRuntimePlanInput,
): WebAudioRuntimePlan {
  if (!input.featureEnabled) {
    return Object.freeze({
      status: "disabled-by-feature-flag",
      shouldCreateAudioContext: false,
      reasonCode: "game-audio-foundation-disabled",
    });
  }
  if (input.muted) {
    return Object.freeze({
      status: "muted-fallback",
      shouldCreateAudioContext: false,
      reasonCode: "audio-muted",
    });
  }
  if (!input.hasUserActivation) {
    return Object.freeze({
      status: "waiting-for-user-activation",
      shouldCreateAudioContext: false,
      reasonCode: "browser-user-activation-required",
    });
  }
  return Object.freeze({
    status: "ready-to-initialize",
    shouldCreateAudioContext: true,
    reasonCode: "web-audio-ready",
  });
}

export interface WebAudioConnectableLike {
  connect(destination: unknown): unknown;
  disconnect(): void;
}

export interface WebAudioGainLike extends WebAudioConnectableLike {
  readonly gain: WebAudioParamLike;
}
export interface WebAudioParamLike { value: number; setTargetAtTime?(value: number, time: number, timeConstant: number): void; }
export interface WebAudioFilterLike extends WebAudioConnectableLike { type: string; readonly frequency: WebAudioParamLike; }
export interface WebAudioPannerLike extends WebAudioConnectableLike { readonly pan: WebAudioParamLike; }
/** Trusted host-decoded response, bounded before graph creation. */
export interface WebAudioImpulseResponseLike { readonly duration: number; readonly length: number; readonly numberOfChannels: number; }
export interface WebAudioConvolverLike extends WebAudioConnectableLike { buffer: unknown; }

export interface WebAudioBufferSourceLike extends WebAudioConnectableLike {
  buffer: unknown;
  loop?: boolean;
  onended: (() => void) | null;
  start(when?: number, offset?: number): void;
  stop(when?: number): void;
}
export interface WebAudioMediaLike {
  src: string;
  loop: boolean;
  currentTime: number;
  onended: ((event: Event) => void) | null;
  crossOrigin: string | null;
  preload: string;
  play(): Promise<void>;
  pause(): void;
  load(): void;
}

/** Minimal injectable browser surface used for deterministic package tests. */
export interface WebAudioContextLike {
  state: "suspended" | "running" | "closed" | "interrupted";
  readonly currentTime: number;
  readonly destination: unknown;
  createGain(): WebAudioGainLike;
  createBufferSource(): WebAudioBufferSourceLike;
  createBiquadFilter?(): WebAudioFilterLike;
  createStereoPanner?(): WebAudioPannerLike;
  suspend?(): Promise<void>;
  createMediaElementSource?(media: WebAudioMediaLike): WebAudioConnectableLike;
  createDynamicsCompressor?(): WebAudioConnectableLike;
  createConvolver?(): WebAudioConvolverLike;
  decodeAudioData(bytes: ArrayBuffer): Promise<unknown>;
  resume(): Promise<void>;
  close(): Promise<void>;
}

export interface WebAudioCaptionEvent {
  readonly commandId: string;
  readonly status: WebAudioCommandStatus;
  readonly caption: string;
}

export type WebAudioActivationStatus =
  | "ready"
  | "waiting-for-user-activation"
  | "disabled"
  | "muted"
  | "unavailable"
  | "disposed";

export interface WebAudioActivationResult {
  readonly status: WebAudioActivationStatus;
  readonly reasonCode: string;
}

export type WebAudioCommandStatus =
  | "updated"
  | "deferred"
  | "duplicate"
  | "played"
  | "stopped"
  | "disabled"
  | "waiting-for-user-activation"
  | "muted"
  | "expired"
  | "dropped-limit"
  | "failed"
  | "disposed";

export interface WebAudioCommandResult {
  readonly commandId: string;
  readonly status: WebAudioCommandStatus;
  readonly reasonCode: string;
  readonly affectedVoices: number;
}

export interface CreateWebAudioRuntimeOptions {
  /** Result of the host's stored feature-flag evaluation. */
  readonly featureEnabled: boolean;
  readonly flags?: GameAudioFlags;
  readonly muted?: boolean;
  readonly maximumVoices?: number;
  readonly maximumCachedAssets?: number;
  readonly maximumAssetBytes?: number;
  readonly fetchTimeoutMs?: number;
  readonly nativeTimeoutMs?: number;
  readonly roomImpulseResponse?: WebAudioImpulseResponseLike;
  readonly onTelemetry?: (event: Readonly<GameAudioTelemetry>) => void;
  readonly includeSpeechTelemetryMetadata?: boolean;
  readonly contextFactory?: () => WebAudioContextLike;
  readonly mediaFactory?: () => WebAudioMediaLike;
  readonly fetchAsset?: (uri: string, signal: AbortSignal) => Promise<ArrayBuffer>;
  readonly onCaption?: (event: WebAudioCaptionEvent) => void;
  readonly now?: () => number;
}

export interface WebAudioRuntime {
  activate(hasUserActivation: boolean): Promise<WebAudioActivationResult>;
  execute(command: GameAudioCommand): Promise<WebAudioCommandResult>;
  /** Apply at most eight authored layers, preserving unchanged live sources. */
  setMusicState(state: GameAudioMusicState): Promise<readonly WebAudioCommandResult[]>;
  setMuted(muted: boolean): void;
  setVolume(bus: GameAudioBus, volume: number): void;
  setFlags(flags: GameAudioFlags): void;
  updateSpatial(commandId: string, parameters: GameAudioSpatialParameters): void;
  snapshot(): GameAudioMixerSnapshot & { readonly queuedVoices: number; readonly ducked: boolean };
  pause(): Promise<void>;
  resume(): Promise<void>;
  stopAll(): number;
  dispose(): Promise<void>;
}

interface Voice {
  readonly commandId: string;
  readonly bus: GameAudioBus;
  readonly source: WebAudioBufferSourceLike;
  readonly gain: WebAudioGainLike;
  readonly filter?: WebAudioFilterLike;
  readonly panner?: WebAudioPannerLike;
  readonly command: PlayGameAudioCommand;
  readonly wetGain?: WebAudioGainLike;
  fadeTimer?: ReturnType<typeof setTimeout>;
  mixGain: number;
  readonly fadeInSeconds: number;
  spatial?: GameAudioSpatialParameters;
  readonly media?: WebAudioMediaLike;
}

interface ResolvedOptions {
  readonly featureEnabled: boolean;
  readonly maximumVoices: number;
  readonly maximumCachedAssets: number;
  readonly maximumAssetBytes: number;
  readonly fetchTimeoutMs: number;
  readonly nativeTimeoutMs: number;
  readonly roomImpulseResponse?: WebAudioImpulseResponseLike;
  readonly onTelemetry?: (event: Readonly<GameAudioTelemetry>) => void;
  readonly includeSpeechTelemetryMetadata: boolean;
  readonly contextFactory: () => WebAudioContextLike;
  readonly mediaFactory: () => WebAudioMediaLike;
  readonly fetchAsset: (uri: string, signal: AbortSignal) => Promise<ArrayBuffer>;
  readonly onCaption?: (event: WebAudioCaptionEvent) => void;
  readonly now: () => number;
}

const identifierPattern = /^[a-z0-9][a-z0-9._-]{0,99}$/iu;

function boundedInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error("GAME_AUDIO_WEB_INVALID_OPTIONS");
  }
  return value;
}

function defaultContextFactory(): WebAudioContextLike {
  const scope = globalThis as unknown as {
    AudioContext?: new () => WebAudioContextLike;
    webkitAudioContext?: new () => WebAudioContextLike;
  };
  const Context = scope.AudioContext ?? scope.webkitAudioContext;
  if (!Context) throw new Error("GAME_AUDIO_WEB_CONTEXT_UNAVAILABLE");
  return new Context();
}

async function defaultFetchAsset(
  uri: string,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await fetch(uri, {
    signal,
    credentials: "omit",
    cache: "force-cache",
  });
  if (!response.ok) throw new Error("GAME_AUDIO_WEB_ASSET_FETCH_FAILED");
  return response.arrayBuffer();
}

function resolveOptions(options: CreateWebAudioRuntimeOptions): ResolvedOptions {
  const impulse = options.roomImpulseResponse;
  if (impulse && (!Number.isFinite(impulse.duration) || impulse.duration <= 0 || impulse.duration > 10
    || !Number.isInteger(impulse.length) || impulse.length < 1 || impulse.length > 1_920_000
    || !Number.isInteger(impulse.numberOfChannels) || impulse.numberOfChannels < 1 || impulse.numberOfChannels > 2)) throw new RangeError("Invalid room impulse response");
  return {
    featureEnabled: options.featureEnabled,
    maximumVoices: boundedInteger(options.maximumVoices, 16, 1, 64),
    maximumCachedAssets: boundedInteger(options.maximumCachedAssets, 32, 1, 128),
    maximumAssetBytes: boundedInteger(
      options.maximumAssetBytes,
      2 * 1024 * 1024,
      1,
      8 * 1024 * 1024,
    ),
    fetchTimeoutMs: boundedInteger(options.fetchTimeoutMs, 5_000, 100, 10_000),
    nativeTimeoutMs: boundedInteger(options.nativeTimeoutMs, 2_000, 100, 10_000),
    ...(impulse ? { roomImpulseResponse: impulse } : {}),
    ...(options.onTelemetry ? { onTelemetry: options.onTelemetry } : {}),
    includeSpeechTelemetryMetadata: options.includeSpeechTelemetryMetadata === true,
    contextFactory: options.contextFactory ?? defaultContextFactory,
    mediaFactory: options.mediaFactory ?? (() => new Audio()),
    fetchAsset: options.fetchAsset ?? defaultFetchAsset,
    ...(options.onCaption === undefined ? {} : { onCaption: options.onCaption }),
    now: options.now ?? Date.now,
  };
}

function result(
  commandId: string,
  status: WebAudioCommandStatus,
  reasonCode: string,
  affectedVoices = 0,
): WebAudioCommandResult {
  return Object.freeze({ commandId, status, reasonCode, affectedVoices });
}

function validCommand(command: GameAudioCommand): boolean {
  return identifierPattern.test(command.commandId)
    && ["play", "stop", "pause", "resume", "update-bus", "update-snapshot"].includes(command.type)
    && Number.isFinite(command.issuedAtEpochMs)
    && (
      command.deadlineEpochMs === undefined
      || Number.isFinite(command.deadlineEpochMs)
    ) && (command.type !== "play" || (
      (command.offsetSeconds === undefined || (Number.isFinite(command.offsetSeconds) && command.offsetSeconds >= 0))
      && (command.fadeSeconds === undefined || (Number.isFinite(command.fadeSeconds) && command.fadeSeconds >= 0 && command.fadeSeconds <= 30))
      && (command.spatial === undefined || validSpatial(command.spatial))
    ));
}

function validAssetUri(uri: string): boolean {
  if (uri.length < 1 || uri.length > 2_048) return false;
  if (uri.startsWith("/")) return !uri.startsWith("//");
  try {
    const parsed = new URL(uri);
    return parsed.protocol === "https:"
      || (parsed.protocol === "data:" && /^data:audio\//iu.test(uri));
  } catch {
    return false;
  }
}

function validSpatial(value: GameAudioSpatialParameters): boolean {
  return Number.isFinite(value.gain) && value.gain >= 0 && value.gain <= 1
    && Number.isFinite(value.lowPassHz) && value.lowPassHz >= 20 && value.lowPassHz <= 24000
    && Number.isFinite(value.pan) && Math.abs(value.pan) <= 1
    && [value.distanceGain, value.spread, value.reverbSend].every(number => number === undefined || Number.isFinite(number) && number >= 0 && number <= 1);
}

class BrowserWebAudioRuntime implements WebAudioRuntime {
  readonly #options: ResolvedOptions;
  readonly #voices = new Map<string, Voice>();
  readonly #buffers = new Map<string, unknown>();
  readonly #pending = new Map<string, { command: PlayGameAudioCommand; controller: AbortController }>();
  readonly #queue = new Map<string, PlayGameAudioCommand>();
  readonly #policy: GameAudioPolicy;
  readonly #native: NativeAudioOperations;
  readonly #lifetime = new AbortController();
  readonly #layers = new Map<string, { commandId: string; identity: string }>();
  #musicBusy = false;
  #mixerBusy = false;
  #transportGeneration = 0;
  #musicGeneration = 0;
  #snapshotId: string | undefined;
  #flags: GameAudioFlags;
  #volumes: Partial<Record<GameAudioBus, number>> = {};
  #context: WebAudioContextLike | undefined;
  #masterGain: WebAudioGainLike | undefined;
  #limiter: WebAudioConnectableLike | undefined;
  #convolver: WebAudioConvolverLike | undefined;
  #muted: boolean;
  #disposed = false;
  #paused = false;

  constructor(options: CreateWebAudioRuntimeOptions) {
    this.#options = resolveOptions(options);
    this.#native = new NativeAudioOperations(this.#options.nativeTimeoutMs);
    this.#muted = options.muted ?? false;
    this.#flags = { ...options.flags, foundation: options.featureEnabled };
    this.#policy = createGameAudioPolicy({ flags: this.#flags, maximumVoices: this.#options.maximumVoices, muted: this.#muted });
  }

  async activate(hasUserActivation: boolean): Promise<WebAudioActivationResult> {
    if (this.#disposed) {
      return { status: "disposed", reasonCode: "audio-runtime-disposed" };
    }
    const plan = planWebAudioRuntime({
      featureEnabled: this.#flags.foundation === true,
      hasUserActivation,
      muted: this.#muted,
    });
    if (plan.status === "disabled-by-feature-flag") {
      return { status: "disabled", reasonCode: plan.reasonCode };
    }
    if (plan.status === "muted-fallback") {
      return { status: "muted", reasonCode: plan.reasonCode };
    }
    if (plan.status === "waiting-for-user-activation") {
      return { status: "waiting-for-user-activation", reasonCode: plan.reasonCode };
    }
    try {
      if (!this.#context) {
        this.#context = this.#options.contextFactory();
        this.#masterGain = this.#context.createGain();
        this.#gateOutput();
        this.#limiter = this.#context.createDynamicsCompressor?.();
        this.#masterGain.connect(this.#limiter ?? this.#context.destination);
        this.#limiter?.connect(this.#context.destination);
        if (this.#options.roomImpulseResponse && this.#context.createConvolver) {
          this.#convolver = this.#context.createConvolver();
          this.#convolver.buffer = this.#options.roomImpulseResponse;
          this.#convolver.connect(this.#masterGain);
        }
      }
      if (this.#context.state === "suspended" || this.#context.state === "interrupted") {
        await this.#native.run("resume", () => this.#context!.resume(), this.#lifetime.signal);
      }
      if (this.#disposed || this.#flags.foundation !== true || this.#context.state !== "running") return { status: "unavailable", reasonCode: "web-audio-unavailable" };
      return { status: "ready", reasonCode: "web-audio-ready" };
    } catch {
      return { status: "unavailable", reasonCode: "web-audio-unavailable" };
    }
  }

  async execute(command: GameAudioCommand): Promise<WebAudioCommandResult> {
    if (this.#disposed) return result(command.commandId, "disposed", "audio-runtime-disposed");
    if (!validCommand(command)) return result(command.commandId, "failed", "invalid-audio-command");
    if (command.type === "stop") return this.#stop(command);
    if (command.type !== "play") return this.#applyMixer(command);
    if (!this.#enabled(command)) return this.#captioned(command, "disabled", "game-audio-feature-disabled");
    if (command.deadlineEpochMs !== undefined && command.deadlineEpochMs < this.#options.now()) {
      return result(command.commandId, "expired", "audio-command-deadline-expired");
    }
    if (this.#muted) return this.#captioned(command, "muted", "audio-muted");
    if (!this.#context || !this.#masterGain) {
      return this.#captioned(
        command,
        "waiting-for-user-activation",
        "browser-user-activation-required",
      );
    }
    const plan = this.#policy.plan(command, this.#options.now());
    if (plan.status === "deferred") {
      if (this.#queue.size >= 32) return this.#captioned(command, "dropped-limit", "audio-queue-limit");
      this.#queue.set(command.commandId, command);
      return this.#captioned(command, "deferred", "audio-speech-queued");
    }
    if (plan.status !== "ready") {
      const status = plan.status === "limited" || plan.status === "cooldown" ? "dropped-limit" : plan.status === "invalid" ? "failed" : plan.status;
      return this.#captioned(command, status, `audio-${plan.status}`);
    }
    for (const id of plan.cancelCommandIds) {
      this.#pending.get(id)?.controller.abort();
      this.#queue.delete(id);
      this.#stopMatching(voice => voice.commandId === id);
    }
    return this.#play(command);
  }

  async setMusicState(state: GameAudioMusicState): Promise<readonly WebAudioCommandResult[]> {
    if (!validateGameAudioMusicState(state)) throw new RangeError("Invalid music state");
    if (this.#musicBusy) throw new Error("GAME_AUDIO_MUSIC_TRANSITION_BUSY");
    if (this.#disposed) return [];
    this.#musicBusy = true;
    const generation = ++this.#musicGeneration;
    try {
      const desired = new Map(state.layers.map(layer => [layer.layerId, JSON.stringify(layer)]));
      for (const [id, previous] of this.#layers) {
        if (desired.get(id) === previous.identity && (this.#voices.has(previous.commandId) || this.#pending.has(previous.commandId))) continue;
        const voice = this.#voices.get(previous.commandId);
        if (voice) this.#fadeStop(voice, state.transitionSeconds ?? 0);
        this.#layers.delete(id);
      }
      const results: WebAudioCommandResult[] = [];
      for (const [index, layer] of state.layers.entries()) {
        if (this.#layers.has(layer.layerId)) continue;
        const commandId = `music-${generation}-${index}`;
        const response = await this.execute({ type: "play", commandId, issuedAtEpochMs: this.#options.now(),
          category: layer.bus ?? "music", bus: layer.bus ?? "music", priority: "normal", asset: layer.asset,
          loop: layer.loop ?? true, gain: layer.gain ?? 1, offsetSeconds: layer.offsetSeconds ?? 0,
          fadeSeconds: state.transitionSeconds ?? 0 });
        results.push(response);
        if (response.status === "played" && this.#voices.has(commandId)) this.#layers.set(layer.layerId, { commandId, identity: desired.get(layer.layerId)! });
      }
      return Object.freeze(results);
    } finally { this.#musicBusy = false; }
  }

  async #applyMixer(command: GameAudioMixerCommand): Promise<WebAudioCommandResult> {
    if (this.#flags.foundation !== true) return result(command.commandId, "disabled", "game-audio-foundation-disabled");
    if (command.deadlineEpochMs !== undefined && command.deadlineEpochMs <= this.#options.now()) return result(command.commandId, "expired", "audio-command-deadline-expired");
    if (this.#mixerBusy) return result(command.commandId, "failed", "audio-mixer-update-busy");
    this.#mixerBusy = true;
    try {
      const previous = this.snapshot();
      const next = reduceGameAudioMixerSnapshot(previous, command);
      if (next === previous) return result(command.commandId, "updated", "audio-snapshot-unchanged");
      if (next.paused !== previous.paused) await (next.paused ? this.pause() : this.resume());
      for (const [bus, volume] of Object.entries(next.volumes)) this.setVolume(bus as GameAudioBus, volume);
      this.setMuted(next.muted);
      this.#snapshotId = next.snapshotId;
      return result(command.commandId, "updated", "audio-mixer-updated");
    } catch { return result(command.commandId, "failed", "audio-mixer-update-unavailable"); }
    finally { this.#mixerBusy = false; }
  }

  #enabled(command: PlayGameAudioCommand): boolean {
    const key = command.category === "music" || command.category === "ambient" ? "music"
      : command.category === "tts" || command.category === "dialogue" ? "ttsPlayback"
      : command.category === "system" || command.category === "ui" ? "systemSounds" : "foundation";
    return this.#flags.foundation === true && this.#flags[key] === true;
  }

  #gateOutput(): void {
    if (this.#masterGain) this.#masterGain.gain.value = this.#muted || this.#paused || this.#flags.foundation !== true || this.#disposed ? 0 : 1;
  }

  setMuted(muted: boolean): void {
    this.#muted = muted;
    this.#policy.setMuted(muted);
    this.#gateOutput();
  }

  setVolume(bus: GameAudioBus, volume: number): void {
    this.#policy.setVolume(bus, volume);
    this.#volumes[bus] = volume;
    this.#refreshMix();
  }

  setFlags(flags: GameAudioFlags): void {
    this.#flags = { ...flags };
    this.#policy.setFlags(flags);
    this.#gateOutput();
    const disabled = (command: PlayGameAudioCommand) => !this.#enabled(command);
    for (const [id, pending] of this.#pending) if (disabled(pending.command)) { pending.controller.abort(); this.#policy.release(id); }
    for (const [id, command] of this.#queue) if (disabled(command)) this.#queue.delete(id);
    this.#stopMatching(voice => disabled(voice.command));
    this.#refreshMix();
  }

  snapshot(): GameAudioMixerSnapshot & { queuedVoices: number; ducked: boolean } {
    return { ...this.#policy.snapshot(), paused: this.#paused, ...(this.#snapshotId ? { snapshotId: this.#snapshotId } : {}), queuedVoices: this.#queue.size, ducked: this.#isDucked() };
  }

  async pause(): Promise<void> {
    this.#transportGeneration += 1;
    this.#paused = true;
    this.#gateOutput();
    for (const voice of this.#voices.values()) voice.media?.pause();
    if (this.#context?.suspend) await this.#native.run("suspend", () => this.#context!.suspend!(), this.#lifetime.signal);
  }
  async resume(): Promise<void> {
    if (!this.#context || this.#disposed) return;
    const generation = ++this.#transportGeneration;
    await this.#native.run("resume", () => this.#context!.resume(), this.#lifetime.signal);
    if (generation !== this.#transportGeneration || this.#disposed) return;
    await Promise.all([...this.#voices.values()].map(async voice => {
      if (!voice.media || this.#pending.has(voice.commandId)) return;
      const controller = new AbortController();
      this.#pending.set(voice.commandId, { command: voice.command, controller });
      try { await this.#startMedia(voice.media, controller); }
      catch { this.#stopMatching(candidate => candidate.commandId === voice.commandId); }
      finally { this.#pending.delete(voice.commandId); }
    }));
    if (this.#disposed || generation !== this.#transportGeneration) return;
    this.#paused = false;
    this.#gateOutput();
  }

  updateSpatial(commandId: string, parameters: GameAudioSpatialParameters): void {
    if (!validSpatial(parameters)) throw new RangeError("Invalid spatial parameters");
    const voice = this.#voices.get(commandId);
    if (!voice || !this.#context) return;
    voice.spatial = parameters;
    const enabled = this.#flags.sfxOcclusion === true;
    this.#refreshVoice(voice);
    if (voice.filter) this.#setParameter(voice.filter.frequency, enabled ? parameters.lowPassHz : 20000);
    if (voice.panner) this.#setParameter(voice.panner.pan, parameters.pan * (enabled ? 1 - (parameters.spread ?? 0) : 1));
  }

  stopAll(): number {
    this.#layers.clear();
    this.#queue.clear();
    for (const [id, pending] of this.#pending) { pending.controller.abort(); this.#policy.release(id); }
    this.#pending.clear();
    return this.#stopMatching(() => true);
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#lifetime.abort();
    this.stopAll();
    this.#buffers.clear();
    this.#masterGain?.disconnect();
    this.#limiter?.disconnect();
    this.#convolver?.disconnect();
    const context = this.#context;
    this.#context = undefined;
    this.#masterGain = undefined;
    if (context && context.state !== "closed") {
      try {
        await this.#native.run("close", () => context.close());
      } catch {
        // Browser teardown failure is intentionally non-fatal.
      }
    }
  }

  async #play(command: PlayGameAudioCommand): Promise<WebAudioCommandResult> {
    if (
      !identifierPattern.test(command.asset.assetId)
      || command.asset.uri === undefined
      || !validAssetUri(command.asset.uri)
    ) {
      this.#policy.release(command.commandId);
      return this.#captioned(command, "failed", "invalid-or-unsupported-audio-asset");
    }
    const controller = new AbortController();
    this.#pending.set(command.commandId, { command, controller });
    try {
      const streaming = command.asset.kind === "stream";
      const buffer = streaming ? undefined : await this.#loadBuffer(command, controller);
      if (this.#disposed || !this.#context || !this.#masterGain) {
        this.#policy.release(command.commandId);
        return result(command.commandId, "disposed", "audio-runtime-disposed");
      }
      if (controller.signal.aborted) { this.#policy.release(command.commandId); return result(command.commandId, "stopped", "audio-load-cancelled"); }
      if (this.#muted) { this.#policy.release(command.commandId); return this.#captioned(command, "muted", "audio-muted"); }
      if (command.deadlineEpochMs !== undefined && command.deadlineEpochMs <= this.#options.now()) { this.#policy.release(command.commandId); return this.#captioned(command, "expired", "audio-command-deadline-expired"); }
      if (this.#voices.size >= this.#options.maximumVoices) {
        this.#policy.release(command.commandId);
        return this.#captioned(command, "dropped-limit", "audio-voice-limit");
      }
      const media = streaming ? this.#options.mediaFactory() : undefined;
      let source: WebAudioBufferSourceLike;
      if (media) {
        if (!this.#context.createMediaElementSource) throw new Error("GAME_AUDIO_STREAM_UNAVAILABLE");
        media.crossOrigin = "anonymous"; media.preload = "none"; media.src = command.asset.uri!;
        const mediaNode = this.#context.createMediaElementSource(media);
        source = { buffer: undefined, onended: null, connect: destination => mediaNode.connect(destination), disconnect: () => mediaNode.disconnect(), start: () => {}, stop: () => { media.pause(); media.src = ""; media.load(); } };
        media.onended = () => source.onended?.();
        media.loop = command.loop ?? false;
        media.currentTime = command.offsetSeconds ?? 0;
      } else source = this.#context.createBufferSource();
      const bus = command.bus ?? getDefaultGameAudioBus(command.category);
      source.buffer = buffer;
      source.loop = command.loop ?? false;
      const gain = this.#context.createGain();
      const filter = command.spatial ? this.#context.createBiquadFilter?.() : undefined;
      const panner = command.spatial ? this.#context.createStereoPanner?.() : undefined;
      const wetGain = command.spatial && this.#convolver ? this.#context.createGain() : undefined;
      let tail: WebAudioConnectableLike = source;
      if (filter) { filter.type = "lowpass"; tail.connect(filter); tail = filter; }
      if (panner) { tail.connect(panner); tail = panner; }
      tail.connect(gain); gain.connect(this.#masterGain);
      if (wetGain) { tail.connect(wetGain); wetGain.connect(this.#convolver!); }
      if (command.fadeSeconds) gain.gain.value = 0;
      source.onended = () => this.#releaseVoice(command.commandId);
      this.#voices.set(command.commandId, { commandId: command.commandId, bus, source, gain, command, mixGain: 1, fadeInSeconds: command.fadeSeconds ?? 0, ...(wetGain ? { wetGain } : {}), ...(media ? { media } : {}), ...(command.spatial ? { spatial: command.spatial } : {}), ...(filter ? { filter } : {}), ...(panner ? { panner } : {}) });
      this.#refreshMix();
      if (command.spatial) this.updateSpatial(command.commandId, command.spatial);
      source.start(this.#context.currentTime, command.offsetSeconds ?? 0);
      if (media) {
        await this.#startMedia(media, controller);
        if (this.#paused) media.pause();
      }
      return this.#captioned(command, "played", "audio-played");
    } catch {
      this.#stopMatching(voice => voice.commandId === command.commandId);
      this.#policy.release(command.commandId);
      this.#drainQueue();
      if (controller.signal.aborted) return result(command.commandId, "stopped", "audio-load-cancelled");
      return this.#captioned(command, "failed", "audio-asset-unavailable");
    } finally {
      this.#pending.delete(command.commandId);
    }
  }

  async #startMedia(media: WebAudioMediaLike, controller: AbortController): Promise<void> {
    let abortListener: (() => void) | undefined;
    const timeout = setTimeout(() => controller.abort(), this.#options.fetchTimeoutMs);
    try {
      const aborted = new Promise<never>((_resolve, reject) => {
        abortListener = () => reject(new Error("GAME_AUDIO_WEB_STREAM_CANCELLED"));
        controller.signal.addEventListener("abort", abortListener, { once: true });
        if (controller.signal.aborted) abortListener();
      });
      await Promise.race([media.play(), aborted]);
      if (controller.signal.aborted) throw new Error("GAME_AUDIO_WEB_STREAM_CANCELLED");
    } finally {
      clearTimeout(timeout);
      if (abortListener) controller.signal.removeEventListener("abort", abortListener);
    }
  }

  async #loadBuffer(command: PlayGameAudioCommand, controller: AbortController): Promise<unknown> {
    const uri = command.asset.uri as string;
    const key = `${command.asset.assetId}:${command.asset.contentHash ?? "no-hash"}:${uri}`;
    const cached = this.#buffers.get(key);
    if (cached !== undefined) return cached;
    const timeout = setTimeout(() => controller.abort(), this.#options.fetchTimeoutMs);
    let abortListener: (() => void) | undefined;
    try {
      const aborted = new Promise<never>((_resolve, reject) => {
        abortListener = () => reject(new Error("GAME_AUDIO_WEB_LOAD_CANCELLED"));
        controller.signal.addEventListener("abort", abortListener, { once: true });
        if (controller.signal.aborted) abortListener();
      });
      const bytes = await Promise.race([this.#options.fetchAsset(uri, controller.signal), aborted]);
      if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > this.#options.maximumAssetBytes) {
        throw new Error("GAME_AUDIO_WEB_ASSET_TOO_LARGE");
      }
      const context = this.#context;
      if (!context) throw new Error("GAME_AUDIO_WEB_CONTEXT_UNAVAILABLE");
      const decoded = await Promise.race([context.decodeAudioData(bytes.slice(0)), aborted]);
      if (controller.signal.aborted || this.#disposed) throw new Error("GAME_AUDIO_WEB_LOAD_CANCELLED");
      if (this.#buffers.size >= this.#options.maximumCachedAssets) {
        const oldest = this.#buffers.keys().next().value as string | undefined;
        if (oldest !== undefined) this.#buffers.delete(oldest);
      }
      this.#buffers.set(key, decoded);
      return decoded;
    } finally {
      clearTimeout(timeout);
      if (abortListener) controller.signal.removeEventListener("abort", abortListener);
    }
  }

  #stop(command: StopGameAudioCommand): WebAudioCommandResult {
    if (command.fadeSeconds !== undefined && (!Number.isFinite(command.fadeSeconds) || command.fadeSeconds < 0 || command.fadeSeconds > 30)) return result(command.commandId, "failed", "invalid-audio-fade");
    const matches = (candidate: PlayGameAudioCommand) => command.targetCommandId !== undefined ? candidate.commandId === command.targetCommandId : command.bus !== undefined ? (candidate.bus ?? getDefaultGameAudioBus(candidate.category)) === command.bus : true;
    for (const [id, pending] of this.#pending) if (matches(pending.command)) { pending.controller.abort(); this.#policy.release(id); }
    for (const [id, queued] of this.#queue) if (matches(queued)) this.#queue.delete(id);
    const predicate = (voice: Voice) =>
      command.targetCommandId !== undefined
        ? voice.commandId === command.targetCommandId
        : command.bus !== undefined
          ? voice.bus === command.bus
          : true;
    const affected = command.fadeSeconds ? [...this.#voices.values()].filter(predicate).map(voice => this.#fadeStop(voice, command.fadeSeconds!)).length : this.#stopMatching(predicate);
    this.#drainQueue();
    return result(command.commandId, "stopped", "audio-stopped", affected);
  }

  #stopMatching(predicate: (voice: Voice) => boolean): number {
    let affected = 0;
    for (const voice of [...this.#voices.values()]) {
      if (!predicate(voice)) continue;
      affected += 1;
      this.#voices.delete(voice.commandId);
      this.#policy.release(voice.commandId);
      voice.source.onended = null;
      clearTimeout(voice.fadeTimer);
      if (voice.media) voice.media.onended = null;
      try {
        voice.source.stop(0);
      } catch {
        // A naturally-ended source is already stopped.
      }
      voice.source.disconnect();
      voice.gain.disconnect(); voice.wetGain?.disconnect(); voice.filter?.disconnect(); voice.panner?.disconnect();
    }
    this.#refreshMix();
    return affected;
  }

  #releaseVoice(commandId: string): void {
    const voice = this.#voices.get(commandId);
    if (!voice) return;
    this.#voices.delete(commandId);
    this.#policy.release(commandId);
    voice.source.onended = null;
    clearTimeout(voice.fadeTimer);
    if (voice.media) { voice.media.onended = null; voice.media.pause(); voice.media.src = ""; voice.media.load(); }
    voice.source.disconnect();
    voice.gain.disconnect(); voice.wetGain?.disconnect(); voice.filter?.disconnect(); voice.panner?.disconnect();
    this.#refreshMix();
    this.#drainQueue();
  }

  #drainQueue(): void {
    const next = this.#queue.entries().next().value;
    if (!next || this.#disposed || this.#muted) return;
    this.#queue.delete(next[0]);
    void this.execute(next[1]);
  }

  #isDucked(): boolean { return getGameAudioDuckingGain({ bus: "music", priority: "normal" }, [...this.#voices.values()].map(voice => voice.command)) < 1; }

  #voiceVolume(voice: Voice): number {
    const duck = getGameAudioDuckingGain({ bus: voice.bus, priority: voice.command.priority }, [...this.#voices.values()].map(candidate => candidate.command));
    return voice.mixGain * (voice.command.gain ?? 1) * (this.#volumes.master ?? 1) * (voice.bus === "master" ? 1 : this.#volumes[voice.bus] ?? 1) * duck;
  }

  #setParameter(parameter: WebAudioParamLike, value: number, timeConstant = 0.08): void {
    if (parameter.setTargetAtTime && this.#context) parameter.setTargetAtTime(value, this.#context.currentTime, timeConstant);
    else parameter.value = value;
  }

  #refreshMix(): void {
    for (const voice of this.#voices.values()) this.#refreshVoice(voice);
  }

  #refreshVoice(voice: Voice): void {
    const spatial = voice.spatial, enabled = this.#flags.sfxOcclusion === true;
    const attenuation = spatial ? enabled ? spatial.hardClipped ? 0 : spatial.gain : spatial.distanceGain ?? 1 : 1;
    this.#setParameter(voice.gain.gain, this.#voiceVolume(voice) * attenuation, voice.fadeInSeconds ? voice.fadeInSeconds / 3 : 0.08);
    if (voice.wetGain) this.#setParameter(voice.wetGain.gain, this.#voiceVolume(voice) * attenuation * (enabled ? spatial?.reverbSend ?? 0 : 0));
    if (voice.filter) this.#setParameter(voice.filter.frequency, enabled ? spatial?.lowPassHz ?? 20000 : 20000);
    if (voice.panner && spatial) this.#setParameter(voice.panner.pan, spatial.pan * (enabled ? 1 - (spatial.spread ?? 0) : 1));
  }

  #fadeStop(voice: Voice, seconds: number): void {
    if (!seconds) { this.#stopMatching(candidate => candidate === voice); return; }
    voice.mixGain = 0;
    this.#setParameter(voice.gain.gain, 0, seconds / 3);
    if (voice.wetGain) this.#setParameter(voice.wetGain.gain, 0, seconds / 3);
    clearTimeout(voice.fadeTimer);
    voice.fadeTimer = setTimeout(() => this.#stopMatching(candidate => candidate === voice), seconds * 1000);
  }

  #captioned(
    command: PlayGameAudioCommand,
    status: WebAudioCommandStatus,
    reasonCode: string,
  ): WebAudioCommandResult {
    try { this.#options.onCaption?.({
      commandId: command.commandId,
      status,
      caption: command.fallback?.caption ?? `Audio ${command.asset.assetId}`,
    }); } catch { /* Host observers cannot break playback lifecycle. */ }
    try { this.#options.onTelemetry?.(createAudioTelemetry(command,
      status === "played" ? "ready" : status === "failed" || status === "disposed" || status === "waiting-for-user-activation" || status === "stopped" || status === "updated" ? "invalid" : status === "dropped-limit" ? "limited" : status,
      { includeSpeechMetadata: this.#options.includeSpeechTelemetryMetadata, ...(status === "played" ? { reasonCode: "played" as const } : status === "failed" ? { reasonCode: "asset-unavailable" as const } : {}) })); } catch { /* Content-free observers are optional. */ }
    return result(command.commandId, status, reasonCode, status === "played" ? 1 : 0);
  }
}

/** Create one bounded runtime. The host remains responsible for the remote flag decision. */
export function createWebAudioRuntime(
  options: CreateWebAudioRuntimeOptions,
): WebAudioRuntime {
  return new BrowserWebAudioRuntime(options);
}
