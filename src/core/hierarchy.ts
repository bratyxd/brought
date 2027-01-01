import type { Descriptor } from '@typeonce/ritmo/Descriptor';
import type { Condition } from '@typeonce/ritmo/Machine';
import * as Ops from '@typeonce/ritmo/Ops';
import type { Relation } from '@typeonce/ritmo/Relation';
import type { Schema } from '@typeonce/ritmo/Schema';
import * as Angle from '@typeonce/ritmo-math/Angle';

import type {
  Transform2DData,
  Transform3DData,
  Vec2Like,
  Vec3Like,
} from '../shared/types';
import {
  quatMultiply,
  quatNormalize,
  vec3Add,
  vec3RotateByQuat,
} from './math3d';

type Transform2DDescriptor<S extends Schema.Any> =
  Schema.ComponentDescriptor<S> &
    Descriptor<'component', string, Transform2DData>;

type Transform3DDescriptor<S extends Schema.Any> =
  Schema.ComponentDescriptor<S> &
    Descriptor<'component', string, Transform3DData>;

// ── Pure 2D / 3D Transform Composition & Point Projection ───────────────

/**
 * Transforms a local 2D point into parent/world space using `transform`
 * (scale -> rotate via `Ops.cos`/`Ops.sin` -> translate).
 */
export function transform2DPoint(
  transform: Transform2DData,
  localPoint: Vec2Like,
): Vec2Like {
  const sx = localPoint.x * transform.scaleX;
  const sy = localPoint.y * transform.scaleY;
  const c = Ops.cos(transform.rotation);
  const s = Ops.sin(transform.rotation);
  return {
    x: transform.x + sx * c - sy * s,
    y: transform.y + sx * s + sy * c,
  };
}

/**
 * Composes a `parent` world 2D transform with a child's `local` 2D transform
 * deterministically (scale -> rotate -> translate).
 */
export function transform2DCompose(
  parent: Transform2DData,
  local: Transform2DData,
): Transform2DData {
  const worldPos = transform2DPoint(parent, { x: local.x, y: local.y });
  return {
    x: worldPos.x,
    y: worldPos.y,
    rotation: Angle.wrap(parent.rotation + local.rotation),
    scaleX: parent.scaleX * local.scaleX,
    scaleY: parent.scaleY * local.scaleY,
  };
}

/**
 * Transforms a local 3D point into parent/world space using `transform`
 * (scale -> quaternion rotate -> translate).
 */
export function transform3DPoint(
  transform: Transform3DData,
  localPoint: Vec3Like,
): Vec3Like {
  const scaled: Vec3Like = {
    x: localPoint.x * transform.scale.x,
    y: localPoint.y * transform.scale.y,
    z: localPoint.z * transform.scale.z,
  };
  return vec3Add(
    transform.position,
    vec3RotateByQuat(scaled, transform.rotation),
  );
}

/**
 * Composes a `parent` world 3D transform with a child's `local` 3D transform
 * deterministically (scale -> quaternion rotate -> translate).
 */
export function transform3DCompose(
  parent: Transform3DData,
  local: Transform3DData,
): Transform3DData {
  return {
    position: transform3DPoint(parent, local.position),
    rotation: quatNormalize(quatMultiply(parent.rotation, local.rotation)),
    scale: {
      x: parent.scale.x * local.scale.x,
      y: parent.scale.y * local.scale.y,
      z: parent.scale.z * local.scale.z,
    },
  };
}

// ── Topological Hierarchy Transform Propagation ─────────────────────────

function resolveHierarchyTransforms<T>(
  orderedIds: readonly number[],
  localById: ReadonlyMap<number, T>,
  parentById: ReadonlyMap<number, number>,
  compose: (parent: T, local: T) => T,
): Map<number, T> {
  const worldById = new Map<number, T>();

  for (let i = 0; i < orderedIds.length; i++) {
    const startId = orderedIds[i]!;
    if (worldById.has(startId)) {
      continue;
    }

    // Walk iteratively up the ancestor chain until we hit a resolved node,
    // a root (no parent in localById), or a defensive cycle guard.
    const chain: number[] = [];
    const seen = new Set<number>();
    let cursor: number | undefined = startId;

    while (
      cursor !== undefined &&
      !worldById.has(cursor) &&
      !seen.has(cursor) &&
      localById.has(cursor)
    ) {
      seen.add(cursor);
      chain.push(cursor);
      const nextParent = parentById.get(cursor);
      if (nextParent === undefined || !localById.has(nextParent)) {
        break;
      }
      cursor = nextParent;
    }

    // Resolve top-down from highest unresolved ancestor back to startId.
    for (let j = chain.length - 1; j >= 0; j--) {
      const nodeId = chain[j]!;
      const local = localById.get(nodeId)!;
      const parentId = parentById.get(nodeId);
      const parentWorld =
        parentId !== undefined ? worldById.get(parentId) : undefined;
      worldById.set(
        nodeId,
        parentWorld !== undefined ? compose(parentWorld, local) : local,
      );
    }
  }

  return worldById;
}

/** Options for {@link createTransformHierarchy2DSystem}. */
export interface TransformHierarchy2DOptions<
  S extends Schema.Any,
  Local extends Transform2DDescriptor<S>,
  World extends Transform2DDescriptor<S>,
  HierarchyRel extends Schema.RelationDescriptor<S> & Relation.Hierarchy,
  When extends readonly Condition[] = readonly [],
  Name extends string = string,
> {
  /** Unique Ritmo system name (e.g. `'Game/PropagateTransforms2D'`). */
  readonly name: Name;
  /** Local-space 2D transform component (read). */
  readonly local: Local;
  /** World-space 2D transform component (written). */
  readonly world: World;
  /** `Descriptor.Hierarchy(...).relation` edge pointing child -> parent. */
  readonly hierarchy: HierarchyRel;
  /** Optional run conditions (e.g. pause gates). */
  readonly when?: When;
}

/**
 * Builds a deterministic headless Ritmo system propagating `local` 2D
 * transforms down a `Descriptor.Hierarchy` into `world` transforms in
 * topological `eachById` order with zero module-level state.
 */
export function createTransformHierarchy2DSystem<
  S extends Schema.Any,
  Root,
  const Local extends Transform2DDescriptor<S>,
  const World extends Transform2DDescriptor<S>,
  const HierarchyRel extends Schema.RelationDescriptor<S> & Relation.Hierarchy,
  const When extends readonly Condition<Root>[] = readonly [],
  const Name extends string = string,
>(
  Game: Schema.Game<S, Root>,
  options: TransformHierarchy2DOptions<S, Local, World, HierarchyRel, When, Name>,
) {
  const nodesQuery = Game.Query({
    selection: {
      local: Game.Query.read(options.local),
      world: Game.Query.write(options.world as never),
      parent: Game.Query.optionalRelation(options.hierarchy),
    },
  });

  return Game.System(
    options.name,
    {
      queries: { nodes: nodesQuery },
      when: (options.when ?? []) as When,
    },
    ({ queries }) => {
      const orderedIds: number[] = [];
      const localById = new Map<number, Transform2DData>();
      const parentById = new Map<number, number>();

      queries.nodes.eachById((batch, i) => {
        const id = batch.entities[i] as unknown as number;
        orderedIds.push(id);
        localById.set(id, batch.local[i] as Transform2DData);
        const parentId = batch.parent[i] as unknown as number | undefined;
        if (parentId !== undefined) {
          parentById.set(id, parentId);
        }
      });

      const worldById = resolveHierarchyTransforms(
        orderedIds,
        localById,
        parentById,
        transform2DCompose,
      );

      queries.nodes.eachById((batch, i) => {
        const id = batch.entities[i] as unknown as number;
        const resolved = worldById.get(id);
        if (resolved !== undefined) {
          (batch.world as Transform2DData[])[i] = resolved;
        }
      });
    },
  );
}

/** Options for {@link createTransformHierarchy3DSystem}. */
export interface TransformHierarchy3DOptions<
  S extends Schema.Any,
  Local extends Transform3DDescriptor<S>,
  World extends Transform3DDescriptor<S>,
  HierarchyRel extends Schema.RelationDescriptor<S> & Relation.Hierarchy,
  When extends readonly Condition[] = readonly [],
  Name extends string = string,
> {
  /** Unique Ritmo system name (e.g. `'Game/PropagateTransforms3D'`). */
  readonly name: Name;
  /** Local-space 3D transform component (read). */
  readonly local: Local;
  /** World-space 3D transform component (written). */
  readonly world: World;
  /** `Descriptor.Hierarchy(...).relation` edge pointing child -> parent. */
  readonly hierarchy: HierarchyRel;
  /** Optional run conditions (e.g. pause gates). */
  readonly when?: When;
}

/**
 * Builds a deterministic headless Ritmo system propagating `local` 3D
 * quaternion transforms down a `Descriptor.Hierarchy` into `world` transforms
 * in topological `eachById` order with zero module-level state.
 */
export function createTransformHierarchy3DSystem<
  S extends Schema.Any,
  Root,
  const Local extends Transform3DDescriptor<S>,
  const World extends Transform3DDescriptor<S>,
  const HierarchyRel extends Schema.RelationDescriptor<S> & Relation.Hierarchy,
  const When extends readonly Condition<Root>[] = readonly [],
  const Name extends string = string,
>(
  Game: Schema.Game<S, Root>,
  options: TransformHierarchy3DOptions<S, Local, World, HierarchyRel, When, Name>,
) {
  const nodesQuery = Game.Query({
    selection: {
      local: Game.Query.read(options.local),
      world: Game.Query.write(options.world as never),
      parent: Game.Query.optionalRelation(options.hierarchy),
    },
  });

  return Game.System(
    options.name,
    {
      queries: { nodes: nodesQuery },
      when: (options.when ?? []) as When,
    },
    ({ queries }) => {
      const orderedIds: number[] = [];
      const localById = new Map<number, Transform3DData>();
      const parentById = new Map<number, number>();

      queries.nodes.eachById((batch, i) => {
        const id = batch.entities[i] as unknown as number;
        orderedIds.push(id);
        localById.set(id, batch.local[i] as Transform3DData);
        const parentId = batch.parent[i] as unknown as number | undefined;
        if (parentId !== undefined) {
          parentById.set(id, parentId);
        }
      });

      const worldById = resolveHierarchyTransforms(
        orderedIds,
        localById,
        parentById,
        transform3DCompose,
      );

      queries.nodes.eachById((batch, i) => {
        const id = batch.entities[i] as unknown as number;
        const resolved = worldById.get(id);
        if (resolved !== undefined) {
          (batch.world as Transform3DData[])[i] = resolved;
        }
      });
    },
  );
}

// ── Snapshot Previous-Transform Systems ─────────────────────────────────

/** Options for {@link createSnapshotPreviousTransform2DSystem}. */
export interface SnapshotPreviousTransform2DOptions<
  S extends Schema.Any,
  Current extends Transform2DDescriptor<S>,
  Previous extends Transform2DDescriptor<S>,
  When extends readonly Condition[] = readonly [],
  Name extends string = string,
> {
  /** Unique Ritmo system name (e.g. `'Game/SnapshotPreviousTransform2D'`). */
  readonly name: Name;
  /** Current 2D transform component (read). */
  readonly current: Current;
  /** Previous-tick 2D transform component (written). */
  readonly previous: Previous;
  /** Optional run conditions (e.g. hold during pause). */
  readonly when?: When;
}

/**
 * Builds a deterministic Ritmo system copying each entity's `current` 2D
 * transform into `previous` at the start of a fixed tick so `RenderSync.interpolate`
 * can smoothly blend between ticks.
 */
export function createSnapshotPreviousTransform2DSystem<
  S extends Schema.Any,
  Root,
  const Current extends Transform2DDescriptor<S>,
  const Previous extends Transform2DDescriptor<S>,
  const When extends readonly Condition<Root>[] = readonly [],
  const Name extends string = string,
>(
  Game: Schema.Game<S, Root>,
  options: SnapshotPreviousTransform2DOptions<
    S,
    Current,
    Previous,
    When,
    Name
  >,
) {
  const query = Game.Query({
    selection: {
      current: Game.Query.read(options.current),
      previous: Game.Query.write(options.previous as never),
    },
  });

  return Game.System(
    options.name,
    {
      queries: { transforms: query },
      when: (options.when ?? []) as When,
    },
    ({ queries }) => {
      queries.transforms.eachById((batch, i) => {
        (batch.previous as Transform2DData[])[i] =
          batch.current[i] as Transform2DData;
      });
    },
  );
}

/** Options for {@link createSnapshotPreviousTransform3DSystem}. */
export interface SnapshotPreviousTransform3DOptions<
  S extends Schema.Any,
  Current extends Transform3DDescriptor<S>,
  Previous extends Transform3DDescriptor<S>,
  When extends readonly Condition[] = readonly [],
  Name extends string = string,
> {
  /** Unique Ritmo system name (e.g. `'Game/SnapshotPreviousTransform3D'`). */
  readonly name: Name;
  /** Current 3D transform component (read). */
  readonly current: Current;
  /** Previous-tick 3D transform component (written). */
  readonly previous: Previous;
  /** Optional run conditions (e.g. hold during pause). */
  readonly when?: When;
}

/**
 * Builds a deterministic Ritmo system copying each entity's `current` 3D
 * transform into `previous` at the start of a fixed tick so `RenderSync.interpolate`
 * can smoothly blend between ticks via `transform3DLerp` / `blendTransform3D`.
 */
export function createSnapshotPreviousTransform3DSystem<
  S extends Schema.Any,
  Root,
  const Current extends Transform3DDescriptor<S>,
  const Previous extends Transform3DDescriptor<S>,
  const When extends readonly Condition<Root>[] = readonly [],
  const Name extends string = string,
>(
  Game: Schema.Game<S, Root>,
  options: SnapshotPreviousTransform3DOptions<
    S,
    Current,
    Previous,
    When,
    Name
  >,
) {
  const query = Game.Query({
    selection: {
      current: Game.Query.read(options.current),
      previous: Game.Query.write(options.previous as never),
    },
  });

  return Game.System(
    options.name,
    {
      queries: { transforms: query },
      when: (options.when ?? []) as When,
    },
    ({ queries }) => {
      queries.transforms.eachById((batch, i) => {
        (batch.previous as Transform3DData[])[i] =
          batch.current[i] as Transform3DData;
      });
    },
  );
}
