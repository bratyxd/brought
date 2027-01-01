import type {
  AudioBusChannel,
  AudioService,
  ProceduralEnvelopeOptions,
  ProceduralFilterOptions,
  ProceduralNoiseColor,
  ProceduralNoiseOptions,
  ProceduralPresetName,
  ProceduralPresetOptions,
  ProceduralSequenceStep,
  ProceduralSfxService,
  ProceduralToneOptions,
} from '../shared/types';

export type {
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
   * procedural playback automatically. When the service exposes `getChannelDestination`,
   * procedural nodes also route into that channel's Web Audio bus when `outputNode` is omitted.
   */
  readonly audioService?: Pick<AudioService, 'getVolume' | 'isMuted'> & {
    readonly getChannelDestination?: (
      channel: AudioBusChannel,
    ) => AudioNode | null;
  };
  /**
   * Optional destination `AudioNode` (or per-channel resolver) to route synthesized
   * procedural SFX into instead of `audioContext.destination` (e.g. `@pixi/sound`'s
   * `sound.channel(channel).destination` so procedural SFX inherit channel filters,
   * global compressor, and blur auto-pause).
   */
  readonly outputNode?:
    | AudioNode
    | ((channel: AudioBusChannel) => AudioNode | null | undefined);
  /**
   * Optional random number generator (`[0, 1)`) for noise buffer generation.
   * Defaults to `Math.random`.
   */
  readonly random?: () => number;
}

/**
 * Backward-compatible alias for {@link ProceduralSfxService}.
 */
export type ProceduralSfx = ProceduralSfxService;

type GlobalWithAudioContext = typeof globalThis & {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
};

const MIN_GAIN = 0.0001;
const MIN_DURATION = 0.005;
const MIN_FREQ = 1;
const NOISE_BUFFER_SECONDS = 2;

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

function safeDisconnect(node: { disconnect?: () => void } | null): void {
  if (node === null || typeof node.disconnect !== 'function') {
    return;
  }
  try {
    node.disconnect();
  } catch {
    // Ignore already disconnected node.
  }
}

/**
 * Fill a PCM `Float32Array` with `'white'`, `'pink'`, or `'brown'` noise in `[-1, 1]`.
 *
 * Pure and 100% DOM-free so noise synthesis can be tested directly in Node.
 */
export function fillNoiseSamples(
  output: Float32Array,
  color: ProceduralNoiseColor,
  random: () => number = Math.random,
): Float32Array {
  const length = output.length;
  if (color === 'white') {
    for (let i = 0; i < length; i++) {
      output[i] = random() * 2 - 1;
    }
    return output;
  }

  if (color === 'pink') {
    // Paul Kellet's 7-stage IIR pink noise filter (-3 dB/octave).
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      const sample = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
      output[i] = clamp(sample, -1, 1);
    }
    return output;
  }

  // Brown / red noise via leaky integrator (-6 dB/octave).
  let last = 0;
  for (let i = 0; i < length; i++) {
    const white = random() * 2 - 1;
    last = (last + 0.02 * white) / 1.02;
    output[i] = clamp(last * 3.5, -1, 1);
  }
  return output;
}

interface PresetRecipe {
  readonly defaultChannel: AudioBusChannel;
  readonly steps: readonly ProceduralSequenceStep[];
}

const PRESET_RECIPES: Readonly<
  Record<ProceduralPresetName | 'error', PresetRecipe>
> = {
  click: {
    defaultChannel: 'ui',
    steps: [
      {
        kind: 'tone',
        freq: 920,
        endFreq: 520,
        duration: 0.035,
        type: 'triangle',
        gain: 0.22,
        attack: 0.002,
      },
    ],
  },
  hover: {
    defaultChannel: 'ui',
    steps: [
      {
        kind: 'tone',
        freq: 640,
        endFreq: 740,
        duration: 0.028,
        type: 'sine',
        gain: 0.12,
        attack: 0.002,
      },
    ],
  },
  confirm: {
    defaultChannel: 'ui',
    steps: [
      {
        kind: 'tone',
        freq: 523.25,
        duration: 0.075,
        type: 'triangle',
        gain: 0.22,
        delay: 0,
      },
      {
        kind: 'tone',
        freq: 783.99,
        duration: 0.12,
        type: 'triangle',
        gain: 0.24,
        delay: 0.06,
      },
    ],
  },
  cancel: {
    defaultChannel: 'ui',
    steps: [
      {
        kind: 'tone',
        freq: 300,
        endFreq: 190,
        duration: 0.09,
        type: 'sawtooth',
        gain: 0.18,
        delay: 0,
        filter: { type: 'lowpass', frequency: 900, q: 1 },
      },
      {
        kind: 'tone',
        freq: 190,
        endFreq: 135,
        duration: 0.11,
        type: 'sawtooth',
        gain: 0.16,
        delay: 0.075,
        filter: { type: 'lowpass', frequency: 650, q: 1 },
      },
    ],
  },
  error: {
    defaultChannel: 'ui',
    steps: [
      {
        kind: 'tone',
        freq: 260,
        endFreq: 170,
        duration: 0.09,
        type: 'square',
        gain: 0.18,
        delay: 0,
        filter: { type: 'lowpass', frequency: 850, q: 1 },
      },
      {
        kind: 'tone',
        freq: 175,
        endFreq: 120,
        duration: 0.12,
        type: 'square',
        gain: 0.18,
        delay: 0.085,
        filter: { type: 'lowpass', frequency: 650, q: 1 },
      },
    ],
  },
  jump: {
    defaultChannel: 'sfx',
    steps: [
      {
        kind: 'tone',
        freq: 210,
        endFreq: 620,
        duration: 0.16,
        type: 'triangle',
        gain: 0.26,
        envelope: { attack: 0.005, decay: 0.06, sustain: 0.65, release: 0.06 },
      },
    ],
  },
  land: {
    defaultChannel: 'sfx',
    steps: [
      {
        kind: 'tone',
        freq: 140,
        endFreq: 55,
        duration: 0.08,
        type: 'sine',
        gain: 0.26,
      },
      {
        kind: 'noise',
        color: 'brown',
        duration: 0.07,
        gain: 0.18,
        filter: { type: 'lowpass', frequency: 420, q: 0.8 },
      },
    ],
  },
  coin: {
    defaultChannel: 'sfx',
    steps: [
      {
        kind: 'tone',
        freq: 987.77,
        duration: 0.07,
        type: 'square',
        gain: 0.18,
        delay: 0,
        filter: { type: 'lowpass', frequency: 3200, q: 0.7 },
      },
      {
        kind: 'tone',
        freq: 1318.51,
        duration: 0.2,
        type: 'square',
        gain: 0.2,
        delay: 0.065,
        envelope: { attack: 0.003, decay: 0.08, sustain: 0.45, release: 0.1 },
        filter: { type: 'lowpass', frequency: 3600, q: 0.7 },
      },
    ],
  },
  powerup: {
    defaultChannel: 'sfx',
    steps: [
      {
        kind: 'tone',
        freq: 523.25,
        duration: 0.075,
        type: 'triangle',
        gain: 0.2,
        delay: 0,
      },
      {
        kind: 'tone',
        freq: 659.25,
        duration: 0.075,
        type: 'triangle',
        gain: 0.22,
        delay: 0.06,
      },
      {
        kind: 'tone',
        freq: 783.99,
        duration: 0.085,
        type: 'triangle',
        gain: 0.24,
        delay: 0.12,
      },
      {
        kind: 'tone',
        freq: 1046.5,
        duration: 0.2,
        type: 'sine',
        gain: 0.28,
        delay: 0.18,
        envelope: { attack: 0.005, decay: 0.07, sustain: 0.6, release: 0.12 },
      },
    ],
  },
  hit: {
    defaultChannel: 'sfx',
    steps: [
      {
        kind: 'tone',
        freq: 190,
        endFreq: 52,
        duration: 0.11,
        type: 'sawtooth',
        gain: 0.28,
        filter: { type: 'lowpass', frequency: 900, endFrequency: 180, q: 1.2 },
      },
      {
        kind: 'noise',
        color: 'white',
        duration: 0.085,
        gain: 0.24,
        filter: { type: 'bandpass', frequency: 1200, endFrequency: 350, q: 1.1 },
      },
    ],
  },
  explosion: {
    defaultChannel: 'sfx',
    steps: [
      {
        kind: 'tone',
        freq: 115,
        endFreq: 28,
        duration: 0.42,
        type: 'sine',
        gain: 0.36,
        envelope: { attack: 0.006, decay: 0.18, sustain: 0.35, release: 0.18 },
      },
      {
        kind: 'noise',
        color: 'brown',
        duration: 0.48,
        gain: 0.38,
        envelope: { attack: 0.008, decay: 0.22, sustain: 0.3, release: 0.22 },
        filter: { type: 'lowpass', frequency: 920, endFrequency: 95, q: 0.9 },
      },
      {
        kind: 'noise',
        color: 'pink',
        duration: 0.22,
        gain: 0.22,
        filter: { type: 'bandpass', frequency: 1500, endFrequency: 260, q: 0.7 },
      },
    ],
  },
  laser: {
    defaultChannel: 'sfx',
    steps: [
      {
        kind: 'tone',
        freq: 1480,
        endFreq: 180,
        duration: 0.14,
        type: 'sawtooth',
        gain: 0.22,
        filter: { type: 'bandpass', frequency: 1600, endFrequency: 340, q: 2.2 },
      },
    ],
  },
  hurt: {
    defaultChannel: 'sfx',
    steps: [
      {
        kind: 'tone',
        freq: 330,
        endFreq: 115,
        duration: 0.18,
        type: 'square',
        gain: 0.22,
        filter: { type: 'lowpass', frequency: 1100, endFrequency: 280, q: 1 },
      },
      {
        kind: 'noise',
        color: 'pink',
        duration: 0.12,
        gain: 0.18,
        filter: { type: 'bandpass', frequency: 800, q: 1.5 },
      },
    ],
  },
};

function scheduleEnvelope(
  gainParam: AudioParam,
  effectiveGain: number,
  startTime: number,
  duration: number,
  fallbackAttack: number | undefined,
  envelope: ProceduralEnvelopeOptions | undefined,
): number {
  if (envelope === undefined) {
    const attack = Math.min(
      Math.max(0.001, fallbackAttack ?? 0.004),
      duration * 0.4,
    );
    gainParam.setValueAtTime(MIN_GAIN, startTime);
    gainParam.linearRampToValueAtTime(effectiveGain, startTime + attack);
    gainParam.exponentialRampToValueAtTime(MIN_GAIN, startTime + duration);
    return startTime + duration;
  }

  const attack = Math.max(0.001, envelope.attack ?? fallbackAttack ?? 0.004);
  const decay = Math.max(0, envelope.decay ?? 0);
  const sustainRatio = clamp(envelope.sustain ?? 0.7, 0, 1);
  const sustainGain = Math.max(MIN_GAIN, effectiveGain * sustainRatio);
  const release = Math.max(0.001, envelope.release ?? 0.05);

  const attackEnd = startTime + Math.min(attack, duration);
  const decayEnd = Math.min(startTime + duration, attackEnd + decay);
  const releaseStart = Math.max(decayEnd, startTime + duration);
  const releaseEnd = releaseStart + release;

  gainParam.setValueAtTime(MIN_GAIN, startTime);
  gainParam.linearRampToValueAtTime(effectiveGain, attackEnd);
  if (decay > 0 && decayEnd > attackEnd) {
    gainParam.linearRampToValueAtTime(sustainGain, decayEnd);
  }
  const holdGain = decay > 0 ? sustainGain : effectiveGain;
  if (releaseStart > decayEnd) {
    gainParam.setValueAtTime(holdGain, releaseStart);
  }
  gainParam.exponentialRampToValueAtTime(MIN_GAIN, releaseEnd);
  return releaseEnd;
}

function createOptionalBiquadFilter(
  ctx: AudioContext,
  filter: ProceduralFilterOptions | undefined,
  startTime: number,
  endTime: number,
): BiquadFilterNode | null {
  if (
    filter === undefined ||
    !Number.isFinite(filter.frequency) ||
    filter.frequency <= 0 ||
    typeof ctx.createBiquadFilter !== 'function'
  ) {
    return null;
  }

  const node = ctx.createBiquadFilter();
  node.type = filter.type;
  const startFreq = Math.max(MIN_FREQ, filter.frequency);
  if (typeof node.frequency?.setValueAtTime === 'function') {
    node.frequency.setValueAtTime(startFreq, startTime);
  } else if (node.frequency) {
    node.frequency.value = startFreq;
  }

  if (
    filter.endFrequency !== undefined &&
    Number.isFinite(filter.endFrequency) &&
    filter.endFrequency > 0 &&
    typeof node.frequency?.exponentialRampToValueAtTime === 'function'
  ) {
    node.frequency.exponentialRampToValueAtTime(
      Math.max(MIN_FREQ, filter.endFrequency),
      Math.max(startTime + MIN_DURATION, endTime),
    );
  }

  if (filter.q !== undefined && Number.isFinite(filter.q) && filter.q > 0) {
    if (typeof node.Q?.setValueAtTime === 'function') {
      node.Q.setValueAtTime(filter.q, startTime);
    } else if (node.Q) {
      node.Q.value = filter.q;
    }
  }

  return node;
}

/**
 * Create a lightweight zero-asset Web Audio procedural SFX synthesizer.
 *
 * 100% DOM-free and zero-`@pixi/sound`-import so `brought/audio/procedural`
 * imports cleanly in Node. Supports oscillator tones, white/pink/brown filtered
 * noise bursts, ADSR envelopes, multi-layer/arpeggio sequences, built-in game-feel
 * presets, and optional destination routing into `@pixi/sound` mixer channels.
 */
export function createProceduralSfx(
  options: ProceduralSfxOptions = {},
): ProceduralSfx {
  const random = options.random ?? Math.random;
  let ownedContext: AudioContext | null = null;
  let disposed = false;
  const noiseBufferCache = new WeakMap<
    AudioContext,
    Map<ProceduralNoiseColor, AudioBuffer>
  >();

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

  const resolveDestination = (
    channel: AudioBusChannel,
    ctx: AudioContext,
  ): AudioNode => {
    if (options.outputNode !== undefined) {
      const provided =
        typeof options.outputNode === 'function'
          ? options.outputNode(channel)
          : options.outputNode;
      if (provided) {
        return provided;
      }
    }

    if (typeof options.audioService?.getChannelDestination === 'function') {
      const busDest = options.audioService.getChannelDestination(channel);
      if (busDest) {
        return busDest;
      }
    }

    return ctx.destination;
  };

  const resolveEffectiveGain = (
    channel: AudioBusChannel,
    requestedGain: number | undefined,
  ): number => {
    const service = options.audioService;
    let effectiveGain = clamp(requestedGain ?? 0.2, 0, 1);

    if (service !== undefined) {
      if (service.isMuted('master') || service.isMuted(channel)) {
        return 0;
      }
      effectiveGain *=
        clamp(service.getVolume('master'), 0, 1) *
        clamp(service.getVolume(channel), 0, 1);
    }

    return effectiveGain;
  };

  const getReadyContext = (): AudioContext | null => {
    if (disposed) {
      return null;
    }
    const ctx = resolveContext();
    if (ctx === null || ctx.state === 'closed') {
      return null;
    }
    // Safely no-op while locked/suspended so queued SFX never blast together on unlock.
    if (ctx.state !== 'running') {
      try {
        void ctx.resume().catch(() => {});
      } catch {
        // Ignore browser autoplay rejection.
      }
      return null;
    }
    return ctx;
  };

  const getOrCreateNoiseBuffer = (
    ctx: AudioContext,
    color: ProceduralNoiseColor,
  ): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') {
      return null;
    }
    let perContext = noiseBufferCache.get(ctx);
    if (perContext === undefined) {
      perContext = new Map<ProceduralNoiseColor, AudioBuffer>();
      noiseBufferCache.set(ctx, perContext);
    }
    const cached = perContext.get(color);
    if (cached !== undefined) {
      return cached;
    }
    const sampleRate =
      Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0
        ? ctx.sampleRate
        : 44100;
    const frameCount = Math.max(1, Math.floor(sampleRate * NOISE_BUFFER_SECONDS));
    const buffer = ctx.createBuffer(1, frameCount, sampleRate);
    const channelData = buffer.getChannelData(0);
    fillNoiseSamples(channelData, color, random);
    perContext.set(color, buffer);
    return buffer;
  };

  const connectOutputChain = (
    ctx: AudioContext,
    channel: AudioBusChannel,
    source: AudioNode,
    filterNode: BiquadFilterNode | null,
    gainNode: GainNode,
    panValue: number | undefined,
    startTime: number,
  ): StereoPannerNode | null => {
    if (filterNode !== null) {
      source.connect(filterNode);
      filterNode.connect(gainNode);
    } else {
      source.connect(gainNode);
    }

    const destination = resolveDestination(channel, ctx);
    let panner: StereoPannerNode | null = null;
    const pan = panValue ?? 0;

    if (
      pan !== 0 &&
      Number.isFinite(pan) &&
      typeof ctx.createStereoPanner === 'function'
    ) {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(clamp(pan, -1, 1), startTime);
      gainNode.connect(panner);
      try {
        panner.connect(destination);
      } catch {
        panner.connect(ctx.destination);
      }
    } else {
      try {
        gainNode.connect(destination);
      } catch {
        gainNode.connect(ctx.destination);
      }
    }

    return panner;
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
    if (
      disposed ||
      !Number.isFinite(tone.freq) ||
      tone.freq <= 0 ||
      !Number.isFinite(tone.duration) ||
      tone.duration <= 0
    ) {
      return false;
    }

    const ctx = getReadyContext();
    if (ctx === null) {
      return false;
    }

    const channel: AudioBusChannel = tone.channel ?? 'sfx';
    const effectiveGain = resolveEffectiveGain(channel, tone.gain);
    if (effectiveGain <= MIN_GAIN) {
      return false;
    }

    try {
      const delay =
        tone.delay !== undefined && Number.isFinite(tone.delay) && tone.delay > 0
          ? tone.delay
          : 0;
      const startTime = ctx.currentTime + delay;
      const duration = Math.max(MIN_DURATION, tone.duration);
      const startFreq = Math.max(MIN_FREQ, tone.freq);

      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();
      const endTime = scheduleEnvelope(
        gainNode.gain,
        effectiveGain,
        startTime,
        duration,
        tone.attack,
        tone.envelope,
      );

      oscillator.type = tone.type ?? 'sine';
      oscillator.frequency.setValueAtTime(startFreq, startTime);

      if (tone.endFreq !== undefined && Number.isFinite(tone.endFreq)) {
        if (tone.endFreq > 0) {
          oscillator.frequency.exponentialRampToValueAtTime(
            Math.max(MIN_FREQ, tone.endFreq),
            startTime + duration,
          );
        } else {
          oscillator.frequency.linearRampToValueAtTime(0, startTime + duration);
        }
      }

      const filterNode = createOptionalBiquadFilter(
        ctx,
        tone.filter,
        startTime,
        endTime,
      );
      const panner = connectOutputChain(
        ctx,
        channel,
        oscillator,
        filterNode,
        gainNode,
        tone.pan,
        startTime,
      );

      oscillator.onended = () => {
        safeDisconnect(oscillator);
        safeDisconnect(filterNode);
        safeDisconnect(gainNode);
        safeDisconnect(panner);
      };

      oscillator.start(startTime);
      oscillator.stop(endTime + 0.01);
      return true;
    } catch {
      return false;
    }
  };

  const playNoise = (noise: ProceduralNoiseOptions): boolean => {
    if (
      disposed ||
      !Number.isFinite(noise.duration) ||
      noise.duration <= 0
    ) {
      return false;
    }

    const ctx = getReadyContext();
    if (ctx === null || typeof ctx.createBufferSource !== 'function') {
      return false;
    }

    const channel: AudioBusChannel = noise.channel ?? 'sfx';
    const effectiveGain = resolveEffectiveGain(channel, noise.gain);
    if (effectiveGain <= MIN_GAIN) {
      return false;
    }

    const color: ProceduralNoiseColor = noise.color ?? 'white';
    const buffer = getOrCreateNoiseBuffer(ctx, color);
    if (buffer === null) {
      return false;
    }

    try {
      const delay =
        noise.delay !== undefined &&
        Number.isFinite(noise.delay) &&
        noise.delay > 0
          ? noise.delay
          : 0;
      const startTime = ctx.currentTime + delay;
      const duration = Math.max(MIN_DURATION, noise.duration);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      const gainNode = ctx.createGain();
      const endTime = scheduleEnvelope(
        gainNode.gain,
        effectiveGain,
        startTime,
        duration,
        noise.attack,
        noise.envelope,
      );

      const filterNode = createOptionalBiquadFilter(
        ctx,
        noise.filter,
        startTime,
        endTime,
      );
      const panner = connectOutputChain(
        ctx,
        channel,
        source,
        filterNode,
        gainNode,
        noise.pan,
        startTime,
      );

      source.onended = () => {
        safeDisconnect(source);
        safeDisconnect(filterNode);
        safeDisconnect(gainNode);
        safeDisconnect(panner);
      };

      source.start(startTime);
      source.stop(endTime + 0.01);
      return true;
    } catch {
      return false;
    }
  };

  const playSequence = (steps: readonly ProceduralSequenceStep[]): boolean => {
    if (disposed || steps.length === 0) {
      return false;
    }
    let anyPlayed = false;
    for (const step of steps) {
      if (step.kind === 'tone') {
        anyPlayed = playTone(step) || anyPlayed;
      } else {
        anyPlayed = playNoise(step) || anyPlayed;
      }
    }
    return anyPlayed;
  };

  const playPreset = (
    name: ProceduralPresetName,
    presetOptions?: ProceduralPresetOptions,
  ): boolean => {
    if (disposed) {
      return false;
    }
    const recipe = PRESET_RECIPES[name as keyof typeof PRESET_RECIPES];
    if (recipe === undefined) {
      return false;
    }

    const gainScale =
      presetOptions?.gain !== undefined
        ? clamp(presetOptions.gain, 0, 1)
        : 1;
    const pitchScale =
      presetOptions?.pitch !== undefined &&
      Number.isFinite(presetOptions.pitch) &&
      presetOptions.pitch > 0
        ? presetOptions.pitch
        : 1;
    const channel = presetOptions?.channel ?? recipe.defaultChannel;
    const pan = presetOptions?.pan;

    const scaleFilter = (
      filter: ProceduralFilterOptions | undefined,
    ): ProceduralFilterOptions | undefined => {
      if (filter === undefined) {
        return undefined;
      }
      return {
        ...filter,
        frequency: Math.max(MIN_FREQ, filter.frequency * pitchScale),
        ...(filter.endFrequency !== undefined
          ? {
              endFrequency: Math.max(
                MIN_FREQ,
                filter.endFrequency * pitchScale,
              ),
            }
          : {}),
      };
    };

    const resolvedSteps: ProceduralSequenceStep[] = recipe.steps.map((step) => {
      const scaledGain = clamp((step.gain ?? 0.2) * gainScale, 0, 1);
      if (step.kind === 'tone') {
        return {
          ...step,
          freq: Math.max(MIN_FREQ, step.freq * pitchScale),
          ...(step.endFreq !== undefined
            ? {
                endFreq:
                  step.endFreq > 0
                    ? Math.max(MIN_FREQ, step.endFreq * pitchScale)
                    : step.endFreq,
              }
            : {}),
          gain: scaledGain,
          channel,
          ...(pan !== undefined ? { pan } : {}),
          ...(step.filter !== undefined
            ? { filter: scaleFilter(step.filter) }
            : {}),
        };
      }
      return {
        ...step,
        gain: scaledGain,
        channel,
        ...(pan !== undefined ? { pan } : {}),
        ...(step.filter !== undefined
          ? { filter: scaleFilter(step.filter) }
          : {}),
      };
    });

    return playSequence(resolvedSteps);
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
    isHeadless: false,
    get isSupported() {
      return hasSupport();
    },
    unlock,
    playTone,
    playNoise,
    playSequence,
    playPreset,
    dispose,
  };
}
