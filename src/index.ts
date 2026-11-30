export * from "./generated-game-cue-player.js";
export * from "./audio-types.js";
export * from "./runtime.js";

export interface GameAudioPackageDescriptor {
  readonly packageName: string;
  readonly featureFlagId: string;
  readonly envPrefix: string;
  readonly summary: string;
}
export const GAME_AUDIO_WEB_PACKAGE = "@plasius/game-audio-web";
export const GAME_AUDIO_WEB_ENV_PREFIX = "GAME_AUDIO_WEB";
export const GAME_AUDIO_WEB_FEATURE_FLAG_ID = "game.audio.foundation.enabled";
export const packageDescriptor: GameAudioPackageDescriptor = Object.freeze({
  packageName: GAME_AUDIO_WEB_PACKAGE,
  featureFlagId: GAME_AUDIO_WEB_FEATURE_FLAG_ID,
  envPrefix: GAME_AUDIO_WEB_ENV_PREFIX,
  summary: "Bounded, user-activated browser audio with spatial playback, streaming, mixing and collision-driven occlusion.",
});
