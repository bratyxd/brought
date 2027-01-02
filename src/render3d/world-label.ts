import { Vector3, type Container3D, type View3D } from '@pixi/3d';
import { Container, Point } from 'pixi.js';
import type { Vec3Like } from '../shared/types';

/* -------------------------------------------------------------------------- */
/* WorldLabelLayer (3D -> 2D Screen Projection with Scratch Object Reuse)     */
/* -------------------------------------------------------------------------- */

interface TrackedWorldLabel {
  readonly id: string;
  readonly label: Container;
  readonly target: Container3D | (() => Vec3Like);
  readonly offset: Vec3Like;
}

/**
 * Passive 2D HUD overlay layer projecting 3D world targets into 2D screen coordinates
 * via `view3d.worldToScreen(point, scratchPoint)`.
 *
 * Reuses internal `Vector3` and `Point` scratch objects (zero per-frame allocations)
 * and automatically hides labels behind the camera (`worldToScreen === null`).
 */
export class WorldLabelLayer extends Container {
  private readonly tracked = new Map<string, TrackedWorldLabel>();
  private readonly scratchWorld = new Vector3();
  private readonly scratchScreen = new Point();

  constructor(label = 'brought-world-labels') {
    super({ label });
    this.eventMode = 'none';
  }

  public track(
    id: string,
    labelNode: Container,
    target: Container3D | (() => Vec3Like),
    offset: Vec3Like = { x: 0, y: 0, z: 0 },
  ): void {
    const existing = this.tracked.get(id);
    if (existing !== undefined && existing.label !== labelNode) {
      existing.label.removeFromParent();
    }
    if (labelNode.parent !== this) {
      this.addChild(labelNode);
    }
    this.tracked.set(id, { id, label: labelNode, target, offset });
  }

  public untrack(id: string, destroyLabel = false): boolean {
    const entry = this.tracked.get(id);
    if (entry === undefined) {
      return false;
    }
    this.tracked.delete(id);
    entry.label.removeFromParent();
    if (destroyLabel && !entry.label.destroyed) {
      entry.label.destroy({ children: true });
    }
    return true;
  }

  public update(
    view3d:
      | Pick<View3D, 'worldToScreen'>
      | {
          worldToScreen(position: Vec3Like, out?: Point): Point | null;
        },
  ): void {
    for (const entry of this.tracked.values()) {
      if (entry.label.destroyed) {
        this.tracked.delete(entry.id);
        continue;
      }

      if (typeof entry.target === 'function') {
        const pos = entry.target();
        this.scratchWorld.set(
          pos.x + entry.offset.x,
          pos.y + entry.offset.y,
          pos.z + entry.offset.z,
        );
      } else {
        entry.target.getGlobalPosition(this.scratchWorld);
        this.scratchWorld.x += entry.offset.x;
        this.scratchWorld.y += entry.offset.y;
        this.scratchWorld.z += entry.offset.z;
      }

      const projected = view3d.worldToScreen(
        this.scratchWorld,
        this.scratchScreen,
      );
      if (projected === null) {
        entry.label.visible = false;
      } else {
        entry.label.visible = true;
        entry.label.position.set(projected.x, projected.y);
      }
    }
  }

  public get trackedCount(): number {
    return this.tracked.size;
  }

  public clear(destroyLabels = false): void {
    for (const entry of this.tracked.values()) {
      entry.label.removeFromParent();
      if (destroyLabels && !entry.label.destroyed) {
        entry.label.destroy({ children: true });
      }
    }
    this.tracked.clear();
  }
}
