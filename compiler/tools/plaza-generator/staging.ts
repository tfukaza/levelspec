import type { Point, Edge, polyline } from "./geometry.ts";
import type { PlazaProp, Region, Marking, Density, Decal, FloorPattern } from "./plan-types.ts";
type Line = ReturnType<typeof polyline>;

import { clearsRoute, distance, edges, fitsInside, lerp, offset, overlaps, rectangle, signedArea } from "./geometry.ts";

// A vacant slot has a service aisle along its long side. The complete aisle
// must connect to the travel lane on clear paving before the paint goes down.
export function stagingRegions(site: Edge[], line: Line, laneWidth: number, regions: Region[], program: string, density: Exclude<Density,"none">) {
  const cargo = program === "port";
  const role = cargo ? "cargo-staging" : "service-clearance";
  const [length, depth] = cargo ? [6.6, 3.0] : [4.2, 1.85];
  const aisle = cargo ? 3.2 : 1.4;
  const gap = 0.6;
  const maxSlots = cargo ? { sparse: 1, standard: 3, dense: 4 }[density] : 1;
  const obstacles = regions.map(region => region.polygon);
  const serviceCenters = regions.filter(region => region.role === "service-bay")
    .map(region => lerp(region.polygon[0], region.polygon[2], 0.5));
  const clear = (polygon: Point[]) => fitsInside(polygon, site, 0.12) && obstacles.every(other => !overlaps(polygon, other));
  const frontages = regions.filter(region => region.role === "planting").flatMap(region => {
    const side = -Math.sign(signedArea(region.polygon));
    return region.curb!.runs.flatMap(run => run.slice(1)
      .map((index, i) => ({ a: region.polygon[run[i]], b: region.polygon[index], side })));
  });
  const inward = Math.sign(signedArea(site.map(([a]) => a)));
  frontages.push(...site.map(([a, b]) => ({ a, b, side: inward })));
  for (let count = maxSlots; count >= 1; count--) {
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
      const bank = rectangle(center, angle, [span, depth]);
      if (!clearsRoute(bank, line, laneWidth / 2 + 0.25)) continue;
      const served = rectangle(offset(center, angle, 0, side * aisle / 2), angle, [span, depth + aisle]);
      if (!clear(served)) continue;
      // Approaching parallel to the slots shares the bank's painted edge.
      const bankInterior = rectangle(center, angle, [span - 1e-6, depth - 1e-6]);
      const connected = [-1, 0, 1].some(end => {
        const mouth = offset(center, angle, end * (span - aisle) / 2, side * (depth + aisle) / 2);
        const hit = line.nearest(mouth);
        if (hit.distance < 0.01) return true;
        const heading = Math.atan2(hit.point[1] - mouth[1], hit.point[0] - mouth[0]);
        const approach = rectangle(lerp(mouth, hit.point, 0.5), heading, [hit.distance, aisle]);
        return clear(approach) && !overlaps(bankInterior, approach);
      });
      if (!connected) continue;
      return Array.from({ length: count }, (_, i) => {
        const station = (i - (count - 1) / 2) * (length + gap);
        return { id: role + "-" + (i + 1), role,
          polygon: rectangle(offset(center, angle, station, 0), angle, [length, depth]) };
      });
    }
  }
  return [];
}
