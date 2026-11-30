import { getDefaultGameAudioBus, getGameAudioPriorityRank, isGameAudioCommand, type GameAudioBus, type GameAudioCommand, type GameAudioVector3, type PlayGameAudioCommand, type StopGameAudioCommand } from "@plasius/game-audio";
import { AudioAssetCache, abortable, validAudioUri } from "./audio-assets.js";
import { AudioMixerGraph, validVector, type AudioVoiceGraph } from "./audio-graph.js";
import type { CreateWebAudioRuntimeOptions, WebAudioActivationResult, WebAudioBufferSourceLike, WebAudioCommandResult, WebAudioCommandStatus, WebAudioConnectableLike, WebAudioContextLike, WebAudioListenerPose, WebAudioMediaElementLike, WebAudioOcclusion, WebAudioRuntime, WebAudioRuntimeSnapshot } from "./audio-types.js";

export type WebAudioRuntimePlanStatus = "ready-to-initialize" | "waiting-for-user-activation" | "disabled-by-feature-flag" | "muted-fallback";
export interface WebAudioRuntimePlanInput { readonly featureEnabled: boolean; readonly hasUserActivation: boolean; readonly muted: boolean; }
export interface WebAudioRuntimePlan { readonly status: WebAudioRuntimePlanStatus; readonly shouldCreateAudioContext: boolean; readonly reasonCode: string; }

/** Pure lifecycle planning; importing the package never opens an audio device. */
export function planWebAudioRuntime(input: WebAudioRuntimePlanInput): WebAudioRuntimePlan {
  if (!input.featureEnabled) return { status: "disabled-by-feature-flag", shouldCreateAudioContext: false, reasonCode: "game-audio-foundation-disabled" };
  if (input.muted) return { status: "muted-fallback", shouldCreateAudioContext: false, reasonCode: "audio-muted" };
  if (!input.hasUserActivation) return { status: "waiting-for-user-activation", shouldCreateAudioContext: false, reasonCode: "browser-user-activation-required" };
  return { status: "ready-to-initialize", shouldCreateAudioContext: true, reasonCode: "web-audio-ready" };
}

interface VoiceLifetime { notified: boolean; }
interface PendingVoice { readonly command: PlayGameAudioCommand; readonly bus: GameAudioBus; readonly controller: AbortController; readonly lifetime: VoiceLifetime; cleanup?: () => void; }
interface PlayingVoice { readonly command: PlayGameAudioCommand; readonly bus: GameAudioBus; readonly graph: AudioVoiceGraph; readonly node: WebAudioConnectableLike; readonly lifetime: VoiceLifetime; readonly source?: WebAudioBufferSourceLike; readonly media?: WebAudioMediaElementLike; }
function bounded(value: number | undefined, fallback: number, minimum: number, maximum: number, integer = true): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < minimum || value > maximum || (integer && !Number.isInteger(value))) throw new Error("GAME_AUDIO_WEB_INVALID_OPTIONS");
  return value;
}
function makeContext(): WebAudioContextLike {
  const scope = globalThis as unknown as { AudioContext?: new () => WebAudioContextLike; webkitAudioContext?: new () => WebAudioContextLike };
  const Context = scope.AudioContext ?? scope.webkitAudioContext;
  if (!Context) throw new Error("AUDIO_CONTEXT_UNAVAILABLE");
  return new Context();
}
function makeMedia(): WebAudioMediaElementLike {
  const scope = globalThis as unknown as { Audio?: new () => WebAudioMediaElementLike };
  if (!scope.Audio) throw new Error("AUDIO_MEDIA_UNAVAILABLE");
  return new scope.Audio();
}
function outcome(commandId: string, status: WebAudioCommandStatus, reasonCode: string, affectedVoices = 0): WebAudioCommandResult {
  return Object.freeze({ commandId, status, reasonCode, affectedVoices });
}
function cleanupMedia(media: WebAudioMediaElementLike): void {
  try { media.onended = null; media.onerror = null; } catch { /* Detached media teardown is non-fatal. */ }
  try { media.pause(); } catch { /* Still clear its URL if pausing fails. */ }
  try { media.removeAttribute("src"); } catch { /* Still attempt to release network resources. */ }
  try { media.load(); } catch { /* Detached media teardown is non-fatal. */ }
}
function disconnect(node: WebAudioConnectableLike): void { try { node.disconnect(); } catch { /* Already detached. */ } }

/** Snapshot only contract fields; unrelated payloads/getters never become voice state. */
function copyCommand(command: GameAudioCommand): GameAudioCommand {
  const common = {
    commandId: command.commandId, category: command.category, priority: command.priority,
    issuedAtEpochMs: command.issuedAtEpochMs, deadlineEpochMs: command.deadlineEpochMs, bus: command.bus,
  };
  if (command.type === "stop") return { ...common, type: "stop", targetCommandId: command.targetCommandId };
  const asset = command.asset; const playback = command.playback; const spatial = command.spatial;
  return {
    ...common, type: "play", caption: command.caption,
    asset: { assetId: asset.assetId, kind: asset.kind, uri: asset.uri, contentHash: asset.contentHash,
      mimeType: asset.mimeType, durationSeconds: asset.durationSeconds, channels: asset.channels, sampleRateHz: asset.sampleRateHz },
    playback: playback ? {
      volume: playback.volume, loop: playback.loop, loopStartSeconds: playback.loopStartSeconds,
      loopEndSeconds: playback.loopEndSeconds, offsetSeconds: playback.offsetSeconds,
      playbackRate: playback.playbackRate, fadeInSeconds: playback.fadeInSeconds,
      startDelaySeconds: playback.startDelaySeconds, durationSeconds: playback.durationSeconds, reverbSend: playback.reverbSend,
    } : undefined,
    spatial: spatial ? {
      emitterId: spatial.emitterId, position: [spatial.position[0], spatial.position[1], spatial.position[2]],
      orientation: spatial.orientation ? [spatial.orientation[0], spatial.orientation[1], spatial.orientation[2]] : undefined,
      refDistanceMeters: spatial.refDistanceMeters, maxDistanceMeters: spatial.maxDistanceMeters,
      rolloffFactor: spatial.rolloffFactor, coneInnerAngle: spatial.coneInnerAngle,
      coneOuterAngle: spatial.coneOuterAngle, coneOuterGain: spatial.coneOuterGain, occlusion: spatial.occlusion,
    } : undefined,
  };
}

function normalizedDirection(vector: GameAudioVector3): GameAudioVector3 {
  if (!validVector(vector)) throw new Error("AUDIO_INVALID_LISTENER");
  const maximum = Math.max(Math.abs(vector[0]), Math.abs(vector[1]), Math.abs(vector[2]));
  if (maximum === 0) throw new Error("AUDIO_INVALID_LISTENER");
  const scaled: GameAudioVector3 = [vector[0] / maximum, vector[1] / maximum, vector[2] / maximum];
  const magnitude = Math.hypot(...scaled);
  return [scaled[0] / magnitude, scaled[1] / magnitude, scaled[2] / magnitude];
}

class BrowserWebAudioRuntime implements WebAudioRuntime {
  readonly #options: CreateWebAudioRuntimeOptions;
  readonly #maximumVoices: number;
  readonly #timeoutMs: number;
  readonly #smoothing: number;
  readonly #metersPerUnit: number;
  readonly #cache: AudioAssetCache;
  readonly #voices = new Map<string, PlayingVoice>();
  readonly #pending = new Map<string, PendingVoice>();
  readonly #busVolumes = new Map<GameAudioBus, number>();
  #context: WebAudioContextLike | undefined;
  #graph: AudioMixerGraph | undefined;
  #listener: WebAudioListenerPose = { position: [0, 0, 0] };
  #muted: boolean;
  #enabled: boolean;
  #occlusionEnabled: boolean;
  #disposed = false;
  #activation: Promise<WebAudioActivationResult> | undefined;
  #activationController: AbortController | undefined;

  constructor(options: CreateWebAudioRuntimeOptions) {
    this.#options = { ...options };
    this.#maximumVoices = bounded(options.maximumVoices, 64, 1, 256);
    this.#timeoutMs = bounded(options.fetchTimeoutMs, 10_000, 100, 30_000);
    this.#smoothing = bounded(options.smoothingSeconds, 0.05, 0, 2, false);
    this.#metersPerUnit = bounded(options.metersPerUnit, 1, 1e-6, 1e6, false);
    this.#cache = new AudioAssetCache({
      maximumAssets: bounded(options.maximumCachedAssets, 64, 1, 256),
      maximumEncodedBytes: bounded(options.maximumAssetBytes, 16 * 1024 * 1024, 1, 64 * 1024 * 1024),
      maximumDecodedBytes: bounded(options.maximumDecodedBytes, 128 * 1024 * 1024, 1, 512 * 1024 * 1024),
      timeoutMs: this.#timeoutMs,
      ...(options.fetchAsset ? { fetchAsset: options.fetchAsset } : {}),
    });
    this.#muted = options.muted ?? false; this.#enabled = options.featureEnabled;
    this.#occlusionEnabled = options.occlusionEnabled ?? true;
  }

  async activate(hasUserActivation: boolean): Promise<WebAudioActivationResult> {
    if (this.#disposed) return { status: "disposed", reasonCode: "audio-runtime-disposed" };
    if (!this.#enabled) return { status: "disabled", reasonCode: "game-audio-foundation-disabled" };
    if (this.#muted) return { status: "muted", reasonCode: "audio-muted" };
    if (!hasUserActivation) return { status: "waiting-for-user-activation", reasonCode: "browser-user-activation-required" };
    if (this.#activation && !this.#activationController?.signal.aborted) return this.#activation;
    const controller = new AbortController();
    this.#activationController = controller;
    const activation = this.#activateContext(controller);
    this.#activation = activation;
    try { return await activation; }
    finally {
      if (this.#activation === activation) { this.#activation = undefined; this.#activationController = undefined; }
    }
  }

  async #activateContext(controller: AbortController): Promise<WebAudioActivationResult> {
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    let context = this.#context;
    let graph = this.#graph;
    let candidate = false;
    try {
      if (!context || !graph || context.state === "closed") {
        this.stopAll();
        graph?.dispose();
        this.#context = undefined; this.#graph = undefined;
        if (context) void this.#closeOwnedContext(context);
        context = undefined; graph = undefined; candidate = true;
        // Context creation remains in the activation call stack; only commit a fully ready graph.
        context = (this.#options.contextFactory ?? makeContext)();
        graph = new AudioMixerGraph(context, this.#smoothing, this.#metersPerUnit, this.#occlusionEnabled);
        for (const [bus, volume] of this.#busVolumes) graph.setBusVolume(bus, volume);
        graph.setListener(this.#listener);
      }
      if (controller.signal.aborted) throw new Error("AUDIO_CANCELLED");
      if (context.state !== "running") await abortable(context.resume(), controller.signal);
      if (controller.signal.aborted || this.#disposed || !this.#enabled || this.#muted) throw new Error("AUDIO_CANCELLED");
      if (context.state !== "running") throw new Error("AUDIO_CONTEXT_NOT_RUNNING");
      // Host preferences may have changed while a detached candidate was resuming.
      // An existing graph already receives live setters; avoid resetting its occlusion.
      if (candidate) {
        for (const [bus, volume] of this.#busVolumes) graph.setBusVolume(bus, volume);
        graph.setListener(this.#listener); graph.setOcclusionEnabled(this.#occlusionEnabled);
      }
      this.#context = context; this.#graph = graph;
      return { status: "ready", reasonCode: "web-audio-ready" };
    } catch {
      if (candidate) { graph?.dispose(); if (context) await this.#closeOwnedContext(context); }
      if (this.#disposed) return { status: "disposed", reasonCode: "audio-runtime-disposed" };
      if (!this.#enabled) return { status: "disabled", reasonCode: "game-audio-foundation-disabled" };
      if (this.#muted) return { status: "muted", reasonCode: "audio-muted" };
      return { status: "unavailable", reasonCode: "web-audio-unavailable" };
    } finally { clearTimeout(timer); }
  }

  async execute(input: unknown): Promise<WebAudioCommandResult> {
    let command: GameAudioCommand;
    try {
      if (!isGameAudioCommand(input)) return outcome("invalid", "failed", "invalid-audio-command");
      command = copyCommand(input);
      if (!isGameAudioCommand(command)) return outcome("invalid", "failed", "invalid-audio-command");
    } catch { return outcome("invalid", "failed", "invalid-audio-command"); }
    if (this.#disposed) return outcome(command.commandId, "disposed", "audio-runtime-disposed");
    if (command.type === "stop") return this.#stop(command);
    const unavailable = this.#unavailable(command);
    if (unavailable) return unavailable;
    if (!command.asset.uri || !validAudioUri(command.asset.uri)) return this.#caption(command, "failed", "invalid-or-unsupported-audio-asset");
    if (this.#voices.has(command.commandId) || this.#pending.has(command.commandId)) return this.#caption(command, "failed", "audio-command-already-active");
    if (!this.#admit(command)) return this.#caption(command, "dropped-limit", "audio-voice-limit");
    const pending: PendingVoice = { command, bus: command.bus ?? getDefaultGameAudioBus(command.category), controller: new AbortController(), lifetime: { notified: false } };
    this.#pending.set(command.commandId, pending);
    try {
      return command.asset.kind === "stream" ? await this.#stream(pending) : await this.#buffer(pending);
    } catch {
      pending.cleanup?.();
      if (pending.controller.signal.aborted) this.#notifyVoiceEnded(pending, "stopped");
      const fallback = this.#unavailable(command);
      if (fallback) return fallback;
      return pending.controller.signal.aborted
        ? this.#caption(command, "stopped", "audio-command-cancelled")
        : this.#caption(command, "failed", "audio-asset-unavailable");
    } finally {
      if (this.#pending.get(command.commandId) === pending) this.#pending.delete(command.commandId);
    }
  }

  setMuted(muted: boolean): void { this.#muted = muted; this.#graph?.setMuted(muted); if (muted) { this.#activationController?.abort(); this.#cancelPending(() => true); } }
  setFeatureEnabled(enabled: boolean): void { this.#enabled = enabled; if (!enabled) { this.#activationController?.abort(); this.stopAll(); } }
  setOcclusionEnabled(enabled: boolean): void { this.#occlusionEnabled = enabled; this.#graph?.setOcclusionEnabled(enabled); }
  setBusVolume(bus: GameAudioBus, volume: number): void {
    if (!["master", "tts", "dialogue", "sfx", "ambient", "music", "system", "diagnostic"].includes(bus) || !Number.isFinite(volume) || volume < 0 || volume > 1) throw new Error("AUDIO_INVALID_VOLUME");
    this.#busVolumes.set(bus, volume); this.#graph?.setBusVolume(bus, volume);
  }
  setListenerPose(pose: WebAudioListenerPose): void {
    if (!validVector(pose.position) || !validVector(pose.position.map((value) => value * this.#metersPerUnit))) throw new Error("AUDIO_INVALID_LISTENER");
    const forward = normalizedDirection(pose.forward ?? [0, 0, -1]); const up = normalizedDirection(pose.up ?? [0, 1, 0]);
    if (Math.hypot(forward[1] * up[2] - forward[2] * up[1], forward[2] * up[0] - forward[0] * up[2], forward[0] * up[1] - forward[1] * up[0]) < 1e-8) throw new Error("AUDIO_INVALID_LISTENER");
    const next: WebAudioListenerPose = { position: [pose.position[0], pose.position[1], pose.position[2]], forward, up };
    this.#graph?.setListener(next); this.#listener = next;
  }
  setEmitterPose(commandId: string, position: GameAudioVector3, orientation?: GameAudioVector3): boolean {
    const voice = this.#voices.get(commandId);
    return voice ? this.#graph?.setEmitter(voice.graph, position, orientation) ?? false : false;
  }
  applyOcclusion(commandId: string, estimate: WebAudioOcclusion): boolean {
    const voice = this.#voices.get(commandId);
    return voice ? this.#graph?.applyOcclusion(voice.graph, estimate) ?? false : false;
  }
  setReverbImpulseResponse(buffer: unknown | null): void {
    if (!this.#graph || this.#disposed) throw new Error("AUDIO_CONTEXT_UNAVAILABLE");
    this.#graph.setImpulseResponse(buffer);
  }
  getSnapshot(): WebAudioRuntimeSnapshot {
    return Object.freeze({ activeVoices: this.#voices.size, pendingVoices: this.#pending.size, cachedAssets: this.#cache.count, cachedBytes: this.#cache.bytes, featureEnabled: this.#enabled, occlusionEnabled: this.#occlusionEnabled, muted: this.#muted, disposed: this.#disposed });
  }
  stopAll(): number { return this.#stopMatching(() => true); }
  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true; this.#activationController?.abort(); this.stopAll(); this.#cache.dispose(); this.#graph?.dispose();
    const context = this.#context; this.#graph = undefined; this.#context = undefined;
    await this.#activation;
    if (context) await this.#closeOwnedContext(context);
  }

  async #closeOwnedContext(context: WebAudioContextLike): Promise<void> {
    if (this.#options.closeContextOnDispose === false || context.state === "closed") return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    try { await abortable(context.close(), controller.signal); }
    catch { /* Owned browser cleanup is best-effort and bounded, including late failures. */ }
    finally { clearTimeout(timer); }
  }

  #unavailable(command: PlayGameAudioCommand): WebAudioCommandResult | undefined {
    if (this.#disposed) return outcome(command.commandId, "disposed", "audio-runtime-disposed");
    if (!this.#enabled) return this.#caption(command, "disabled", "game-audio-foundation-disabled");
    if (this.#muted) return this.#caption(command, "muted", "audio-muted");
    if (command.deadlineEpochMs !== undefined && command.deadlineEpochMs < (this.#options.now ?? Date.now)() + (command.playback?.startDelaySeconds ?? 0) * 1000) return this.#caption(command, "expired", "audio-command-deadline-expired");
    if (!this.#context || !this.#graph || this.#context.state !== "running") return this.#caption(command, "waiting-for-user-activation", "browser-user-activation-required");
    return undefined;
  }
  #admit(command: PlayGameAudioCommand): boolean {
    if (this.#voices.size + this.#pending.size < this.#maximumVoices) return true;
    const incomingRank = getGameAudioPriorityRank(command.priority);
    const victims = [...this.#voices.values(), ...this.#pending.values()].filter((voice) => getGameAudioPriorityRank(voice.command.priority) < incomingRank).sort((a, b) => getGameAudioPriorityRank(a.command.priority) - getGameAudioPriorityRank(b.command.priority));
    const victim = victims[0];
    if (!victim) return false;
    this.#stopMatching((entry) => entry.command.commandId === victim.command.commandId);
    // A host lifecycle observer may submit a replacement synchronously.
    return this.#voices.size + this.#pending.size < this.#maximumVoices;
  }

  async #buffer(pending: PendingVoice): Promise<WebAudioCommandResult> {
    const { command, controller } = pending;
    const context = this.#context!;
    const buffer = await this.#cache.load(command.asset, context, controller.signal);
    const unavailable = this.#unavailable(command);
    if (unavailable) return unavailable;
    if (controller.signal.aborted || this.#pending.get(command.commandId) !== pending) return this.#caption(command, "stopped", "audio-command-cancelled");
    const metadata = buffer as { duration?: number };
    const settings = command.playback;
    if (typeof metadata.duration === "number" && ((settings?.offsetSeconds ?? 0) >= metadata.duration || (settings?.loopEndSeconds !== undefined && settings.loopEndSeconds > metadata.duration) || (settings?.loopStartSeconds ?? 0) >= metadata.duration)) throw new Error("AUDIO_INVALID_BUFFER_RANGE");
    const when = context.currentTime + (settings?.startDelaySeconds ?? 0);
    const graph = this.#graph!;
    const voiceGraph = graph.createVoice(command, when);
    let source: WebAudioBufferSourceLike | undefined;
    try {
      source = context.createBufferSource(); source.buffer = buffer;
      source.loop = settings?.loop ?? false; source.loopStart = settings?.loopStartSeconds ?? 0; source.loopEnd = settings?.loopEndSeconds ?? 0;
      if (source.playbackRate) source.playbackRate.value = settings?.playbackRate ?? 1;
      source.connect(voiceGraph.input);
      const voice: PlayingVoice = { command, bus: pending.bus, graph: voiceGraph, node: source, source, lifetime: pending.lifetime };
      source.onended = () => this.#release(command.commandId, voice, false);
      this.#pending.delete(command.commandId); this.#voices.set(command.commandId, voice);
      if (settings?.durationSeconds !== undefined) source.start(when, settings.offsetSeconds ?? 0, settings.durationSeconds);
      else source.start(when, settings?.offsetSeconds ?? 0);
      this.#refreshDucking();
      return this.#caption(command, "played", "audio-played", 1);
    } catch (error) {
      this.#voices.delete(command.commandId);
      if (source) { source.onended = null; try { source.stop(); } catch { /* start may have failed. */ } disconnect(source); }
      graph.release(voiceGraph); this.#refreshDucking(); this.#notifyVoiceEnded(pending, "stopped"); throw error;
    }
  }

  async #stream(pending: PendingVoice): Promise<WebAudioCommandResult> {
    const { command, controller } = pending;
    const context = this.#context!; const graph = this.#graph!;
    // Media elements are continuous streams, not sample-accurate music-stem schedulers.
    if (!context.createMediaElementSource || command.playback?.startDelaySeconds || command.playback?.durationSeconds || command.playback?.loopStartSeconds || command.playback?.loopEndSeconds) throw new Error("AUDIO_STREAM_SCHEDULING_UNAVAILABLE");
    const media = (this.#options.mediaElementFactory ?? makeMedia)();
    let node: WebAudioConnectableLike | undefined;
    let voiceGraph: AudioVoiceGraph | undefined;
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return; cleaned = true;
      cleanupMedia(media); if (node) disconnect(node); if (voiceGraph) graph.release(voiceGraph);
    };
    pending.cleanup = cleanup;
    controller.signal.addEventListener("abort", cleanup, { once: true });
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    try {
      media.crossOrigin = "anonymous"; media.preload = "auto";
      media.loop = command.playback?.loop ?? false; media.playbackRate = command.playback?.playbackRate ?? 1;
      media.src = command.asset.uri!; media.currentTime = command.playback?.offsetSeconds ?? 0;
      node = context.createMediaElementSource(media); voiceGraph = graph.createVoice(command, context.currentTime); node.connect(voiceGraph.input);
      let rejectMedia: ((error: Error) => void) | undefined;
      const mediaError = new Promise<never>((_, reject) => { rejectMedia = reject; });
      media.onerror = () => rejectMedia?.(new Error("AUDIO_STREAM_FAILED"));
      const playing = media.play();
      playing.then(() => { if (controller.signal.aborted) cleanupMedia(media); }, () => undefined);
      await abortable(Promise.race([playing, mediaError]), controller.signal);
      const unavailable = this.#unavailable(command);
      if (unavailable || controller.signal.aborted || this.#pending.get(command.commandId) !== pending) {
        cleanup(); return unavailable ?? this.#caption(command, "stopped", "audio-command-cancelled");
      }
      const voice: PlayingVoice = { command, bus: pending.bus, graph: voiceGraph, node, media, lifetime: pending.lifetime };
      media.onended = () => this.#release(command.commandId, voice, false);
      media.onerror = () => this.#release(command.commandId, voice, true);
      this.#pending.delete(command.commandId); this.#voices.set(command.commandId, voice);
      pending.cleanup = undefined; this.#refreshDucking();
      return this.#caption(command, "played", "audio-stream-played", 1);
    } catch (error) { cleanup(); throw error; }
    finally { clearTimeout(timer); controller.signal.removeEventListener("abort", cleanup); }
  }

  #stop(command: StopGameAudioCommand): WebAudioCommandResult {
    const affected = this.#stopMatching((voice) => command.targetCommandId !== undefined ? voice.command.commandId === command.targetCommandId : command.bus !== undefined ? (command.bus === "master" || voice.bus === command.bus) : true);
    return outcome(command.commandId, "stopped", "audio-stopped", affected);
  }
  #cancelPending(predicate: (voice: PendingVoice) => boolean): number {
    let count = 0;
    for (const [id, pending] of [...this.#pending]) if (this.#pending.get(id) === pending && predicate(pending)) {
      this.#pending.delete(id); pending.controller.abort(); pending.cleanup?.(); count += 1;
      this.#notifyVoiceEnded(pending, "stopped");
    }
    return count;
  }
  #stopMatching(predicate: (voice: PendingVoice | PlayingVoice) => boolean): number {
    let count = this.#cancelPending(predicate);
    for (const [id, voice] of [...this.#voices]) if (predicate(voice)) { count += 1; this.#release(id, voice, true); }
    return count;
  }
  #release(id: string, voice: PlayingVoice, stop: boolean): void {
    if (this.#voices.get(id) !== voice) return;
    this.#voices.delete(id);
    if (voice.source) { voice.source.onended = null; if (stop) { try { voice.source.stop(); } catch { /* Already ended. */ } } }
    if (voice.media) cleanupMedia(voice.media);
    disconnect(voice.node); this.#graph?.release(voice.graph); this.#refreshDucking();
    this.#notifyVoiceEnded(voice, stop ? "stopped" : "ended");
  }
  #notifyVoiceEnded(voice: PendingVoice | PlayingVoice, status: "ended" | "stopped"): void {
    if (voice.lifetime.notified) return;
    voice.lifetime.notified = true;
    try { this.#options.onVoiceEnded?.(Object.freeze({ commandId: voice.command.commandId, status })); }
    catch { /* Host emitter cleanup must not interrupt native voice/resource release. */ }
  }
  #refreshDucking(): void { this.#graph?.updateDucking([...this.#voices.values()].map((voice) => voice.graph)); }
  #caption(command: PlayGameAudioCommand, status: WebAudioCommandStatus, reasonCode: string, affectedVoices = 0): WebAudioCommandResult {
    try { this.#options.onCaption?.({ commandId: command.commandId, status, caption: command.caption ?? `Audio ${command.asset.assetId}` }); } catch { /* A host presentation callback cannot orphan playback. */ }
    return outcome(command.commandId, status, reasonCode, affectedVoices);
  }
}

/** Create a bounded browser runtime; the host owns flag evaluation and world queries. */
export function createWebAudioRuntime(options: CreateWebAudioRuntimeOptions): WebAudioRuntime { return new BrowserWebAudioRuntime(options); }
