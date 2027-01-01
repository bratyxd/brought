import * as Clock from '@typeonce/ritmo/Clock';
import type { Descriptor, Named } from '@typeonce/ritmo/Descriptor';
import * as Events from '@typeonce/ritmo/Events';
import type { Condition } from '@typeonce/ritmo/Machine';
import * as Ops from '@typeonce/ritmo/Ops';
import type { ReadonlyValue } from '@typeonce/ritmo/Query';
import * as Result from '@typeonce/ritmo/Result';
import type { Runtime } from '@typeonce/ritmo/Runtime';
import type * as Schedule from '@typeonce/ritmo/Schedule';
import * as SchemaModule from '@typeonce/ritmo/Schema';
import type { Schema } from '@typeonce/ritmo/Schema';
import * as Vec2 from '@typeonce/ritmo-math/Vec2';
import type * as Netcode from '@typeonce/ritmo-netcode/Netcode';
import { z } from 'zod';

import type { TilemapObject, Vec2Like, Vec3Like } from '../shared/types';
import {
  VEC3_ZERO,
  vec3ClampLength,
  vec3Length,
  vec3NormalizeOr,
  vec3Scale,
  vec3Sub,
} from './math3d';
import { createBroughtClock, type BroughtClock } from './runtime';
import { EASE_KINDS, type EaseKind } from './zod';

export { EASE_KINDS, type EaseKind };

// ── Ops-Safe Easing Curves & Tick-Indexed Tweens ────────────────────────

const BACK_C1 = 1.70158;
const BACK_C2 = BACK_C1 * 1.525;
const BACK_C3 = BACK_C1 + 1;
const ELASTIC_C4 = (2 * Math.PI) / 3;
const ELASTIC_C5 = (2 * Math.PI) / 4.5;

function easeOutBounce(t: number): number {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (t < 1 / d1) {
    return n1 * t * t;
  }
  if (t < 2 / d1) {
    const u = t - 1.5 / d1;
    return n1 * u * u + 0.75;
  }
  if (t < 2.5 / d1) {
    const u = t - 2.25 / d1;
    return n1 * u * u + 0.9375;
  }
  const u = t - 2.625 / d1;
  return n1 * u * u + 0.984375;
}

/**
 * Deterministic easing function built strictly on Ritmo `Ops.*` (`Ops.sin`,
 * `Ops.cos`, `Ops.pow`) and IEEE-754 exact arithmetic.
 *
 * Clamps `t` to `[0, 1]` and returns `0` for non-finite inputs.
 */
export function ease(kind: EaseKind, t: number): number {
  if (!Number.isFinite(t) || t <= 0) {
    return 0;
  }
  if (t >= 1) {
    return 1;
  }

  switch (kind) {
    case 'linear':
      return t;
    case 'inQuad':
      return t * t;
    case 'outQuad':
      return 1 - (1 - t) * (1 - t);
    case 'inOutQuad':
      return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) * (-2 * t + 2) * 0.5;
    case 'inCubic':
      return t * t * t;
    case 'outCubic': {
      const u = 1 - t;
      return 1 - u * u * u;
    }
    case 'inOutCubic': {
      if (t < 0.5) {
        return 4 * t * t * t;
      }
      const u = -2 * t + 2;
      return 1 - u * u * u * 0.5;
    }
    case 'inQuart': {
      const t2 = t * t;
      return t2 * t2;
    }
    case 'outQuart': {
      const u = 1 - t;
      const u2 = u * u;
      return 1 - u2 * u2;
    }
    case 'inOutQuart': {
      if (t < 0.5) {
        const t2 = t * t;
        return 8 * t2 * t2;
      }
      const u = -2 * t + 2;
      const u2 = u * u;
      return 1 - u2 * u2 * 0.5;
    }
    case 'inSine':
      return 1 - Ops.cos((t * Math.PI) * 0.5);
    case 'outSine':
      return Ops.sin((t * Math.PI) * 0.5);
    case 'inOutSine':
      return -(Ops.cos(Math.PI * t) - 1) * 0.5;
    case 'inExpo':
      return Ops.pow(2, 10 * t - 10);
    case 'outExpo':
      return 1 - Ops.pow(2, -10 * t);
    case 'inOutExpo':
      return t < 0.5
        ? Ops.pow(2, 20 * t - 10) * 0.5
        : (2 - Ops.pow(2, -20 * t + 10)) * 0.5;
    case 'inBack':
      return BACK_C3 * t * t * t - BACK_C1 * t * t;
    case 'outBack': {
      const u = t - 1;
      return 1 + BACK_C3 * u * u * u + BACK_C1 * u * u;
    }
    case 'inOutBack': {
      if (t < 0.5) {
        const u = 2 * t;
        return (u * u * ((BACK_C2 + 1) * u - BACK_C2)) * 0.5;
      }
      const u = 2 * t - 2;
      return (u * u * ((BACK_C2 + 1) * u + BACK_C2) + 2) * 0.5;
    }
    case 'inElastic':
      return -Ops.pow(2, 10 * t - 10) * Ops.sin((t * 10 - 10.75) * ELASTIC_C4);
    case 'outElastic':
      return Ops.pow(2, -10 * t) * Ops.sin((t * 10 - 0.75) * ELASTIC_C4) + 1;
    case 'inOutElastic':
      return t < 0.5
        ? -(Ops.pow(2, 20 * t - 10) * Ops.sin((20 * t - 11.125) * ELASTIC_C5)) *
            0.5
        : (Ops.pow(2, -20 * t + 10) * Ops.sin((20 * t - 11.125) * ELASTIC_C5)) *
            0.5 +
            1;
    case 'inBounce':
      return 1 - easeOutBounce(1 - t);
    case 'outBounce':
      return easeOutBounce(t);
    case 'inOutBounce':
      return t < 0.5
        ? (1 - easeOutBounce(1 - 2 * t)) * 0.5
        : (1 + easeOutBounce(2 * t - 1)) * 0.5;
  }
}

/**
 * Pure tick-indexed tween record backed by Ritmo `Clock.Time` steps (zero float
 * countdown timers; survives save/restore, rollback, and clock holds).
 */
export interface TickTween {
  readonly startStep: number;
  readonly durationSteps: number;
  readonly from: number;
  readonly to: number;
  readonly ease: EaseKind;
}

/**
 * Creates a deterministic tick-indexed {@link TickTween} starting at `time.step`
 * and spanning `duration.steps`.
 */
export function createTickTween<Hz extends number>(
  time: Clock.Time<Hz>,
  duration: Clock.Duration<NoInfer<Hz>>,
  from: number,
  to: number,
  easeKind: EaseKind = 'linear',
): TickTween {
  return {
    startStep: time.step,
    durationSteps: duration.steps,
    from,
    to,
    ease: easeKind,
  };
}

/** Returns clamped linear progress in `[0, 1]` for `tween` at `time`. */
export function tickTweenProgress(tween: TickTween, time: Clock.Time): number {
  const elapsedSteps = time.step - tween.startStep;
  if (tween.durationSteps <= 0) {
    return elapsedSteps >= 0 ? 1 : 0;
  }
  if (elapsedSteps <= 0) {
    return 0;
  }
  if (elapsedSteps >= tween.durationSteps) {
    return 1;
  }
  return elapsedSteps / tween.durationSteps;
}

/** Evaluates `tween`'s eased value at `time.step`. */
export function evalTickTween(tween: TickTween, time: Clock.Time): number {
  const progress = tickTweenProgress(tween, time);
  const eased = ease(tween.ease, progress);
  return tween.from + (tween.to - tween.from) * eased;
}

/** Returns `true` when `time.step` has reached or passed the end of `tween`. */
export function isTickTweenDone(tween: TickTween, time: Clock.Time): boolean {
  return time.step >= tween.startStep + tween.durationSteps;
}

// ── Clock.Deadline-Backed ActionBuffer & CoyoteWindow ───────────────────

/**
 * Deterministic input action buffer backed by a Ritmo `Clock.Deadline<Hz>`
 * (zero float countdown timers; validated by `actionBufferSchema(step)`).
 */
export interface ActionBuffer<Hz extends number = number> {
  readonly expiresAt: Clock.Deadline<Hz> | null;
}

/** Creates an empty {@link ActionBuffer}. */
export function createActionBuffer<
  Hz extends number = number,
>(): ActionBuffer<Hz> {
  return { expiresAt: null };
}

/** Arms an {@link ActionBuffer} for `window` starting at `time`. */
export function bufferAction<Hz extends number>(
  time: Clock.Time<Hz>,
  window: Clock.Duration<NoInfer<Hz>>,
): ActionBuffer<Hz> {
  return { expiresAt: Clock.deadline(time, window) };
}

/** Returns `true` while an armed {@link ActionBuffer} has not yet reached its deadline. */
export function isActionBuffered<Hz extends number>(
  buffer: ActionBuffer<Hz>,
  time: Clock.Time<NoInfer<Hz>>,
): boolean {
  return buffer.expiresAt !== null && !Clock.reached(time, buffer.expiresAt);
}

/**
 * Attempts to consume an {@link ActionBuffer} at `time`, returning whether it
 * was active together with the next immutable buffer value.
 */
export function consumeActionBuffer<Hz extends number>(
  buffer: ActionBuffer<Hz>,
  time: Clock.Time<NoInfer<Hz>>,
): { readonly consumed: boolean; readonly next: ActionBuffer<Hz> } {
  if (isActionBuffered(buffer, time)) {
    return { consumed: true, next: { expiresAt: null } };
  }
  return {
    consumed: false,
    next: buffer.expiresAt === null ? buffer : { expiresAt: null },
  };
}

/** Namespace companion for {@link ActionBuffer} helpers. */
export const ActionBuffer = Object.freeze({
  empty: createActionBuffer,
  trigger: bufferAction,
  isBuffered: isActionBuffered,
  consume: consumeActionBuffer,
});

/**
 * Deterministic coyote-time grace window backed by a Ritmo `Clock.Deadline<Hz>`
 * (zero float countdown timers; validated by `coyoteWindowSchema(step)`).
 */
export interface CoyoteWindow<Hz extends number = number> {
  readonly expiresAt: Clock.Deadline<Hz> | null;
}

/** Creates an empty (inactive) {@link CoyoteWindow}. */
export function createCoyoteWindow<
  Hz extends number = number,
>(): CoyoteWindow<Hz> {
  return { expiresAt: null };
}

/**
 * Refreshes a {@link CoyoteWindow} each tick: while `grounded` is `true`,
 * extends the deadline to `time + grace`; otherwise clears it once expired.
 */
export function refreshCoyoteWindow<Hz extends number>(
  windowState: CoyoteWindow<Hz>,
  grounded: boolean,
  time: Clock.Time<NoInfer<Hz>>,
  grace: Clock.Duration<NoInfer<Hz>>,
): CoyoteWindow<Hz> {
  if (grounded) {
    return { expiresAt: Clock.deadline(time, grace) };
  }
  if (
    windowState.expiresAt !== null &&
    Clock.reached(time, windowState.expiresAt)
  ) {
    return { expiresAt: null };
  }
  return windowState;
}

/** Returns `true` while a {@link CoyoteWindow} is still active at `time`. */
export function isCoyoteActive<Hz extends number>(
  windowState: CoyoteWindow<Hz>,
  time: Clock.Time<NoInfer<Hz>>,
): boolean {
  return (
    windowState.expiresAt !== null && !Clock.reached(time, windowState.expiresAt)
  );
}

/**
 * Consumes an active {@link CoyoteWindow} (e.g. when a jump triggers) and
 * returns the next immutable window state.
 */
export function consumeCoyoteWindow<Hz extends number>(
  windowState: CoyoteWindow<Hz>,
  time: Clock.Time<NoInfer<Hz>>,
): { readonly consumed: boolean; readonly next: CoyoteWindow<Hz> } {
  if (isCoyoteActive(windowState, time)) {
    return { consumed: true, next: { expiresAt: null } };
  }
  return {
    consumed: false,
    next: windowState.expiresAt === null ? windowState : { expiresAt: null },
  };
}

/** Namespace companion for {@link CoyoteWindow} helpers. */
export const CoyoteWindow = Object.freeze({
  empty: createCoyoteWindow,
  refresh: refreshCoyoteWindow,
  isActive: isCoyoteActive,
  consume: consumeCoyoteWindow,
});

// ── Multi-Clock Bundle (Gameplay + Hit-Stop + UI) ───────────────────────

/** Schema definition for {@link createBroughtMultiClock}. */
export type BroughtMultiClockSchemaDefinition<
  Hz extends number = 60,
  Prefix extends string = 'Brought',
> = SchemaModule.SchemaDefinition<
  {},
  {
    readonly GameplayTime: Clock.ClockResource<`${Prefix}/GameplayTime`, Hz>;
    readonly HitStopTime: Clock.ClockResource<`${Prefix}/HitStopTime`, Hz>;
    readonly UiTime: Clock.ClockResource<`${Prefix}/UiTime`, Hz>;
  }
>;

/** Options for {@link BroughtMultiClock.createSchedule}. */
export interface MultiClockScheduleOptions<
  Root,
  Pause extends readonly Condition<Root>[] = readonly [],
  HitStop extends readonly Condition<Root>[] = readonly [],
  HoldGameplay extends readonly Condition<Root>[] = readonly [],
  HoldHitStop extends readonly Condition<Root>[] = readonly [],
  HoldUi extends readonly Condition<Root>[] = readonly [],
> {
  /** Conditions holding both `gameplay` and `hitStop` clocks (e.g. game paused). */
  readonly pause?: Pause;
  /** Conditions holding only `gameplay` while `hitStop` & `ui` keep ticking. */
  readonly hitStop?: HitStop;
  /** Extra conditions holding `gameplay`. */
  readonly holdGameplay?: HoldGameplay;
  /** Extra conditions holding `hitStop`. */
  readonly holdHitStop?: HoldHitStop;
  /** Optional conditions holding `ui` (defaults to never held). */
  readonly holdUi?: HoldUi;
}

/**
 * Multi-clock Ritmo helper bundling synchronized `gameplay`, `hitStop`, and
 * `ui` fixed-step clocks at one shared rate `Hz`.
 */
export interface BroughtMultiClock<
  Hz extends number = 60,
  Prefix extends string = 'Brought',
> extends BroughtMultiClockSchemaDefinition<Hz, Prefix> {
  readonly hz: Hz;
  readonly dt: number;
  readonly step: Clock.Step<Hz>;
  readonly prefix: Prefix;
  readonly gameplay: BroughtClock<Hz, `${Prefix}/GameplayTime`>;
  readonly hitStop: BroughtClock<Hz, `${Prefix}/HitStopTime`>;
  readonly ui: BroughtClock<Hz, `${Prefix}/UiTime`>;
  readonly fragment: BroughtMultiClockSchemaDefinition<Hz, Prefix>;
  /** Returns initial clock resources `{ GameplayTime, HitStopTime, UiTime }`. */
  readonly start: () => {
    readonly GameplayTime: Clock.Time<Hz>;
    readonly HitStopTime: Clock.Time<Hz>;
    readonly UiTime: Clock.Time<Hz>;
  };
  /**
   * Builds a typed Ritmo `Game.Schedule` advancing `gameplay`, `hitStop`, and
   * `ui` clocks with standard pause + hit-stop hold wiring.
   */
  readonly createSchedule: <
    S extends Schema.Any,
    Root,
    const Pause extends readonly Condition<Root>[] = readonly [],
    const HitStop extends readonly Condition<Root>[] = readonly [],
    const HoldGameplay extends readonly Condition<Root>[] = readonly [],
    const HoldHitStop extends readonly Condition<Root>[] = readonly [],
    const HoldUi extends readonly Condition<Root>[] = readonly [],
  >(
    Game: Schema.Game<S, Root>,
    options?: MultiClockScheduleOptions<
      Root,
      Pause,
      HitStop,
      HoldGameplay,
      HoldHitStop,
      HoldUi
    >,
  ) => Schedule.AnonymousScheduleBuildFor<
    S,
    readonly [
      Clock.ClockSchedule<
        S,
        Root,
        Clock.ClockResource<`${Prefix}/GameplayTime`, Hz>,
        `${Prefix}/AdvanceGameplayTime`,
        readonly [...Pause, ...HitStop, ...HoldGameplay]
      >,
      Clock.ClockSchedule<
        S,
        Root,
        Clock.ClockResource<`${Prefix}/HitStopTime`, Hz>,
        `${Prefix}/AdvanceHitStopTime`,
        readonly [...Pause, ...HoldHitStop]
      >,
      Clock.ClockSchedule<
        S,
        Root,
        Clock.ClockResource<`${Prefix}/UiTime`, Hz>,
        `${Prefix}/AdvanceUiTime`,
        readonly [...HoldUi]
      >,
    ],
    Root
  >;
}

/**
 * Creates a synchronized 3-clock bundle (`gameplay`, `hitStop`, `ui`) sharing
 * one fixed `Clock.Step<Hz>` and a single bindable `Schema.fragment`.
 */
export function createBroughtMultiClock<
  const Prefix extends string = 'Brought',
>(): Named<Prefix, BroughtMultiClock<60, Prefix>>;
export function createBroughtMultiClock<
  const Hz extends number,
  const Prefix extends string = 'Brought',
>(
  hz: Clock.ValidHz<Hz>,
  prefix?: Prefix,
): Named<Prefix, BroughtMultiClock<Hz, Prefix>>;
export function createBroughtMultiClock<
  const Prefix extends string = 'Brought',
>(hz: number, prefix?: Prefix): Named<Prefix, BroughtMultiClock<number, Prefix>>;
export function createBroughtMultiClock(
  hz?: number | string,
  prefix: string = 'Brought',
): any {
  const rate = hz ?? 60;
  if (typeof rate !== 'number') {
    throw new RangeError(
      `createBroughtMultiClock expected a positive whole number Hz, received ${String(rate)}`,
    );
  }
  const gameplay = createBroughtClock(rate, `${prefix}/GameplayTime`);
  const hitStop = createBroughtClock(rate, `${prefix}/HitStopTime`);
  const ui = createBroughtClock(rate, `${prefix}/UiTime`);

  const fragment = SchemaModule.fragment({
    resources: {
      GameplayTime: gameplay.Time,
      HitStopTime: hitStop.Time,
      UiTime: ui.Time,
    },
  });

  const createSchedule = <S extends Schema.Any, Root>(
    Game: Schema.Game<S, Root>,
    options: MultiClockScheduleOptions<Root> = {},
  ) => {
    const pause = options.pause ?? [];
    const hitStopHold = options.hitStop ?? [];
    const gameplayConditions = [
      ...pause,
      ...hitStopHold,
      ...(options.holdGameplay ?? []),
    ];
    const hitStopConditions = [...pause, ...(options.holdHitStop ?? [])];
    const uiConditions = [...(options.holdUi ?? [])];

    const advanceGameplay = Clock.system(Game, {
      name: `${prefix}/AdvanceGameplayTime` as `${typeof prefix}/AdvanceGameplayTime`,
      resource: gameplay.Time as never,
      hold: gameplayConditions,
    });
    const advanceHitStop = Clock.system(Game, {
      name: `${prefix}/AdvanceHitStopTime` as `${typeof prefix}/AdvanceHitStopTime`,
      resource: hitStop.Time as never,
      hold: hitStopConditions,
    });
    const advanceUi = Clock.system(Game, {
      name: `${prefix}/AdvanceUiTime` as `${typeof prefix}/AdvanceUiTime`,
      resource: ui.Time as never,
      hold: uiConditions,
    });

    return (Game.Schedule as (...entries: readonly unknown[]) => unknown)(
      advanceGameplay,
      advanceHitStop,
      advanceUi,
    );
  };

  return {
    ...fragment,
    hz: gameplay.hz,
    dt: gameplay.dt,
    step: gameplay.step,
    prefix,
    gameplay,
    hitStop,
    ui,
    fragment,
    start: () => ({
      GameplayTime: gameplay.start(),
      HitStopTime: hitStop.start(),
      UiTime: ui.start(),
    }),
    createSchedule,
  };
}

// ── Zod-Validated Prefab / Level Blueprint Spawner ──────────────────────

/** Context passed to each prefab `build()` callback when spawning a level blueprint. */
export interface LevelPrefabBuildContext {
  /** 0-based entity index inside the level blueprint. */
  readonly index: number;
  /** Level blueprint identifier. */
  readonly blueprintId: string;
  /** Optional author-supplied entity key/name from the blueprint. */
  readonly entityKey?: string;
}

/** Definition of one Zod-validated prefab registered in {@link createLevelSpawner}. */
export interface LevelPrefabDefinition<
  TSchema extends z.ZodType = z.ZodType,
  TDraft = unknown,
> {
  readonly schema: TSchema;
  readonly build: (
    params: z.output<TSchema>,
    context: LevelPrefabBuildContext,
  ) => TDraft | readonly TDraft[];
}

/** Plain untrusted JSON entity entry in a declarative level blueprint. */
export interface LevelEntityBlueprint<TPrefab extends string = string> {
  readonly prefab: TPrefab;
  readonly id?: string;
  readonly params?: unknown;
}

/** Plain untrusted JSON level blueprint consumed by {@link createLevelSpawner}. */
export interface LevelBlueprint<TPrefab extends string = string> {
  readonly id: string;
  readonly entities: readonly LevelEntityBlueprint<TPrefab>[];
}

/** Validated level entity entry whose `params` passed its prefab's Zod schema. */
export interface ValidatedLevelEntity<
  TPrefabs extends Readonly<Record<string, LevelPrefabDefinition<any, any>>>,
  K extends keyof TPrefabs & string = keyof TPrefabs & string,
> {
  readonly prefab: K;
  readonly id?: string;
  readonly params: z.output<TPrefabs[K]['schema']>;
}

/** Validated level blueprint ready for deterministic spawning. */
export interface ValidatedLevelBlueprint<
  TPrefabs extends Readonly<Record<string, LevelPrefabDefinition<any, any>>>,
> {
  readonly id: string;
  readonly entities: readonly ValidatedLevelEntity<TPrefabs>[];
}

/** Structured validation failure returned by {@link LevelSpawner.parse} / {@link LevelSpawner.spawn}. */
export type LevelBlueprintError =
  | {
      readonly _tag: 'InvalidBlueprint';
      readonly message: string;
      readonly issues?: readonly z.core.$ZodIssue[];
    }
  | {
      readonly _tag: 'UnknownPrefab';
      readonly index: number;
      readonly prefab: string;
    }
  | {
      readonly _tag: 'InvalidPrefabParams';
      readonly index: number;
      readonly prefab: string;
      readonly issues: readonly z.core.$ZodIssue[];
    };

/** Structural subset of Ritmo's `CommandsApi` accepted by {@link LevelSpawner.spawn}. */
export interface LevelSpawnCommands<TDraft = any, TScope = any> {
  spawn(draft: TDraft): void;
  spawnIn?(scope: TScope, draft: TDraft): void;
}

/** Result returned by {@link LevelSpawner.spawn}. */
export interface LevelSpawnResult {
  readonly blueprintId: string;
  readonly entityCount: number;
  readonly draftCount: number;
}

/** Options for {@link createLevelSpawner}. */
export interface LevelSpawnerOptions<
  TPrefabs extends Readonly<Record<string, LevelPrefabDefinition<any, any>>>,
> {
  readonly prefabs: TPrefabs;
}

type DraftUnionOf<
  TPrefabs extends Readonly<Record<string, LevelPrefabDefinition<any, any>>>,
> = {
  [K in keyof TPrefabs]: TPrefabs[K] extends LevelPrefabDefinition<
    any,
    infer TDraft
  >
    ? TDraft
    : never;
}[keyof TPrefabs];

/** Zod-validated prefab & level blueprint spawner returned by {@link createLevelSpawner}. */
export interface LevelSpawner<
  TPrefabs extends Readonly<Record<string, LevelPrefabDefinition<any, any>>>,
> {
  /** Base Zod schema validating blueprint envelope structure. */
  readonly blueprintSchema: z.ZodType<LevelBlueprint<keyof TPrefabs & string>>;
  /** Parses and validates an untrusted JSON blueprint and every entity's prefab parameters. */
  parse(
    raw: unknown,
  ): Result.Result<ValidatedLevelBlueprint<TPrefabs>, LevelBlueprintError>;
  /**
   * Validates `blueprint` (if untrusted) and spawns all entities in deterministic
   * array order via `commands.spawnIn(scope, draft)` (when `scope` is provided)
   * or `commands.spawn(draft)`. Never half-spawns on validation failure.
   */
  spawn<TScope = never>(
    blueprint: unknown,
    commands: LevelSpawnCommands<DraftUnionOf<TPrefabs>, TScope>,
    scope?: TScope,
  ): Result.Result<LevelSpawnResult, LevelBlueprintError>;
  /**
   * Maps parsed {@link TilemapObject} entries into a {@link LevelBlueprint}
   * ready for {@link parse} or {@link spawn}.
   */
  fromTilemapObjects(
    blueprintId: string,
    objects: readonly TilemapObject[],
    mapObject?: (
      object: TilemapObject,
    ) => LevelEntityBlueprint<keyof TPrefabs & string> | null,
  ): LevelBlueprint<keyof TPrefabs & string>;
}

/**
 * Creates a Zod-validated prefab & declarative level blueprint spawner that
 * spawns entities deterministically into a Ritmo `EntityScope` (or unscoped).
 */
export function createLevelSpawner<
  const TPrefabs extends Readonly<
    Record<string, LevelPrefabDefinition<any, any>>
  >,
>(options: LevelSpawnerOptions<TPrefabs>): LevelSpawner<TPrefabs> {
  const { prefabs } = options;
  const prefabNames = Object.keys(prefabs) as Array<keyof TPrefabs & string>;
  if (prefabNames.length === 0) {
    throw new Error('createLevelSpawner requires at least one prefab.');
  }

  const prefabNameSchema = z.enum(
    prefabNames as [keyof TPrefabs & string, ...(keyof TPrefabs & string)[]],
  );

  const rawEntitySchema = z.object({
    prefab: z.string().min(1),
    id: z.string().optional(),
    params: z.unknown().optional(),
  });

  const rawEnvelopeSchema = z.object({
    id: z.string().min(1),
    entities: z.array(rawEntitySchema),
  });

  const blueprintSchema = z.object({
    id: z.string().min(1),
    entities: z.array(
      z.object({
        prefab: prefabNameSchema,
        id: z.string().optional(),
        params: z.unknown().optional(),
      }),
    ),
  }) as unknown as z.ZodType<LevelBlueprint<keyof TPrefabs & string>>;

  const parse = (
    raw: unknown,
  ): Result.Result<ValidatedLevelBlueprint<TPrefabs>, LevelBlueprintError> => {
    const env = rawEnvelopeSchema.safeParse(raw);
    if (!env.success) {
      return Result.failure({
        _tag: 'InvalidBlueprint',
        message: 'Level blueprint failed envelope validation.',
        issues: env.error.issues,
      });
    }

    const validatedEntities: ValidatedLevelEntity<TPrefabs>[] = [];
    for (let i = 0; i < env.data.entities.length; i++) {
      const entry = env.data.entities[i]!;
      if (!Object.prototype.hasOwnProperty.call(prefabs, entry.prefab)) {
        return Result.failure({
          _tag: 'UnknownPrefab',
          index: i,
          prefab: entry.prefab,
        });
      }
      const key = entry.prefab as keyof TPrefabs & string;
      const prefabDef = prefabs[key]!;
      const parsedParams = prefabDef.schema.safeParse(entry.params ?? {});
      if (!parsedParams.success) {
        return Result.failure({
          _tag: 'InvalidPrefabParams',
          index: i,
          prefab: key,
          issues: parsedParams.error.issues,
        });
      }
      validatedEntities.push({
        prefab: key,
        ...(entry.id !== undefined ? { id: entry.id } : {}),
        params: parsedParams.data,
      });
    }

    return Result.success({
      id: env.data.id,
      entities: validatedEntities,
    });
  };

  const spawn = <TScope = never>(
    blueprint: unknown,
    commands: LevelSpawnCommands<DraftUnionOf<TPrefabs>, TScope>,
    scope?: TScope,
  ): Result.Result<LevelSpawnResult, LevelBlueprintError> => {
    const parsed = parse(blueprint);
    if (!parsed.ok) {
      return parsed;
    }

    if (scope !== undefined && typeof commands.spawnIn !== 'function') {
      throw new TypeError(
        'LevelSpawner.spawn: a `scope` was provided, but `commands.spawnIn` is not a function. Pass a Ritmo CommandsApi with `spawnIn` enabled or omit `scope`.',
      );
    }

    const validated = parsed.value;
    let draftCount = 0;
    for (let i = 0; i < validated.entities.length; i++) {
      const entry = validated.entities[i]!;
      const prefabDef = prefabs[entry.prefab]!;
      const built = prefabDef.build(entry.params, {
        index: i,
        blueprintId: validated.id,
        ...(entry.id !== undefined ? { entityKey: entry.id } : {}),
      });
      const drafts = Array.isArray(built)
        ? (built as readonly DraftUnionOf<TPrefabs>[])
        : [built as DraftUnionOf<TPrefabs>];

      for (let d = 0; d < drafts.length; d++) {
        const draft = drafts[d]!;
        if (scope !== undefined) {
          commands.spawnIn!(scope, draft);
        } else {
          commands.spawn(draft);
        }
        draftCount += 1;
      }
    }

    return Result.success({
      blueprintId: validated.id,
      entityCount: validated.entities.length,
      draftCount,
    });
  };

  const fromTilemapObjects = (
    blueprintId: string,
    objects: readonly TilemapObject[],
    mapObject?: (
      object: TilemapObject,
    ) => LevelEntityBlueprint<keyof TPrefabs & string> | null,
  ): LevelBlueprint<keyof TPrefabs & string> => {
    const entities: LevelEntityBlueprint<keyof TPrefabs & string>[] = [];
    for (let i = 0; i < objects.length; i++) {
      const obj = objects[i]!;
      if (mapObject !== undefined) {
        const mapped = mapObject(obj);
        if (mapped !== null) {
          entities.push(mapped);
        }
        continue;
      }
      const candidatePrefab = obj.type || obj.name;
      if (
        candidatePrefab.length > 0 &&
        Object.prototype.hasOwnProperty.call(prefabs, candidatePrefab)
      ) {
        entities.push({
          prefab: candidatePrefab as keyof TPrefabs & string,
          id: obj.name || `obj-${obj.id}`,
          params: {
            x: obj.x,
            y: obj.y,
            width: obj.width,
            height: obj.height,
            rotation: obj.rotation,
            ...obj.properties,
          },
        });
      }
    }
    return { id: blueprintId, entities };
  };

  return {
    blueprintSchema,
    parse,
    spawn,
    fromTilemapObjects,
  };
}

// ── Deterministic Seeded Value Noise (2D & 3D) ──────────────────────────

function hash2Int(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393);
  h = (h + Math.imul(iy | 0, 668265263)) | 0;
  h = (h ^ Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function hash3Int(ix: number, iy: number, iz: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393);
  h = (h + Math.imul(iy | 0, 668265263)) | 0;
  h = (h + Math.imul(iz | 0, 2147483647)) | 0;
  h = (h ^ Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function quinticFade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerpScalar(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Deterministic seeded 2D smooth value noise in `[0, 1]` using exact 32-bit
 * integer hashing (`Math.imul`) and C2 quintic interpolation.
 */
export function valueNoise2D(
  x: number,
  y: number,
  seed: number = 0,
): number {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return 0;
  }
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = x0 + 1;
  const y1 = y0 + 1;

  const u = quinticFade(x - x0);
  const v = quinticFade(y - y0);

  const n00 = hash2Int(x0, y0, seed);
  const n10 = hash2Int(x1, y0, seed);
  const n01 = hash2Int(x0, y1, seed);
  const n11 = hash2Int(x1, y1, seed);

  const nx0 = lerpScalar(n00, n10, u);
  const nx1 = lerpScalar(n01, n11, u);
  return lerpScalar(nx0, nx1, v);
}

/**
 * Deterministic seeded 3D smooth value noise in `[0, 1]` using exact 32-bit
 * integer hashing (`Math.imul`) and C2 quintic interpolation.
 */
export function valueNoise3D(
  x: number,
  y: number,
  z: number,
  seed: number = 0,
): number {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return 0;
  }
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const z0 = Math.floor(z);
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const z1 = z0 + 1;

  const u = quinticFade(x - x0);
  const v = quinticFade(y - y0);
  const w = quinticFade(z - z0);

  const c000 = hash3Int(x0, y0, z0, seed);
  const c100 = hash3Int(x1, y0, z0, seed);
  const c010 = hash3Int(x0, y1, z0, seed);
  const c110 = hash3Int(x1, y1, z0, seed);
  const c001 = hash3Int(x0, y0, z1, seed);
  const c101 = hash3Int(x1, y0, z1, seed);
  const c011 = hash3Int(x0, y1, z1, seed);
  const c111 = hash3Int(x1, y1, z1, seed);

  const x00 = lerpScalar(c000, c100, u);
  const x10 = lerpScalar(c010, c110, u);
  const x01 = lerpScalar(c001, c101, u);
  const x11 = lerpScalar(c011, c111, u);

  const y0v = lerpScalar(x00, x10, v);
  const y1v = lerpScalar(x01, x11, v);
  return lerpScalar(y0v, y1v, w);
}

/** Options for fractal Brownian motion noise helpers ({@link fbm2D}, {@link fbm3D}). */
export interface FbmOptions {
  /** Number of octaves (defaults to `4`). */
  readonly octaves?: number;
  /** Frequency multiplier per octave (defaults to `2`). */
  readonly lacunarity?: number;
  /** Amplitude multiplier per octave (defaults to `0.5`). */
  readonly gain?: number;
}

/** Multi-octave deterministic 2D fractal Brownian motion value noise in `[0, 1]`. */
export function fbm2D(
  x: number,
  y: number,
  seed: number = 0,
  options: FbmOptions = {},
): number {
  const octaves =
    options.octaves !== undefined && Number.isFinite(options.octaves)
      ? Math.max(1, Math.floor(options.octaves))
      : 4;
  const lacunarity =
    options.lacunarity !== undefined && Number.isFinite(options.lacunarity)
      ? options.lacunarity
      : 2;
  const gain =
    options.gain !== undefined && Number.isFinite(options.gain)
      ? options.gain
      : 0.5;

  let freq = 1;
  let amp = 1;
  let total = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    total += valueNoise2D(x * freq, y * freq, (seed + Math.imul(i, 1013904223)) | 0) * amp;
    norm += amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return norm > 0 ? total / norm : 0;
}

/** Multi-octave deterministic 3D fractal Brownian motion value noise in `[0, 1]`. */
export function fbm3D(
  x: number,
  y: number,
  z: number,
  seed: number = 0,
  options: FbmOptions = {},
): number {
  const octaves =
    options.octaves !== undefined && Number.isFinite(options.octaves)
      ? Math.max(1, Math.floor(options.octaves))
      : 4;
  const lacunarity =
    options.lacunarity !== undefined && Number.isFinite(options.lacunarity)
      ? options.lacunarity
      : 2;
  const gain =
    options.gain !== undefined && Number.isFinite(options.gain)
      ? options.gain
      : 0.5;

  let freq = 1;
  let amp = 1;
  let total = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    total +=
      valueNoise3D(
        x * freq,
        y * freq,
        z * freq,
        (seed + Math.imul(i, 1013904223)) | 0,
      ) * amp;
    norm += amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return norm > 0 ? total / norm : 0;
}

// ── Deterministic 2D & 3D Steering Behaviors ────────────────────────────

function isVec3(value: Vec2Like | Vec3Like): value is Vec3Like {
  return 'z' in value && typeof value.z === 'number';
}

/**
 * Computes a deterministic 2D or 3D seek steering vector accelerating toward `target`.
 */
export function steerSeek(
  position: Vec3Like,
  velocity: Vec3Like,
  target: Vec3Like,
  maxSpeed: number,
  maxForce?: number,
): Vec3Like;
export function steerSeek(
  position: Vec2Like,
  velocity: Vec2Like,
  target: Vec2Like,
  maxSpeed: number,
  maxForce?: number,
): Vec2Like;
export function steerSeek(
  position: Vec2Like | Vec3Like,
  velocity: Vec2Like | Vec3Like,
  target: Vec2Like | Vec3Like,
  maxSpeed: number,
  maxForce?: number,
): Vec2Like | Vec3Like {
  if (isVec3(position) && isVec3(velocity) && isVec3(target)) {
    const dir = vec3NormalizeOr(vec3Sub(target, position), VEC3_ZERO);
    const desired = vec3Scale(dir, Math.max(0, maxSpeed));
    const steer = vec3Sub(desired, velocity);
    return maxForce !== undefined ? vec3ClampLength(steer, maxForce) : steer;
  }
  const dir = Vec2.normalizeOr(Vec2.subtract(target, position), Vec2.zero);
  const desired = Vec2.scale(dir, Math.max(0, maxSpeed));
  const steer = Vec2.subtract(desired, velocity);
  return maxForce !== undefined ? Vec2.clampLength(steer, maxForce) : steer;
}

/**
 * Computes a deterministic 2D or 3D arrive steering vector decelerating smoothly
 * within `slowingRadius` of `target`.
 */
export function steerArrive(
  position: Vec3Like,
  velocity: Vec3Like,
  target: Vec3Like,
  maxSpeed: number,
  slowingRadius: number,
  maxForce?: number,
): Vec3Like;
export function steerArrive(
  position: Vec2Like,
  velocity: Vec2Like,
  target: Vec2Like,
  maxSpeed: number,
  slowingRadius: number,
  maxForce?: number,
): Vec2Like;
export function steerArrive(
  position: Vec2Like | Vec3Like,
  velocity: Vec2Like | Vec3Like,
  target: Vec2Like | Vec3Like,
  maxSpeed: number,
  slowingRadius: number,
  maxForce?: number,
): Vec2Like | Vec3Like {
  const cappedMaxSpeed = Math.max(0, maxSpeed);
  if (isVec3(position) && isVec3(velocity) && isVec3(target)) {
    const offset = vec3Sub(target, position);
    const dist = vec3Length(offset);
    let desired: Vec3Like = VEC3_ZERO;
    if (dist > 1e-9) {
      const speed =
        slowingRadius > 0 && dist < slowingRadius
          ? cappedMaxSpeed * (dist / slowingRadius)
          : cappedMaxSpeed;
      desired = vec3Scale(offset, speed / dist);
    }
    const steer = vec3Sub(desired, velocity);
    return maxForce !== undefined ? vec3ClampLength(steer, maxForce) : steer;
  }
  const offset = Vec2.subtract(target, position);
  const dist = Vec2.length(offset);
  let desired: Vec2Like = Vec2.zero;
  if (dist > 1e-9) {
    const speed =
      slowingRadius > 0 && dist < slowingRadius
        ? cappedMaxSpeed * (dist / slowingRadius)
        : cappedMaxSpeed;
    desired = Vec2.scale(offset, speed / dist);
  }
  const steer = Vec2.subtract(desired, velocity);
  return maxForce !== undefined ? Vec2.clampLength(steer, maxForce) : steer;
}

/**
 * Computes a deterministic 2D or 3D flee steering vector away from `threat`.
 * Returns zero when `panicRadius` is provided and distance >= `panicRadius`.
 */
export function steerFlee(
  position: Vec3Like,
  velocity: Vec3Like,
  threat: Vec3Like,
  maxSpeed: number,
  panicRadius?: number,
  maxForce?: number,
): Vec3Like;
export function steerFlee(
  position: Vec2Like,
  velocity: Vec2Like,
  threat: Vec2Like,
  maxSpeed: number,
  panicRadius?: number,
  maxForce?: number,
): Vec2Like;
export function steerFlee(
  position: Vec2Like | Vec3Like,
  velocity: Vec2Like | Vec3Like,
  threat: Vec2Like | Vec3Like,
  maxSpeed: number,
  panicRadius?: number,
  maxForce?: number,
): Vec2Like | Vec3Like {
  const cappedMaxSpeed = Math.max(0, maxSpeed);
  if (isVec3(position) && isVec3(velocity) && isVec3(threat)) {
    const offset = vec3Sub(position, threat);
    const dist = vec3Length(offset);
    if (panicRadius !== undefined && dist >= panicRadius) {
      return VEC3_ZERO;
    }
    const dir = vec3NormalizeOr(offset, VEC3_ZERO);
    const desired = vec3Scale(dir, cappedMaxSpeed);
    const steer = vec3Sub(desired, velocity);
    return maxForce !== undefined ? vec3ClampLength(steer, maxForce) : steer;
  }
  const offset = Vec2.subtract(position, threat);
  const dist = Vec2.length(offset);
  if (panicRadius !== undefined && dist >= panicRadius) {
    return Vec2.zero;
  }
  const dir = Vec2.normalizeOr(offset, Vec2.zero);
  const desired = Vec2.scale(dir, cappedMaxSpeed);
  const steer = Vec2.subtract(desired, velocity);
  return maxForce !== undefined ? Vec2.clampLength(steer, maxForce) : steer;
}

/**
 * Computes a deterministic 2D or 3D separation steering vector pushing away from
 * all neighbors strictly closer than `desiredSeparation`.
 *
 * Pass `neighbors` in deterministic order (e.g. `eachById` or sorted spatial hash
 * results) to guarantee bit-identical floating-point summation.
 */
export function steerSeparate(
  position: Vec3Like,
  neighbors: readonly Vec3Like[],
  desiredSeparation: number,
  maxForce?: number,
): Vec3Like;
export function steerSeparate(
  position: Vec2Like,
  neighbors: readonly Vec2Like[],
  desiredSeparation: number,
  maxForce?: number,
): Vec2Like;
export function steerSeparate(
  position: Vec2Like | Vec3Like,
  neighbors: readonly (Vec2Like | Vec3Like)[],
  desiredSeparation: number,
  maxForce?: number,
): Vec2Like | Vec3Like {
  if (!(desiredSeparation > 0)) {
    return isVec3(position) ? VEC3_ZERO : Vec2.zero;
  }

  if (isVec3(position)) {
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    let count = 0;
    for (let i = 0; i < neighbors.length; i++) {
      const other = neighbors[i] as Vec3Like;
      const diff = vec3Sub(position, other);
      const dist = vec3Length(diff);
      if (dist > 1e-9 && dist < desiredSeparation) {
        const inv = 1 / (dist * dist);
        sumX += diff.x * inv;
        sumY += diff.y * inv;
        sumZ += diff.z * inv;
        count += 1;
      }
    }
    if (count === 0) {
      return VEC3_ZERO;
    }
    const avg: Vec3Like = {
      x: sumX / count,
      y: sumY / count,
      z: sumZ / count,
    };
    return maxForce !== undefined ? vec3ClampLength(avg, maxForce) : avg;
  }

  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (let i = 0; i < neighbors.length; i++) {
    const other = neighbors[i] as Vec2Like;
    const diff = Vec2.subtract(position, other);
    const dist = Vec2.length(diff);
    if (dist > 1e-9 && dist < desiredSeparation) {
      const inv = 1 / (dist * dist);
      sumX += diff.x * inv;
      sumY += diff.y * inv;
      count += 1;
    }
  }
  if (count === 0) {
    return Vec2.zero;
  }
  const avg: Vec2Like = { x: sumX / count, y: sumY / count };
  return maxForce !== undefined ? Vec2.clampLength(avg, maxForce) : avg;
}

// ── Unified Host Event Consumer (Single-Player + Rollback Netcode) ──────

/**
 * Unified host-side event consumer abstracting single-player `Events.reader`
 * and `@typeonce/ritmo-netcode` `session.events().confirmed()` / `predicted()`.
 */
export interface HostEventConsumer<Value> {
  /** Underlying source mode (`'runtime'` for single-player, `'netcode'` for sessions). */
  readonly source: 'runtime' | 'netcode';
  /** Drains all newly available event records since the previous call. */
  take(): readonly Events.EventRecord<Value>[];
  /** Drains all newly available event records and invokes `handler(value, record)`. Returns count handled. */
  drain(
    handler: (value: Value, record: Events.EventRecord<Value>) => void,
  ): number;
  /** Returns predicted ticks withdrawn by rollback/resync (`[]` in single-player or confirmed-only mode). */
  takeWithdrawn(): readonly Netcode.Withdrawn[];
  /** Returns the next lost-events report (`undefined` when none). */
  lost(): Events.EventsLost<string> | undefined;
  /** Releases the underlying reader when backed by `Events.reader`. */
  close(): void;
}

/** Input accepted by {@link createHostEventConsumer}. */
export type HostEventConsumerInput<
  S extends Schema.Any,
  D extends Schema.EventDescriptor<S>,
> =
  | {
      readonly runtime: Runtime<S, any, any, any, any>;
      readonly descriptor: D;
    }
  | {
      readonly session: Pick<
        Netcode.Session<any, any, S, any, any, any, any>,
        'events'
      >;
      readonly descriptor: D;
      /**
       * Which netcode event stream to consume:
       * - `'confirmed'` (default): fires strictly once per confirmed tick (ideal for audio & score).
       * - `'predicted'`: fires immediately on predicted ticks (pair with `takeWithdrawn()` for cancelable VFX).
       */
      readonly mode?: 'confirmed' | 'predicted';
    };

function isEventReader<Value>(
  value: unknown,
): value is Events.EventReader<Value> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<Events.EventReader<Value>>).take === 'function' &&
    typeof (value as Partial<Events.EventReader<Value>>).close === 'function'
  );
}

function isNetcodeEventStreams<Value>(
  value: unknown,
): value is Netcode.EventStreams<Value> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<Netcode.EventStreams<Value>>).confirmed ===
      'function' &&
    typeof (value as Partial<Netcode.EventStreams<Value>>).predicted ===
      'function' &&
    typeof (value as Partial<Netcode.EventStreams<Value>>).withdrawn ===
      'function'
  );
}

/**
 * Creates a unified host-side event consumer over EITHER:
 * - Single-player `{ runtime, descriptor }` (or a pre-created `Events.reader(...)`), OR
 * - Networked `{ session, descriptor, mode? }` (or a pre-created `session.events(...)`),
 *   defaulting to `confirmed()` so host audio/VFX/score side effects never duplicate on rollback.
 */
export function createHostEventConsumer<Value>(
  reader: Events.EventReader<Value>,
): HostEventConsumer<Value>;
export function createHostEventConsumer<Value>(
  streams: Netcode.EventStreams<Value>,
  mode?: 'confirmed' | 'predicted',
): HostEventConsumer<Value>;
export function createHostEventConsumer<
  S extends Schema.Any,
  D extends Schema.EventDescriptor<S>,
>(input: {
  readonly runtime: Runtime<S, any, any, any, any>;
  readonly descriptor: D;
}): HostEventConsumer<ReadonlyValue<Descriptor.Value<D>>>;
export function createHostEventConsumer<
  D extends Descriptor<'event', string, any>,
>(input: {
  readonly session: {
    readonly events: (
      descriptor: D,
    ) => Netcode.EventStreams<ReadonlyValue<Descriptor.Value<D>>>;
  };
  readonly descriptor: D;
  readonly mode?: 'confirmed' | 'predicted';
}): HostEventConsumer<ReadonlyValue<Descriptor.Value<D>>>;
export function createHostEventConsumer<
  S extends Schema.Any,
  D extends Schema.EventDescriptor<S>,
>(
  input: HostEventConsumerInput<S, D>,
): HostEventConsumer<ReadonlyValue<Descriptor.Value<D>>>;
export function createHostEventConsumer(
  input:
    | Events.EventReader<any>
    | Netcode.EventStreams<any>
    | HostEventConsumerInput<any, any>
    | {
        readonly session: {
          readonly events: (descriptor: any) => Netcode.EventStreams<any>;
        };
        readonly descriptor: any;
        readonly mode?: 'confirmed' | 'predicted';
      },
  streamMode: 'confirmed' | 'predicted' = 'confirmed',
): HostEventConsumer<any> {
  if (isEventReader(input)) {
    return wrapRuntimeReader(input);
  }
  if (isNetcodeEventStreams(input)) {
    return wrapNetcodeStreams(input, streamMode);
  }
  if ('runtime' in input) {
    return wrapRuntimeReader(Events.reader(input.runtime, input.descriptor));
  }
  if ('session' in input) {
    const streams = input.session.events(input.descriptor);
    return wrapNetcodeStreams(streams, input.mode ?? 'confirmed');
  }
  throw new TypeError(
    'createHostEventConsumer expected an EventReader, Netcode.EventStreams, { runtime, descriptor }, or { session, descriptor }.',
  );
}

function wrapRuntimeReader<Value>(
  reader: Events.EventReader<Value>,
): HostEventConsumer<Value> {
  return {
    source: 'runtime',
    take(): readonly Events.EventRecord<Value>[] {
      return reader.take();
    },
    drain(handler): number {
      const records = reader.take();
      for (let i = 0; i < records.length; i++) {
        const rec = records[i]!;
        handler(rec.value, rec);
      }
      return records.length;
    },
    takeWithdrawn(): readonly Netcode.Withdrawn[] {
      return [];
    },
    lost(): Events.EventsLost<string> | undefined {
      return reader.lost();
    },
    close(): void {
      reader.close();
    },
  };
}

function wrapNetcodeStreams<Value>(
  streams: Netcode.EventStreams<Value>,
  mode: 'confirmed' | 'predicted',
): HostEventConsumer<Value> {
  let closed = false;
  return {
    source: 'netcode',
    take(): readonly Events.EventRecord<Value>[] {
      if (closed) {
        return [];
      }
      return mode === 'predicted' ? streams.predicted() : streams.confirmed();
    },
    drain(handler): number {
      const records = this.take();
      for (let i = 0; i < records.length; i++) {
        const rec = records[i]!;
        handler(rec.value, rec);
      }
      return records.length;
    },
    takeWithdrawn(): readonly Netcode.Withdrawn[] {
      if (closed || mode !== 'predicted') {
        return [];
      }
      return streams.withdrawn();
    },
    lost(): Events.EventsLost<string> | undefined {
      if (closed) {
        return undefined;
      }
      return streams.lost();
    },
    close(): void {
      closed = true;
    },
  };
}
