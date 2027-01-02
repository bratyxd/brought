import type { InputPromptDevice as SharedInputPromptDevice } from '../shared/types';

/* -------------------------------------------------------------------------- */
/* Input Prompt Glyph Resolver (Xbox / PS / Switch / Steam Deck / KBM / Touch)*/
/* -------------------------------------------------------------------------- */

/**
 * Canonical input device glyph family used for controller, Steam Deck, keyboard,
 * and touch prompt glyphs (unified with `brought/core`'s `InputPromptDevice`).
 */
export type PromptDeviceFamily = SharedInputPromptDevice;

/**
 * Alias for {@link PromptDeviceFamily}.
 */
export type PromptFamily = PromptDeviceFamily;

/**
 * Prompt device family union supported by `brought/render`'s prompt resolver
 * (`'keyboard' | 'xbox' | 'playstation' | 'switch' | 'steamdeck' | 'touch'`).
 */
export type InputPromptDevice = PromptDeviceFamily;

/**
 * Gamepad/handheld subset of {@link PromptDeviceFamily}.
 */
export type GamepadPromptDevice =
  | 'xbox'
  | 'playstation'
  | 'switch'
  | 'steamdeck';

/**
 * Options for {@link detectGamepadPromptDevice}.
 */
export interface DetectGamepadPromptDeviceOptions {
  /**
   * Hint from Steamworks (`window.broughtDesktop?.steam?.isSteamDeck()`) indicating
   * the game is running on Steam Deck hardware so virtualized XInput/Steam Input
   * gamepads resolve to `'steamdeck'` unless an explicit PlayStation/Switch external
   * controller ID is detected.
   */
  readonly isSteamDeck?: boolean;
}

/**
 * Per-device control binding codes for a logical game action (e.g. `'jump'`, `'confirm'`).
 */
export type ActionPromptBindings = Partial<Record<PromptDeviceFamily, string>> & {
  /** Shorthand gamepad canonical control applied across `xbox`, `playstation`, `switch`, and `steamdeck`. */
  readonly gamepad?: string;
};

/**
 * Resolved glyph metadata for rendering a prompt icon or text badge in HUD/UI.
 */
export interface ResolvedInputPrompt {
  readonly action: string;
  readonly device: PromptDeviceFamily;
  readonly code: string;
  readonly glyph: string;
  readonly label: string;
}

/**
 * Options for {@link createInputPromptResolver}.
 */
export interface InputPromptResolverOptions {
  /** Initial active device family. Defaults to `'keyboard'`. */
  readonly initialDevice?: PromptDeviceFamily;
  /** Logical action-to-binding table. */
  readonly bindings?: Readonly<Record<string, ActionPromptBindings>>;
  /** Optional custom glyph overrides per device (`{ keyboard: { KeyE: 'E' } }`). */
  readonly glyphOverrides?: Partial<
    Record<PromptDeviceFamily, Readonly<Record<string, string>>>
  >;
}

/**
 * View-layer prompt glyph resolver mapping logical actions + active device family
 * to Xbox, PlayStation, Switch, Steam Deck, Keyboard/Mouse, or Touch prompt glyphs.
 */
export interface InputPromptResolver {
  getDevice(): PromptDeviceFamily;
  setDevice(device: PromptDeviceFamily): void;
  /** Infer `'steamdeck' | 'playstation' | 'switch' | 'xbox'` from a Web Gamepad `gamepad.id` string. */
  detectGamepadDevice(
    gamepadId: string,
    options?: DetectGamepadPromptDeviceOptions,
  ): PromptDeviceFamily;
  /** Register or replace bindings for a single logical action. */
  bind(action: string, bindings: ActionPromptBindings): void;
  /** Replace or merge multiple action bindings at once. */
  setBindings(bindings: Readonly<Record<string, ActionPromptBindings>>): void;
  /** Resolve a logical action name to its device-specific glyph & label. */
  resolve(
    action: string,
    deviceOverride?: PromptDeviceFamily,
  ): ResolvedInputPrompt;
  /**
   * Format a prompt template string containing `{action}` placeholders
   * (e.g. `'Press {jump} to jump'` -> `'Press [SPACE] to jump'` or `'Press [A] to jump'`).
   */
  formatHint(
    template: string,
    options?: {
      readonly device?: PromptDeviceFamily;
      readonly wrap?: (prompt: ResolvedInputPrompt) => string;
    },
  ): string;
  /** Subscribe to active device switches. Returns an unsubscribe callback. */
  onDeviceChange(listener: (device: PromptDeviceFamily) => void): () => void;
}

const KEYBOARD_GLYPHS: Readonly<Record<string, string>> = Object.freeze({
  Space: 'SPACE',
  Enter: 'ENTER',
  Escape: 'ESC',
  Tab: 'TAB',
  Backspace: 'BKSP',
  ShiftLeft: 'SHIFT',
  ShiftRight: 'SHIFT',
  ControlLeft: 'CTRL',
  ControlRight: 'CTRL',
  AltLeft: 'ALT',
  AltRight: 'ALT',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  MouseLeft: 'LMB',
  MouseRight: 'RMB',
  MouseMiddle: 'MMB',
  WASD: 'WASD',
});

/**
 * Valve Steam Deck button, bumper/trigger, rear-grip (`L4`/`L5`/`R4`/`R5`),
 * system (`View`/`Menu`/`Steam`/`QAM`), trackpad, stick, and D-pad prompt glyphs.
 */
export const STEAMDECK_GLYPHS: Readonly<Record<string, string>> = Object.freeze({
  // Standard face buttons (canonical + direct ABXY keys)
  South: 'A',
  East: 'B',
  West: 'X',
  North: 'Y',
  A: 'A',
  B: 'B',
  X: 'X',
  Y: 'Y',
  // Bumpers & triggers (canonical LB/RB/LT/RT + physical Steam Deck L1/R1/L2/R2)
  LB: 'L1',
  RB: 'R1',
  LT: 'L2',
  RT: 'R2',
  L1: 'L1',
  R1: 'R1',
  L2: 'L2',
  R2: 'R2',
  // Steam Deck rear grip paddles
  L4: 'L4',
  L5: 'L5',
  R4: 'R4',
  R5: 'R5',
  // System & menu buttons
  Back: 'View',
  View: 'View',
  Start: 'Menu',
  Menu: 'Menu',
  Steam: 'STEAM',
  QAM: '...',
  // Thumbsticks & stick clicks
  LS: 'L3',
  RS: 'R3',
  L3: 'L3',
  R3: 'R3',
  LeftStick: 'L-Stick',
  RightStick: 'R-Stick',
  // Capacitive trackpads
  LeftTrackpad: 'L-Pad',
  RightTrackpad: 'R-Pad',
  LeftTrackpadClick: 'L-Pad Click',
  RightTrackpadClick: 'R-Pad Click',
  LPad: 'L-Pad',
  RPad: 'R-Pad',
  // D-Pad
  DPadUp: 'D-Up',
  DPadDown: 'D-Down',
  DPadLeft: 'D-Left',
  DPadRight: 'D-Right',
});

const GAMEPAD_GLYPHS: Readonly<
  Record<GamepadPromptDevice, Readonly<Record<string, string>>>
> = Object.freeze({
  xbox: Object.freeze({
    South: 'A',
    East: 'B',
    West: 'X',
    North: 'Y',
    LB: 'LB',
    RB: 'RB',
    LT: 'LT',
    RT: 'RT',
    Back: 'View',
    Start: 'Menu',
    LS: 'LS',
    RS: 'RS',
    DPadUp: 'D-Up',
    DPadDown: 'D-Down',
    DPadLeft: 'D-Left',
    DPadRight: 'D-Right',
  }),
  playstation: Object.freeze({
    South: '✕',
    East: '○',
    West: '□',
    North: '△',
    LB: 'L1',
    RB: 'R1',
    LT: 'L2',
    RT: 'R2',
    Back: 'Create',
    Start: 'Options',
    LS: 'L3',
    RS: 'R3',
    DPadUp: 'D-Up',
    DPadDown: 'D-Down',
    DPadLeft: 'D-Left',
    DPadRight: 'D-Right',
  }),
  switch: Object.freeze({
    South: 'B',
    East: 'A',
    West: 'Y',
    North: 'X',
    LB: 'L',
    RB: 'R',
    LT: 'ZL',
    RT: 'ZR',
    Back: '-',
    Start: '+',
    LS: 'L-Stick',
    RS: 'R-Stick',
    DPadUp: 'D-Up',
    DPadDown: 'D-Down',
    DPadLeft: 'D-Left',
    DPadRight: 'D-Right',
  }),
  steamdeck: STEAMDECK_GLYPHS,
});

const TOUCH_GLYPHS: Readonly<Record<string, string>> = Object.freeze({
  Tap: 'TAP',
  Hold: 'HOLD',
  Drag: 'DRAG',
  Swipe: 'SWIPE',
  Pinch: 'PINCH',
});

/**
 * Type guard checking whether a {@link PromptDeviceFamily} is a gamepad/handheld controller family.
 */
export function isGamepadPromptDevice(
  device: PromptDeviceFamily,
): device is GamepadPromptDevice {
  return (
    device === 'xbox' ||
    device === 'playstation' ||
    device === 'switch' ||
    device === 'steamdeck'
  );
}

/**
 * Infer controller prompt family from a browser `Gamepad.id` string (and optional
 * Steam Deck runtime hint from `window.broughtDesktop?.steam?.isSteamDeck()`).
 */
export function detectGamepadPromptDevice(
  gamepadId: string,
  options?: DetectGamepadPromptDeviceOptions,
): PromptDeviceFamily {
  const lower = gamepadId.toLowerCase();
  if (
    lower.includes('steam deck') ||
    lower.includes('steamdeck') ||
    (lower.includes('28de') && lower.includes('1205')) ||
    (lower.includes('valve') && lower.includes('neptune'))
  ) {
    return 'steamdeck';
  }
  if (
    lower.includes('dualsense') ||
    lower.includes('dualshock') ||
    lower.includes('playstation') ||
    lower.includes('sony') ||
    lower.includes('054c')
  ) {
    return 'playstation';
  }
  if (
    lower.includes('nintendo') ||
    lower.includes('switch') ||
    lower.includes('joy-con') ||
    lower.includes('pro controller') ||
    lower.includes('057e')
  ) {
    return 'switch';
  }
  if (options?.isSteamDeck === true) {
    return 'steamdeck';
  }
  return 'xbox';
}

function formatCodeGlyph(
  device: PromptDeviceFamily,
  code: string,
  overrides?: Partial<
    Record<PromptDeviceFamily, Readonly<Record<string, string>>>
  >,
): string {
  const custom = overrides?.[device]?.[code];
  if (custom !== undefined) {
    return custom;
  }

  if (device === 'keyboard') {
    if (KEYBOARD_GLYPHS[code] !== undefined) {
      return KEYBOARD_GLYPHS[code]!;
    }
    if (/^Key([A-Z])$/.test(code)) {
      return code.slice(3);
    }
    if (/^Digit(\d)$/.test(code)) {
      return code.slice(5);
    }
    return code.toUpperCase();
  }

  if (device === 'touch') {
    return TOUCH_GLYPHS[code] ?? code.toUpperCase();
  }

  return GAMEPAD_GLYPHS[device][code] ?? code;
}

/**
 * Create an input prompt glyph resolver mapping logical game actions and active
 * {@link PromptDeviceFamily} to Xbox, PlayStation, Switch, Steam Deck, Keyboard/Mouse,
 * or Touch glyphs.
 */
export function createInputPromptResolver(
  options: InputPromptResolverOptions = {},
): InputPromptResolver {
  let activeDevice: PromptDeviceFamily = options.initialDevice ?? 'keyboard';
  const bindingsMap = new Map<string, ActionPromptBindings>();
  const listeners = new Set<(device: PromptDeviceFamily) => void>();

  if (options.bindings !== undefined) {
    for (const [action, binding] of Object.entries(options.bindings)) {
      bindingsMap.set(action, { ...binding });
    }
  }

  const resolve = (
    action: string,
    deviceOverride?: PromptDeviceFamily,
  ): ResolvedInputPrompt => {
    const device = deviceOverride ?? activeDevice;
    const binding = bindingsMap.get(action);

    let code = binding?.[device];
    if (code === undefined && isGamepadPromptDevice(device)) {
      code = binding?.gamepad;
    }
    if (code === undefined) {
      code = binding?.keyboard ?? action;
    }

    const glyph = formatCodeGlyph(device, code, options.glyphOverrides);
    return {
      action,
      device,
      code,
      glyph,
      label: glyph,
    };
  };

  return {
    getDevice(): PromptDeviceFamily {
      return activeDevice;
    },
    setDevice(device: PromptDeviceFamily): void {
      if (device === activeDevice) {
        return;
      }
      activeDevice = device;
      for (const listener of Array.from(listeners)) {
        listener(activeDevice);
      }
    },
    detectGamepadDevice: detectGamepadPromptDevice,
    bind(action: string, bindings: ActionPromptBindings): void {
      bindingsMap.set(action, { ...bindings });
    },
    setBindings(bindings: Readonly<Record<string, ActionPromptBindings>>): void {
      for (const [action, binding] of Object.entries(bindings)) {
        bindingsMap.set(action, { ...binding });
      }
    },
    resolve,
    formatHint(template, formatOptions): string {
      const device = formatOptions?.device ?? activeDevice;
      const wrap = formatOptions?.wrap ?? ((p: ResolvedInputPrompt) => `[${p.glyph}]`);
      return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (_match, action: string) => {
        const prompt = resolve(action, device);
        return wrap(prompt);
      });
    },
    onDeviceChange(listener: (device: PromptDeviceFamily) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Accessibility Controller (Reduced Motion, Shake Scale, UI Scale, Subtitles)*/
/* -------------------------------------------------------------------------- */

export interface SubtitleEntry {
  readonly id: number;
  readonly text: string;
  readonly speaker?: string;
  readonly priority: number;
  readonly durationSeconds: number;
  readonly remainingSeconds: number;
}

export interface PushSubtitleOptions {
  readonly text: string;
  readonly speaker?: string;
  readonly priority?: number;
  /** Lifetime in seconds. Defaults to `3.5`. */
  readonly durationSeconds?: number;
}

export interface AccessibilityState {
  readonly reducedMotion: boolean;
  /** User-configured camera shake multiplier in `[0, 1]`. */
  readonly shakeScale: number;
  /** Effective shake multiplier accounting for `reducedMotion`. */
  readonly effectiveShakeScale: number;
  /** UI scaling factor clamped to `[minUiScale, maxUiScale]`. */
  readonly uiScale: number;
  readonly highContrast: boolean;
  readonly subtitlesEnabled: boolean;
}

export type AccessibilityStatePatch = Partial<
  Omit<AccessibilityState, 'effectiveShakeScale'>
>;

export interface AccessibilityControllerOptions {
  readonly reducedMotion?: boolean;
  /** Shake cap applied whenever `reducedMotion` is `true`. Defaults to `0`. */
  readonly reducedMotionShakeScale?: number;
  readonly shakeScale?: number;
  readonly uiScale?: number;
  readonly minUiScale?: number;
  readonly maxUiScale?: number;
  readonly highContrast?: boolean;
  readonly subtitlesEnabled?: boolean;
  /** Maximum simultaneous subtitle lines kept in queue. Defaults to `4`. */
  readonly maxSubtitles?: number;
}

export interface AccessibilityController {
  getState(): AccessibilityState;
  applyState(patch: AccessibilityStatePatch): AccessibilityState;
  /** Push an audio/dialogue subtitle into the view queue (dropped when `subtitlesEnabled` is `false`). */
  pushSubtitle(options: PushSubtitleOptions): SubtitleEntry | null;
  /** Expire timed subtitle entries using explicit `dtSeconds` (zero `setTimeout`). */
  update(dtSeconds: number): void;
  /** Read currently visible subtitles sorted by priority descending, then arrival order. */
  getActiveSubtitles(): readonly SubtitleEntry[];
  clearSubtitles(): void;
  /** Subscribe to accessibility setting changes. Returns an unsubscribe callback. */
  onChange(listener: (state: AccessibilityState) => void): () => void;
  dispose(): void;
}

function detectSystemReducedMotion(): boolean {
  const scope = globalThis as {
    matchMedia?: (query: string) => { matches?: boolean };
  };
  if (typeof scope.matchMedia === 'function') {
    try {
      return Boolean(scope.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }
  return false;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

/**
 * Create a view-layer accessibility controller managing reduced-motion detection,
 * effective camera shake scaling, UI scale clamping, high-contrast mode, and a
 * `dtSeconds`-driven audio subtitle queue.
 */
export function createAccessibilityController(
  options: AccessibilityControllerOptions = {},
): AccessibilityController {
  const minUiScale = Math.max(0.5, options.minUiScale ?? 0.75);
  const maxUiScale = Math.max(minUiScale, options.maxUiScale ?? 2.0);
  const reducedMotionShakeScale = clampUnit(
    options.reducedMotionShakeScale ?? 0,
  );
  const maxSubtitles = Math.max(1, Math.floor(options.maxSubtitles ?? 4));

  let reducedMotion = options.reducedMotion ?? detectSystemReducedMotion();
  let shakeScale = clampUnit(options.shakeScale ?? 1);
  let uiScale = Math.max(
    minUiScale,
    Math.min(maxUiScale, options.uiScale ?? 1),
  );
  let highContrast = options.highContrast ?? false;
  let subtitlesEnabled = options.subtitlesEnabled ?? true;

  let nextSubtitleId = 1;
  interface MutableSubtitle {
    readonly id: number;
    readonly text: string;
    readonly speaker?: string;
    readonly priority: number;
    readonly durationSeconds: number;
    remainingSeconds: number;
  }
  const subtitles: MutableSubtitle[] = [];
  const listeners = new Set<(state: AccessibilityState) => void>();

  const buildState = (): AccessibilityState => ({
    reducedMotion,
    shakeScale,
    effectiveShakeScale: reducedMotion
      ? Math.min(shakeScale, reducedMotionShakeScale)
      : shakeScale,
    uiScale,
    highContrast,
    subtitlesEnabled,
  });

  const emitChange = (): void => {
    const state = buildState();
    for (const listener of Array.from(listeners)) {
      listener(state);
    }
  };

  return {
    getState: buildState,
    applyState(patch: AccessibilityStatePatch): AccessibilityState {
      let changed = false;
      if (
        patch.reducedMotion !== undefined &&
        patch.reducedMotion !== reducedMotion
      ) {
        reducedMotion = patch.reducedMotion;
        changed = true;
      }
      if (patch.shakeScale !== undefined) {
        const clamped = clampUnit(patch.shakeScale);
        if (clamped !== shakeScale) {
          shakeScale = clamped;
          changed = true;
        }
      }
      if (patch.uiScale !== undefined && Number.isFinite(patch.uiScale)) {
        const clamped = Math.max(
          minUiScale,
          Math.min(maxUiScale, patch.uiScale),
        );
        if (clamped !== uiScale) {
          uiScale = clamped;
          changed = true;
        }
      }
      if (
        patch.highContrast !== undefined &&
        patch.highContrast !== highContrast
      ) {
        highContrast = patch.highContrast;
        changed = true;
      }
      if (
        patch.subtitlesEnabled !== undefined &&
        patch.subtitlesEnabled !== subtitlesEnabled
      ) {
        subtitlesEnabled = patch.subtitlesEnabled;
        if (!subtitlesEnabled) {
          subtitles.length = 0;
        }
        changed = true;
      }

      if (changed) {
        emitChange();
      }
      return buildState();
    },
    pushSubtitle(subOptions: PushSubtitleOptions): SubtitleEntry | null {
      if (!subtitlesEnabled || subOptions.text.trim().length === 0) {
        return null;
      }
      const durationSeconds = Math.max(
        0.1,
        subOptions.durationSeconds ?? 3.5,
      );
      const entry: MutableSubtitle = {
        id: nextSubtitleId++,
        text: subOptions.text,
        speaker: subOptions.speaker,
        priority: subOptions.priority ?? 0,
        durationSeconds,
        remainingSeconds: durationSeconds,
      };
      subtitles.push(entry);
      if (subtitles.length > maxSubtitles) {
        // Evict lowest-priority oldest subtitle.
        let evictIdx = 0;
        for (let i = 1; i < subtitles.length; i++) {
          if (subtitles[i]!.priority < subtitles[evictIdx]!.priority) {
            evictIdx = i;
          }
        }
        subtitles.splice(evictIdx, 1);
      }
      return { ...entry };
    },
    update(dtSeconds: number): void {
      if (!Number.isFinite(dtSeconds) || dtSeconds <= 0 || subtitles.length === 0) {
        return;
      }
      for (let i = subtitles.length - 1; i >= 0; i--) {
        const entry = subtitles[i]!;
        entry.remainingSeconds -= dtSeconds;
        if (entry.remainingSeconds <= 0) {
          subtitles.splice(i, 1);
        }
      }
    },
    getActiveSubtitles(): readonly SubtitleEntry[] {
      return [...subtitles]
        .sort((a, b) => b.priority - a.priority || a.id - b.id)
        .map((s) => ({ ...s }));
    },
    clearSubtitles(): void {
      subtitles.length = 0;
    },
    onChange(listener: (state: AccessibilityState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose(): void {
      subtitles.length = 0;
      listeners.clear();
    },
  };
}
