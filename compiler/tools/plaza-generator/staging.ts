import type { Point, Edge, polyline } from "./geometry.ts";
import type { Region, Density, Marking, PlazaProp } from "./plan-types.ts";
type Line = ReturnType<typeof polyline>;

import { clearsRoute, distance, edges, fitsInside, lerp, makeProp, offset, overlaps, rectangle, signedArea } from "./geometry.ts";

/**
 * Fit a continuous bank of perpendicular loading positions opposite the
 * forklift bays. Each truck gets a full-width apron back to the travel lane.
 */
export function warehouseDocks(site: Edge[], line: Line, width: number, regions: Region[],
  props: PlazaProp[], markings: Marking[], density: Exclude<Density, "none">, random: () => number) {
  const pitch = 4.6;
  const obstacles = [...regions.map(r => r.polygon), ...props.map(p => p.footprint)];
  for (const { a, b, span } of line.segments) {
    const count = Math.floor((span - 7) / pitch);
    if (count < 3) continue;
    const axis = Math.atan2(b[1] - a[1], b[0] - a[0]);
    for (const side of [-1, 1]) {
      const angle = axis + side * Math.PI / 2;
      const at = (i: number, depth: number) =>
        offset(a, axis, span / 2 + (i - (count - 1) / 2) * pitch, side * (width / 2 + depth));
      const clear = (ring: Point[]) => fitsInside(ring, site, .18) &&
        clearsRoute(ring, line, width / 2 + .18) && !obstacles.some(other => overlaps(other, ring));
      for (const length of [11.4, 5.8]) {
        const setback = length > 10 ? 3.4 : 2.6;
        const run: number[] = [];
        for (let i = 0; i <= count; i++) {
          const depth = setback + length;
          if (i < count && clear(rectangle(at(i, (depth + .2) / 2), angle, [depth - .2, pitch]))) {
            run.push(i);
            continue;
          }
          if (run.length >= 3) {
            const phase = Math.floor(random() * 4);
            const interval = { sparse: 4, standard: 3, dense: 2 }[density];
            for (const [j, station] of run.entries()) {
              const id = "dock-" + station;
              const center = at(station, setback + length / 2);
              const polygon = rectangle(center, angle, [length, pitch - .16]);
              regions.push({ id, role: "loading-position", polygon });
              markings.push({ owner: id, role: "bay-edge", width: .1,
                points: rectangle(center, angle, [length - .24, pitch - .28]) });
              if ((j + phase) % interval === 0) {
                if (length > 10) props.push(makeProp("rigid-truck", center, angle + Math.PI, [10, 2.5], id));
                else props.push(makeProp("forklift", center, angle, [3.35, 1.6], id));
              } else if (density !== "sparse" && (j + phase) % interval === 1 && j !== run.length - 1) {
                for (const x of [-.87, .87]) for (const y of [1.5, 4]) {
                  const point = offset(at(station, depth - y), angle, 0, x);
                  props.push(makeProp("pallets", point, angle, [2.05, 1.18], id));
                }
              }
            }
            return;
          }
          run.length = 0;
        }
      }
    }
  }
}

// A vacant slot has a service aisle along its long side. The complete aisle
// must connect to the travel lane on clear paving before the paint goes down.
export function stagingRegions(site: Edge[], line: Line, laneWidth: number, regions: Region[], program: string, density: Exclude<Density,"none">) {
  const cargo = program === "port";
  const role = cargo ? "cargo-staging" : "service-clearance";
  const [length, depth] = cargo ? [6.6, 3.0] : [4.2, 1.85];
  const aisle = cargo ? 3.2 : 1.4;
  const gap = 0.6;
  const maxSlots = cargo ? { sparse: 3, standard: 8, dense: 12 }[density] : 1;
  const obstacles = regions.map(region => region.polygon);
  const serviceCenters = regions.filter(region => region.role === "service-bay")
    .map(region => lerp(region.polygon[0], region.polygon[2], 0.5));
  const clear = (polygon: Point[]) => fitsInside(polygon, site, 0.12) && obstacles.every(other => !overlaps(polygon, other));
  const frontages = regions.filter(region => region.role === "service-strip").flatMap(region => {
    const side = -Math.sign(signedArea(region.polygon));
    return region.curb!.runs.flatMap(run => run.slice(1)
      .map((index, i) => ({ a: region.polygon[run[i]], b: region.polygon[index], side })));
  });
  const inward = Math.sign(signedArea(site.map(([a]) => a)));
  frontages.push(...site.map(([a, b]) => ({ a, b, side: inward })));
  const result: Region[] = [];
  // On a straight through road the two halves can work independently.
  // Keep a single bank around bends, where a second row could block access.
  const bothSides = cargo && density !== "sparse" && line.segments.length === 1;
  const { a: start, b: end } = line.segments[0];
  const flank = (p: Point) => Math.sign((end[0]-start[0])*(p[1]-start[1]) - (end[1]-start[1])*(p[0]-start[0]));
  for (let count = maxSlots; count >= 1; count--) {
    if (result.length && count < 3) break;
    const span = count * length + (count - 1) * gap;
    const candidates = [];
    for (const { a, b, side } of frontages) {
      const room = distance(a, b) - span - 0.8;
      if (room < 0) continue;
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const steps = Math.ceil(room / Math.max(length / 2, 2));
      for (let i = 0; i <= steps; i++) {
        const center = offset(a, angle, 0.4 + span / 2 + room * i / Math.max(1, steps), side * (0.4 + depth / 2));
        // Prefer a platform away from the already equipped bays.
        const separation = serviceCenters.length ? Math.min(...serviceCenters.map(p => distance(p, center))) : 0;
        candidates.push({ center, angle, side, score: separation - 0.25 * line.nearest(center).distance });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    for (const { center, angle, side } of candidates) {
      if (result.length && flank(center) === flank(result[0].polygon[0])) continue;
      const bank = rectangle(center, angle, [span, depth]);
      if (!clearsRoute(bank, line, laneWidth / 2 + 0.25)) continue;
      const served = rectangle(offset(center, angle, 0, side * aisle / 2), angle, [span, depth + aisle]);
      if (!clear(served)) continue;
      // Approaching parallel to the slots shares the bank's painted edge.
      const bankInterior = rectangle(center, angle, [span - 1e-6, depth - 1e-6]);
      const positions = [0, (span - aisle) / 2, (aisle - span) / 2];
      // Extend the aisle past a bank end to turn around an adjacent truck court.
      if (cargo) for (const extension of [1, 2, 3, 4]) {
        const end = (span - aisle) / 2 + extension;
        positions.push(end, -end);
      }
      const slots = Array.from({length: count}, (_, i) => (i - (count - 1) / 2) * (length + gap));
      const row = (shift: number) => slots.map(x => rectangle(offset(center, angle, x, side * shift), angle, [length, depth]));
      const facing = cargo && density !== "sparse" ? row(depth + aisle).filter(r =>
        clear(r) && clearsRoute(r, line, laneWidth / 2 + .25)) : [];
      let best: Point[][] | undefined;
      for (const station of positions) {
        const extra = Math.abs(station) - (span - aisle) / 2;
        if (extra > 0) {
          const turn = offset(center, angle, Math.sign(station) * (span + extra) / 2, side * (depth + aisle) / 2);
          if (!clear(rectangle(turn, angle, [extra, aisle]))) continue;
        }
        const mouth = offset(center, angle, station, side * (depth + aisle) / 2);
        const hit = line.nearest(mouth);
        if (hit.distance < 0.01) {
          best = facing;
          break;
        }
        const heading = Math.atan2(hit.point[1] - mouth[1], hit.point[0] - mouth[0]);
        const approach = rectangle(lerp(mouth, hit.point, 0.5), heading, [hit.distance, aisle]);
        if (!clear(approach) || overlaps(bankInterior, approach)) continue;
        // Fit a second bank across the same aisle, leaving a break for the
        // access drive. Prefer entries that preserve a complete facing row.
        const open = facing.filter(slot => !overlaps(approach, slot));
        if (!best || open.length > best.length) best = open;
        if (best.length === facing.length) break;
      }
      if (!best) continue;
      const second = result.length > 0;
      const bankSlots = [...row(0), ...best];
      if (second && !bankSlots.every(slot => slot.every(p => flank(p) === flank(center)))) continue;
      for (const polygon of bankSlots) result.push({ id: role + "-" + (result.length + 1), role, polygon });
      if (!bothSides || second || count < 3) return result;
      obstacles.push(...bankSlots);
    }
  }
  return result;
}
