// Client/view-only side-effect import registering `@pixi/sound`'s PixiJS `Assets` audio loader.
import '@pixi/sound';

import {
  Sound,
  SoundChannel,
  filters,
  htmlaudio,
  sound,
  utils,
  webaudio,
} from '@pixi/sound';
import {
  createProceduralSfx as createStandaloneProceduralSfx,
  type ProceduralSfx,
  type ProceduralSfxOptions,
} from './procedural';
import {
  createAudioServiceFromLibrary,
  type BroughtAudioService,
  type CreateBroughtAudioOptions,
} from './service';

export {
  Sound,
  SoundChannel,
  filters,
  htmlaudio,
  sound,
  utils,
  webaudio,
};

export type {
  CompleteCallback,
  Filter,
  IMediaContext,
  IMediaInstance,
  LoadedCallback,
  Options as PixiSoundOptions,
  PlayOptions as PixiSoundPlayOptions,
  SoundLibrary,
} from '@pixi/sound';

export type {
  AudioBusChannel,
  AudioChannel,
  AudioChannelFilterOptions,
  AudioMixState,
  AudioMixStatePatch,
  AudioPlayOptions,
  AudioPlaybackHandle,
  AudioService,
  AudioSpriteRegion,
  ProceduralEnvelopeOptions,
  ProceduralFilterOptions,
  ProceduralFilterType,
  ProceduralNoiseColor,
  ProceduralNoiseOptions,
  ProceduralPresetName,
  ProceduralPresetOptions,
  ProceduralSequenceStep,
  ProceduralSfxService,
  ProceduralToneOptions,
  ProceduralWaveType,
} from '../shared/types';

export {
  BROUGHT_AUDIO_BUS_CHANNELS,
  type BroughtAudioLoadOptions,
  type BroughtAudioService,
  type CreateBroughtAudioOptions,
} from './service';

export type {
  ProceduralSfx,
  ProceduralSfxOptions,
} from './procedural';

/**
 * Create a client/view-only Brought {@link AudioService} backed by `@pixi/sound@6.2.0`.
 *
 * Supports `master`, `music`, `sfx`, `ui`, `ambient`, and `voice` channels via
 * `sound.channel(name)`, optional `disableAutoPause`, safe `null` fallback on missing
 * aliases, recycled-instance safety, and clean `dispose()`.
 */
export function createBroughtAudioService(
  options: CreateBroughtAudioOptions = {},
): BroughtAudioService {
  return createAudioServiceFromLibrary(sound, options, {
    createStereoFilter: (pan) => new filters.StereoFilter(pan),
  });
}

/**
 * Create a zero-asset Web Audio procedural SFX synthesizer.
 *
 * When `audioContext` is omitted and `@pixi/sound` Web Audio is active, reuses
 * `@pixi/sound`'s shared `AudioContext` so clicks/taps that unlock game audio also
 * unlock procedural SFX automatically. Safely no-ops if `AudioContext` is unavailable
 * or locked.
 */
export function createProceduralSfx(
  options: ProceduralSfxOptions = {},
): ProceduralSfx {
  if (options.audioContext !== undefined) {
    return createStandaloneProceduralSfx(options);
  }

  return createStandaloneProceduralSfx({
    ...options,
    audioContext: () =>
      !sound.useLegacy && sound.supported ? sound.context?.audioContext : null,
  });
}
