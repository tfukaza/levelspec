import { Box3, type Camera, type Frustum, type Vector3, type Matrix4 } from "three";
import { availableLod, selectRepresentationLod, type AuthoredLodHint, type LodSelectionPolicy } from "#render-engine";

export interface FoliageDetail {
  camera: Camera;
  viewport: number;
  ceiling: number;
  policy?: LodSelectionPolicy;
  transform?: Matrix4;
  definition?: { hint?: AuthoredLodHint };
}

/** Camera-dependent tile levels for one patch of static foliage. */
export class FoliageVisibility {
  readonly chosen = new Map<number, number>();
  private bounds?: Box3;
  private allHidden = false;
  private readonly tiles: ReadonlyMap<number, Box3>;
  private readonly starts: ReadonlyArray<readonly [number, number]>;
  private readonly far: number;
  private readonly world = new Box3();
  private readonly sourceLevels: number[];
  private readonly distances: AuthoredLodHint;
  private readonly requested = new Map<number, number>();

  constructor(tiles: ReadonlyMap<number, Box3>, starts: ReadonlyArray<readonly [number, number]>, far: number) {
    this.tiles = tiles;
    this.starts = starts;
    this.far = far;
    this.sourceLevels = starts.map(([level]) => level);
    this.distances = { kind: "distance", values: starts.map(([,distance]) => distance) };
    // A single-tile plant already has the smallest useful bound.
    if (tiles.size > 1) {
      this.bounds = new Box3();
      for (const tile of tiles.values()) this.bounds.union(tile);
    }
  }

  /** Returns true only when the renderer needs to repack instance buffers. */
  update(frustum: Frustum, eye: Vector3, lodBias: number | false = 1, detail?: FoliageDetail): boolean {
    const worldBounds = (local: Box3) => detail?.transform ? this.world.copy(local).applyMatrix4(detail.transform) : local;
    const patch = this.bounds && worldBounds(this.bounds);
    if (patch && (!frustum.intersectsBox(patch) || patch.distanceToPoint(eye) >= this.far)) {
      if (this.allHidden) return false;
      for (const tile of this.tiles.keys()) this.chosen.set(tile, -1);
      this.allHidden = true;
      return true;
    }
    let changed = false;
    this.allHidden = true;
    for (const [tile, local] of this.tiles) {
      const box = worldBounds(local);
      let level = -1;
      if (frustum.intersectsBox(box)) {
        const distance = box.distanceToPoint(eye);
        if (distance < this.far) {
          if (lodBias === false) level = this.starts[0]?.[0] ?? -1;
          else if (detail && this.starts.length && (detail.policy || detail.definition && detail.definition.hint?.kind !== "distance")) {
            const hint = detail.definition ? detail.definition.hint : this.distances;
            const wanted = selectRepresentationLod(box, detail.camera, detail.viewport, this.starts.length,
              this.requested.get(tile) ?? 0, hint, detail.policy, .15, this.sourceLevels);
            this.requested.set(tile, wanted);
            const allowed = availableLod(detail.ceiling, this.starts.length, this.sourceLevels);
            level = this.sourceLevels[Math.max(wanted, allowed)];
          }
          else {
            const lodDistance = distance / lodBias;
            for (const [index, start] of this.starts) if (start <= lodDistance) level = index;
            if (detail && level >= 0) {
              const allowed = availableLod(detail.ceiling, this.starts.length, this.sourceLevels);
              level = Math.max(level, this.sourceLevels[allowed]);
            }
          }
        }
      }
      if (level >= 0) this.allHidden = false;
      if (this.chosen.get(tile) !== level) {
        this.chosen.set(tile, level);
        changed = true;
      }
    }
    return changed;
  }
}
