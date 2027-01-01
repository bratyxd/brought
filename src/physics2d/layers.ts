/**
 * Typed named collision layers mapped cleanly onto Rapier's 32-bit
 * `InteractionGroups` (`((membership << 16) | filter) >>> 0`).
 *
 * 100% pure TypeScript with zero DOM or WASM runtime dependencies.
 */

/** Maximum number of distinct layers supported by Rapier's 16-bit group masks. */
export const MAX_COLLISION_LAYERS = 16;

/** Full 16-bit Rapier interaction mask matching all 16 bits. */
export const FULL_COLLISION_MASK = 0xffff;

/**
 * Layer selector accepted by {@link CollisionLayers.mask} and
 * {@link CollisionLayers.group}.
 */
export type CollisionLayerInput<Layer extends string> =
  | Layer
  | readonly Layer[]
  | 'all'
  | 'none';

/**
 * Typed helper object returned by {@link defineCollisionLayers}.
 */
export interface CollisionLayers<Layer extends string> {
  /** Defined layer names in declaration order (bit index `0..15`). */
  readonly names: readonly Layer[];
  /** Individual 16-bit bitmask (`1 << index`) per named layer. */
  readonly bits: Readonly<Record<Layer, number>>;
  /** Bitmask combining every layer defined in {@link names}. */
  readonly allMask: number;
  /** Full 16-bit Rapier mask (`0xffff`). */
  readonly fullMask: 0xffff;
  /**
   * Resolves a layer name, array of layer names, `'all'` (`0xffff`), or
   * `'none'` (`0`) into a 16-bit unsigned mask.
   */
  readonly mask: (layers: CollisionLayerInput<Layer>) => number;
  /**
   * Builds a 32-bit unsigned Rapier `InteractionGroups` integer:
   * - Upper 16 bits: `membership`
   * - Lower 16 bits: `filter` (defaults to `'all'`, i.e. `0xffff`)
   *
   * Two colliders with groups `a` and `b` interact iff:
   * `((a >>> 16) & (b & 0xffff)) !== 0 && ((b >>> 16) & (a & 0xffff)) !== 0`.
   */
  readonly group: (
    membership: CollisionLayerInput<Layer>,
    filter?: CollisionLayerInput<Layer>,
  ) => number;
  /** Extracts the 16-bit membership mask from a 32-bit `InteractionGroups`. */
  readonly membershipOf: (groups: number) => number;
  /** Extracts the 16-bit filter mask from a 32-bit `InteractionGroups`. */
  readonly filterOf: (groups: number) => number;
  /** Returns `true` if two 32-bit `InteractionGroups` values can interact in Rapier. */
  readonly interacts: (a: number, b: number) => boolean;
}

/**
 * Defines up to 16 named collision layers and returns typed helpers that build
 * unsigned 32-bit Rapier `InteractionGroups` bitmasks without manual bit-shifting.
 *
 * @example
 * ```ts
 * const layers = defineCollisionLayers(['world', 'player', 'enemy', 'pickup']);
 * const playerGroups = layers.group('player', ['world', 'enemy', 'pickup']);
 * const enemyGroups = layers.group('enemy', ['world', 'player']);
 * ```
 */
export function defineCollisionLayers<
  const Layers extends readonly [string, ...string[]],
>(names: Layers): CollisionLayers<Layers[number]> {
  type Layer = Layers[number];

  if (!Array.isArray(names) || names.length === 0) {
    throw new RangeError(
      'defineCollisionLayers requires at least 1 layer name (up to 16).',
    );
  }
  if (names.length > MAX_COLLISION_LAYERS) {
    throw new RangeError(
      `defineCollisionLayers supports at most ${MAX_COLLISION_LAYERS} layers (Rapier uses 16-bit masks), received ${names.length}.`,
    );
  }

  const bitsRecord: Record<string, number> = Object.create(null) as Record<
    string,
    number
  >;
  const frozenNames: Layer[] = [];
  let allMask = 0;

  for (let i = 0; i < names.length; i++) {
    const rawName = names[i]!;
    if (typeof rawName !== 'string' || rawName.trim().length === 0) {
      throw new Error(
        `defineCollisionLayers layer at index ${i} must be a non-empty string.`,
      );
    }
    if (rawName === 'all' || rawName === 'none') {
      throw new Error(
        `defineCollisionLayers layer name "${rawName}" is reserved.`,
      );
    }
    if (rawName in bitsRecord) {
      throw new Error(
        `defineCollisionLayers received duplicate layer name "${rawName}".`,
      );
    }
    const bit = 1 << i;
    bitsRecord[rawName] = bit;
    allMask |= bit;
    frozenNames.push(rawName as Layer);
  }

  const bits = Object.freeze({ ...bitsRecord }) as Readonly<
    Record<Layer, number>
  >;
  const readonlyNames = Object.freeze(frozenNames) as readonly Layer[];

  const resolveSingleLayer = (name: string): number => {
    const bit = bitsRecord[name];
    if (bit === undefined) {
      throw new Error(
        `Unknown collision layer "${name}". Defined layers: ${readonlyNames.join(', ')}.`,
      );
    }
    return bit;
  };

  const mask = (layers: CollisionLayerInput<Layer>): number => {
    if (layers === 'all') {
      return FULL_COLLISION_MASK;
    }
    if (layers === 'none') {
      return 0;
    }
    if (typeof layers === 'string') {
      return resolveSingleLayer(layers);
    }
    let combined = 0;
    for (let i = 0; i < layers.length; i++) {
      combined |= resolveSingleLayer(layers[i]!);
    }
    return combined & FULL_COLLISION_MASK;
  };

  const group = (
    membership: CollisionLayerInput<Layer>,
    filter: CollisionLayerInput<Layer> = 'all',
  ): number => {
    const m = mask(membership) & FULL_COLLISION_MASK;
    const f = mask(filter) & FULL_COLLISION_MASK;
    return ((m << 16) | f) >>> 0;
  };

  const membershipOf = (groups: number): number =>
    (groups >>> 16) & FULL_COLLISION_MASK;

  const filterOf = (groups: number): number => groups & FULL_COLLISION_MASK;

  const interacts = (a: number, b: number): boolean =>
    (membershipOf(a) & filterOf(b)) !== 0 &&
    (membershipOf(b) & filterOf(a)) !== 0;

  return Object.freeze({
    names: readonlyNames,
    bits,
    allMask,
    fullMask: FULL_COLLISION_MASK as 0xffff,
    mask,
    group,
    membershipOf,
    filterOf,
    interacts,
  });
}
