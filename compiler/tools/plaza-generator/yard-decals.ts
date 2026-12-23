import type { Decal, Marking, Region, PlazaProp } from "./plan-types.ts";
import type { sitePaving } from "./paving.ts";
import { type polyline, type Point, type Edge, distance, edges, fitsInside, lerp, offset, overlaps, raySpan, rectangle } from "./geometry.ts";
import { storageCorner } from "./metric-kit.ts";

const angleOf = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const outlineSize = ([a, b, c]: Point[], extra = 0): Point => [distance(a, b) + extra, distance(b, c) + extra];

// A steel crossing only spans an interior neck, with a wider apron at both ends.
function bridgeDeck(site: Edge[], line: ReturnType<typeof polyline>, width: number) {
  for (const { a, b, span } of line.segments) {
    if (span < 5) continue;
    const angle = angleOf(a, b);
    const steps = Math.ceil(span / .4);
    let first;
    for (let i = 0; i <= steps; i++) {
      const point = lerp(a, b, i / steps);
      const room = [-1, 1].map(side => raySpan(point, angle + side * Math.PI / 2, site));
      if (room.every(gap => gap >= width / 2 - .02 && gap < width * .84)) {
        first ??= i;
        continue;
      }
      if (first !== undefined && first > 0 && i < steps) {
        const length = (i - 1 - first) * span / steps;
        if (length >= 4) {
          const center = lerp(a, b, (first + i - 1) / (2 * steps));
          const size: Point = [length, width - .32];
          if (fitsInside(rectangle(center, angle, size), site, .06))
            return { asset: "bridge-grating", owner: "travel-lane", center, rotationRadians: angle, size };
        }
      }
      first = undefined;
    }
  }
}

export function yardDecals(boundary: Point[], regions: Region[], props: PlazaProp[], markings: Marking[], pattern: ReturnType<typeof sitePaving>, line: ReturnType<typeof polyline> | null, width: number, program: string) {
  const decals: Decal[] = [];
  const site = edges(boundary);
  const ruledBays = regions.filter(r => r.role === "service-bay");
  const mouths = new Map(markings.filter(mark => mark.role === "bay-edge").map(mark => [mark.owner, mark]));
  const reserved = pattern.insets.map(item => rectangle(item.center, item.rotationRadians, item.size));
  for (const center of pattern.accessPlates?.centers ?? [])
    reserved.push(rectangle(center, pattern.rotationRadians, pattern.accessPlates!.size));
  const storage = new Set(["freight-container", "pallets", "cable-reel", "utility-cabinet", "lathe", "cooling-unit", "pump-skid"]);

  const staging = regions.filter(r => r.role === "cargo-staging" || r.role === "service-clearance" || r.role === "loading-position");
  const stagedIds = new Set(staging.map(r => r.id));
  for (const prop of props.filter(p => storage.has(p.role) && !stagedIds.has(p.region))) {
    const clearance = .15;
    const size = outlineSize(prop.footprint, 2 * clearance);
    const owner = ruledBays.find(bay => bay.id === prop.region);
    const room = owner ? edges(owner.polygon) : site;
    const nearby = owner ? props.filter(other => other.region === owner.id) : props;
    const reach = storageCorner.reach;
    const corners = [];
    for (const [index, [dx, dy]] of storageCorner.signs.entries()) {
      const center = offset(prop.center, prop.rotationRadians, dx * (size[0] - reach) / 2, dy * (size[1] - reach) / 2);
      const patch = rectangle(center, prop.rotationRadians, [reach + .02, reach + .02]);
      if (fitsInside(patch, room, .025) && !reserved.some(r => overlaps(r, patch)) &&
          !nearby.some(other => other !== prop && overlaps(other.footprint, patch))) {
        corners.push(index);
        reserved.push(patch);
      }
    }
    if (corners.length) decals.push({ asset: "storage-corners", owner: prop.region, center: prop.center,
      rotationRadians: prop.rotationRadians, size, ...(corners.length < 4 && { corners }) });
  }

  // Divide the mouth into a stencil and a striped access strip. Fit them in
  // the unoccupied working apron, on the same datum as the equipment row.
  let number = 0;
  for (const bay of ruledBays) {
    const mouth = mouths.get(bay.id);
    if (!mouth?.points?.length) continue;
    const [left, back] = mouth.points;
    const right = mouth.points.at(-1)!;
    const angle = angleOf(left, right);
    const side = Math.sign(Math.sin(angleOf(left, back) - angle));
    const span = distance(left, right);
    const room = edges(bay.polygon);
    const blocked = [...reserved, ...props.filter(prop => prop.region === bay.id).map(prop => prop.footprint)];
    const stripeDepth = .76;
    const labelWidth = 1.24;
    for (const flip of [1, -1]) {
      // Bollards alternate ends depending on which side of the lane the bay occupies.
      const bandWidth = Math.min(3.85, span - labelWidth - 1.9);
      if (bandWidth < 1.25) continue;
      const mid = lerp(left, right, .5);
      const size: Point = [bandWidth + labelWidth + .25, stripeDepth];
      const center = offset(mid, angle, flip * (span / 2 - size[0] / 2 - .35), side * .56);
      const box = rectangle(center, angle, size);
      if (!fitsInside(box, room, .04) || blocked.some(r => overlaps(r, box))) continue;
      const hatch = offset(center, angle, flip * (labelWidth + .25) / 2, 0);
      const tag = offset(center, angle, -flip * (bandWidth + .25) / 2, 0);
      decals.push({ asset: "clearance-hatch", owner: bay.id, center: hatch, rotationRadians: angle, size: [bandWidth, stripeDepth] },
        { asset: "bay-number", owner: bay.id, center: tag, rotationRadians: angle, size: [labelWidth, stripeDepth], number: ++number });
      blocked.push(box);
      break;
    }
    if (program === "utilities" || props.some(p => p.region === bay.id && p.role === "freight-container")) {
      for (const edge of [left, right]) {
        const dir = edge === left ? 1 : -1;
        const center = offset(edge, angle, dir * .44, side * 1.18);
        const size: Point = [.52, .52];
        const cover = rectangle(center, angle, size);
        if (!fitsInside(cover, room, .03) || blocked.some(r => overlaps(r, cover))) continue;
        decals.push({ asset: "shore-socket", owner: bay.id, center, rotationRadians: angle, size });
        break;
      }
    }
  }
  for (const { role, id, polygon } of staging) {
    const center = lerp(polygon[0], polygon[2], .5);
    const angle = angleOf(polygon[0], polygon[1]);
    const size = outlineSize(polygon, -.18);
    decals.push({ asset: "storage-corners", owner: id, center, rotationRadians: angle, size });
    if (role === "service-clearance") {
      for (const end of [-1, 1]) {
        const strip = offset(center, angle, end * (size[0] / 2 - .55), 0);
        decals.push({ asset: "clearance-hatch", owner: id, center: strip, rotationRadians: angle + Math.PI / 2, size: [size[1] - .44, .72] });
      }
    }
    number++;
    if (!props.some(p => p.region === id))
      decals.push({ asset: "bay-number", owner: id, center, rotationRadians: angle, size: [1.24, .76], number });
  }
  if (program === "utilities" && line) {
    const deck = bridgeDeck(site, line, width);
    if (deck) decals.push(deck);
  }
  return decals;
}
