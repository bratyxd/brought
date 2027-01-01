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
import type { AudioChannelFilterOptions } from '../shared/types';
import {
  createProceduralSfx as createStandaloneProceduralSfx,
  fillNoiseSamples,
  type ProceduralSfx,
  type ProceduralSfxOptions,
} from './procedural';
import {
  createAudioServiceFromLibrary,
  type AudioFilterLike,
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
  bindAudioMixPersistence,
  createAudioServiceFromLibrary,
  type AudioFilterLike,
  type AudioMixPersistenceBinding,
  type AudioMixStorageLike,
  type AudioPolyphonyMode,
  type AudioServiceAdapterDependencies,
  type BroughtAudioLoadOptions,
  type BroughtAudioService,
  type CreateBroughtAudioOptions,
  type PixiSoundLibraryLike,
} from './service';

export {
  createMusicController,
  type CreateMusicControllerOptions,
  type MusicController,
  type MusicPhase,
  type MusicPlayOptions,
  type MusicTrackSpec,
} from './music';

export {
  computeDistanceAttenuation,
  createPanner3DFilter,
  createSpatialAudio2D,
  createSpatialAudio3D,
  type DistanceAttenuationParams,
  type Panner3DFilter,
  type Panner3DFilterOptions,
  type SpatialAudio2D,
  type SpatialAudio2DOptions,
  type SpatialAudio3D,
  type SpatialAudio3DOptions,
  type SpatialDistanceModel,
  type SpatialPanningModel,
  type SpatialPlay2DOptions,
  type SpatialPlay3DOptions,
  type SpatialSource2DHandle,
  type SpatialSource3DHandle,
} from './spatial';

export { fillNoiseSamples };

export type {
  ProceduralSfx,
  ProceduralSfxOptions,
} from './procedural';

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

function buildPixiChannelFilter(
  spec: AudioChannelFilterOptions,
  audioContext: AudioContext | null,
): AudioFilterLike | null {
  switch (spec.type) {
    case 'lowpass':
    case 'highpass':
    case 'bandpass': {
      if (
        audioContext === null ||
        typeof audioContext.createBiquadFilter !== 'function'
      ) {
        return null;
      }
      const biquad = audioContext.createBiquadFilter();
      biquad.type = spec.type;
      biquad.frequency.value = Math.max(
        1,
        Number.isFinite(spec.frequency) ? spec.frequency : 1000,
      );
      if (spec.q !== undefined && Number.isFinite(spec.q) && spec.q > 0) {
        biquad.Q.value = spec.q;
      }
      return new filters.Filter(biquad);
    }
    case 'reverb':
      return new filters.ReverbFilter(spec.seconds, spec.decay, spec.reverse);
    case 'distortion':
      return new filters.DistortionFilter(spec.amount);
    case 'stereo':
      return new filters.StereoFilter(clampRange(spec.pan, -1, 1));
    case 'telephone':
      return new filters.TelephoneFilter();
    case 'equalizer': {
      const b = (index: number): number => {
        const val = spec.bands[index];
        return val !== undefined && Number.isFinite(val)
          ? clampRange(val, -40, 40)
          : 0;
      };
      return new filters.EqualizerFilter(
        b(0),
        b(1),
        b(2),
        b(3),
        b(4),
        b(5),
        b(6),
        b(7),
        b(8),
        b(9),
      );
    }
  }
}

/**
 * Create a client/view-only Brought {@link AudioService} backed by `@pixi/sound@6.2.0`.
 *
 * Supports `master`, `music`, `sfx`, `ui`, `ambient`, and `voice` channels via
 * `sound.channel(name)`, per-channel pause/resume and DSP filters, sound sprites,
 * pre-unlock one-shot drop, voice polyphony & cooldowns, mixer state persistence,
 * optional `disableAutoPause`, recycled-instance safety, and clean `dispose()`.
 */
export function createBroughtAudioService(
  options: CreateBroughtAudioOptions = {},
): BroughtAudioService {
  return createAudioServiceFromLibrary(sound, options, {
    createStereoFilter: (pan) => new filters.StereoFilter(pan),
    createChannelFilter: buildPixiChannelFilter,
  });
}

/**
 * Create a zero-asset Web Audio procedural SFX synthesizer.
 *
 * When `audioContext` is omitted and `@pixi/sound` Web Audio is active, reuses
 * `@pixi/sound`'s shared `AudioContext` and routes output into `@pixi/sound`'s
 * matching channel destination (`sound.channel(channel).destination`) so procedural
 * SFX inherit unlock state, bus filters, global compressor, and window-blur auto-pause.
 * Safely no-ops if `AudioContext` is unavailable or locked.
 */
export function createProceduralSfx(
  options: ProceduralSfxOptions = {},
): ProceduralSfx {
  const sharedContext =
    options.audioContext !== undefined
      ? options.audioContext
      : () =>
          sound.context != null && !sound.useLegacy && sound.supported
            ? sound.context.audioContext
            : null;

  const sharedOutput =
    options.outputNode !== undefined
      ? options.outputNode
      : options.audioContext === undefined
        ? (channel: Parameters<NonNullable<Exclude<ProceduralSfxOptions['outputNode'], AudioNode>>>[0]) =>
            sound.context != null && !sound.useLegacy && sound.supported
              ? (sound.channel(channel).destination ??
                sound.context.audioContext?.destination ??
                null)
              : null
        : undefined;

  return createStandaloneProceduralSfx({
    ...options,
    audioContext: sharedContext,
    ...(sharedOutput !== undefined ? { outputNode: sharedOutput } : {}),
  });
}
