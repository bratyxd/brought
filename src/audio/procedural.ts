import type { AudioBusChannel, AudioService } from '../shared/types';

/**
 * Oscillator waveforms supported by {@link createProceduralSfx}.
 */
export type ProceduralWaveType = 'sine' | 'square' | 'sawtooth' | 'triangle';

/**
 * Parameters for a single procedural Web Audio tone.
 */
export interface ProceduralToneOptions {
  /** Starting oscillator frequency in Hz (must be finite and > 0). */
  readonly freq: number;
  /** Optional ending frequency in Hz to ramp toward across `duration`. */
  readonly endFreq?: number;
  /** Tone duration in seconds (must be finite and > 0). */
  readonly duration: number;
  /** Oscillator waveform. Defaults to `'sine'`. */
  readonly type?: ProceduralWaveType;
  /** Peak output gain in `[0, 1]`. Defaults to `0.2`. */
  readonly gain?: number;
  /** Logical mixer bus channel (used when linked with an `AudioService`). Defaults to `'sfx'`. */
  readonly channel?: AudioBusChannel;
  /** Envelope attack ramp in seconds to avoid audible clicks. Defaults to `0.004`. */
  readonly attack?: number;
  /** Optional stereo pan in `[-1, 1]`. Defaults to `0`. */
  readonly pan?: number;
}

/**
 * Options for {@link createProceduralSfx}.
 */
export interface ProceduralSfxOptions {
  /**
   * Optional `AudioContext` (or lazy getter) to share instead of creating a new one
   * (for example `() => sound.context?.audioContext`). Caller-supplied contexts are
   * never closed by `dispose()`.
   */
  readonly audioContext?:
    | AudioContext
    | (() => AudioContext | null | undefined);
  /**
   * Optional `AudioService` whose `master` and bus channel volume/mute states scale
   * procedural playback automatically.
   */
  readonly audioService?: Pick<AudioService, 'getVolume' | 'isMuted'>;
}

/**
 * Zero-asset procedural Web Audio SFX synthesizer.
 */
export interface ProceduralSfx {
  /** `true` when an `AudioContext` is available in the current environment. */
  readonly isSupported: boolean;
  /** Attempt to resume a suspended `AudioContext` (typically inside a user gesture). */
  unlock(): Promise<boolean>;
  /**
   * Synthesize and play a short tone.
   *
   * Returns `true` if the tone was scheduled, or `false` if Web Audio is unavailable,
   * locked/suspended, muted, invalid, or disposed (never throws).
   */
  playTone(options: ProceduralToneOptions): boolean;
  /** Close any `AudioContext` owned by this helper (never closes caller-supplied contexts). */
  dispose(): void;
}

type GlobalWithAudioContext = typeof globalThis & {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
};

const MIN_GAIN = 0.0001;
const MIN_DURATION = 0.005;
const MIN_FREQ = 1;

function clamp(value: number, min: number, max: number): number {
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

function getAudioContextConstructor(): (typeof AudioContext) | null {
  const scope = globalThis as GlobalWithAudioContext;
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/**
 * Create a lightweight zero-asset Web Audio procedural SFX synthesizer.
 *
 * Designed so games and demos can emit crisp UI clicks, pickups, lasers, and hit
 * tones out of the box without binary audio assets, safely no-oping in headless
 * runtimes or while the browser `AudioContext` is locked/suspended.
 */
export function createProceduralSfx(
  options: ProceduralSfxOptions = {},
): ProceduralSfx {
  let ownedContext: AudioContext | null = null;
  let disposed = false;

  const resolveContext = (): AudioContext | null => {
    if (disposed) {
      return null;
    }

    if (options.audioContext !== undefined) {
      const provided =
        typeof options.audioContext === 'function'
          ? options.audioContext()
          : options.audioContext;
      if (provided) {
        return provided;
      }
    }

    if (ownedContext !== null) {
      return ownedContext;
    }

    const Ctor = getAudioContextConstructor();
    if (Ctor === null) {
      return null;
    }

    try {
      ownedContext = new Ctor();
      return ownedContext;
    } catch {
      return null;
    }
  };

  const hasSupport = (): boolean => {
    if (disposed) {
      return false;
    }
    if (options.audioContext !== undefined) {
      const provided =
        typeof options.audioContext === 'function'
          ? options.audioContext()
          : options.audioContext;
      if (provided) {
        return true;
      }
    }
    return ownedContext !== null || getAudioContextConstructor() !== null;
  };

  const unlock = async (): Promise<boolean> => {
    const ctx = resolveContext();
    if (ctx === null || ctx.state === 'closed') {
      return false;
    }
    if (ctx.state === 'running') {
      return true;
    }
    try {
      await ctx.resume();
      return (ctx.state as AudioContextState) === 'running';
    } catch {
      return false;
    }
  };

  const playTone = (tone: ProceduralToneOptions): boolean => {
    if (disposed) {
      return false;
    }

    if (
      !Number.isFinite(tone.freq) ||
      tone.freq <= 0 ||
      !Number.isFinite(tone.duration) ||
      tone.duration <= 0
    ) {
      return false;
    }

    const ctx = resolveContext();
    if (ctx === null || ctx.state === 'closed') {
      return false;
    }

    // Safely no-op while locked/suspended so queued tones never blast together on unlock.
    if (ctx.state !== 'running') {
      try {
        void ctx.resume().catch(() => {});
      } catch {
        // Ignore browser autoplay rejection.
      }
      return false;
    }

    const channel: AudioBusChannel = tone.channel ?? 'sfx';
    const service = options.audioService;
    let effectiveGain = clamp(tone.gain ?? 0.2, 0, 1);

    if (service !== undefined) {
      if (service.isMuted('master') || service.isMuted(channel)) {
        return false;
      }
      effectiveGain *=
        clamp(service.getVolume('master'), 0, 1) *
        clamp(service.getVolume(channel), 0, 1);
    }

    if (effectiveGain <= MIN_GAIN) {
      return false;
    }

    try {
      const now = ctx.currentTime;
      const duration = Math.max(MIN_DURATION, tone.duration);
      const startFreq = Math.max(MIN_FREQ, tone.freq);
      const attack = Math.min(
        Math.max(0.001, tone.attack ?? 0.004),
        duration * 0.4,
      );

      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();
      let panner: StereoPannerNode | null = null;

      oscillator.type = tone.type ?? 'sine';
      oscillator.frequency.setValueAtTime(startFreq, now);

      if (tone.endFreq !== undefined && Number.isFinite(tone.endFreq)) {
        if (tone.endFreq > 0) {
          oscillator.frequency.exponentialRampToValueAtTime(
            Math.max(MIN_FREQ, tone.endFreq),
            now + duration,
          );
        } else {
          oscillator.frequency.linearRampToValueAtTime(0, now + duration);
        }
      }

      gainNode.gain.setValueAtTime(MIN_GAIN, now);
      gainNode.gain.linearRampToValueAtTime(effectiveGain, now + attack);
      gainNode.gain.exponentialRampToValueAtTime(MIN_GAIN, now + duration);

      oscillator.connect(gainNode);

      const pan = tone.pan ?? 0;
      if (
        pan !== 0 &&
        Number.isFinite(pan) &&
        typeof ctx.createStereoPanner === 'function'
      ) {
        panner = ctx.createStereoPanner();
        panner.pan.setValueAtTime(clamp(pan, -1, 1), now);
        gainNode.connect(panner);
        panner.connect(ctx.destination);
      } else {
        gainNode.connect(ctx.destination);
      }

      oscillator.onended = () => {
        try {
          oscillator.disconnect();
        } catch {
          // Ignore already disconnected node.
        }
        try {
          gainNode.disconnect();
        } catch {
          // Ignore already disconnected node.
        }
        if (panner !== null) {
          try {
            panner.disconnect();
          } catch {
            // Ignore already disconnected node.
          }
        }
      };

      oscillator.start(now);
      oscillator.stop(now + duration + 0.01);
      return true;
    } catch {
      return false;
    }
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;

    if (ownedContext !== null) {
      const ctxToClose = ownedContext;
      ownedContext = null;
      if (ctxToClose.state !== 'closed') {
        try {
          void ctxToClose.close().catch(() => {});
        } catch {
          // Ignore close errors.
        }
      }
    }
  };

  return {
    get isSupported() {
      return hasSupport();
    },
    unlock,
    playTone,
    dispose,
  };
}
