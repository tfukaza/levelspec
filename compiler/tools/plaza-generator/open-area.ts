import type { Point, Edge } from "./geometry.ts";
import type { PlazaProp, Region, Density } from "./plan-types.ts";
import type { MetricKit } from "./garden-types.ts";
import { plantingRegion } from "./edging.ts";
import { distance, edges, fitsInside, makeProp, offset, overlaps, raySpan, rectangle, signedArea } from "./geometry.ts";
import { populateBed } from "./planting.ts";

type OccupiedDensity = Exclude<Density, "none">;
type Frontage = { center: Point; angle: number; width: number; depth: number };

/**
 * Divide a frontage into groups separated by walk-in gaps. Measure the depth
 * across each group so a side passage never gets the depth of the main room.
 * Local +Y faces the common floor, independent of the outline's winding.
 */
function frontages(site: Edge[], inward: number, density: OccupiedDensity): Frontage[] {
  const pitch = { sparse: 18, standard: 14, dense: 12 }[density];
  const coverage = { sparse: .58, standard: .78, dense: .84 }[density];
  const groups: Frontage[] = [];
  for (const edge of site) {
    const [a, b] = inward > 0 ? edge : [edge[1], edge[0]];
    const span = distance(a, b);
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const count = Math.max(1, Math.round(span / pitch));
    const step = span / count;
    const width = Math.min(step - 1.8, Math.max(6.4, step * coverage));
    if (width < 6.4) continue;
    for (let i = 0; i < count; i++) {
      const center = offset(a, angle, (i + .5) * step, .36);
      const reach = Math.min(...[-.5, 0, .5].map(t =>
        raySpan(offset(center, angle, width * t, 0), angle + Math.PI / 2, site)));
      if (!Number.isFinite(reach) || reach < 6) continue;
      const depth = Math.min(6.4, reach * { sparse: .095, standard: .145, dense: .18 }[density]);
      groups.push({ center, angle, width, depth: depth < 2.8 ? 1.5 : depth });
    }
  }
  return groups.sort((a, b) => b.depth - a.depth || b.width - a.width);
}

/** Recess a seat or a café table into a planted bay with an open approach. */
function gardenBay(group: Frontage, index: number, kit: MetricKit | undefined) {
  const { center, angle, width, depth } = group;
  const at = (x: number, y: number) => offset(center, angle, x, y);
  const bench = kit?.bench ?? [2.4, .62];
  const half = width / 2;
  if (depth < 2.8 || width < 7.5) {
    const end = half - bench[0] - .45;
    return {
      polygon: [at(-half, 0), at(end, 0), at(end, depth), at(-half, depth)],
      trees: [[at(-half + .6, depth / 2), at(end - .6, depth / 2)]],
      furniture: [makeProp("bench", at(half - bench[0] / 2, depth / 2), angle, bench, "ground")],
    };
  }
  const cafe = depth >= 4.4 && index % 3 === 1;
  const back = depth - (cafe ? 2.75 : 1.38);
  const notch = cafe ? 1.85 : 2.05;
  const polygon = [
    at(-half, 0), at(half, 0), at(half, depth - .65), at(half - .65, depth),
    at(notch, depth), at(notch, back), at(-notch, back), at(-notch, depth),
    at(.65 - half, depth), at(-half, depth - .65),
  ];
  const trees = [-1, 1].map(side => [at(side * (half - .7), depth / 2), at(side * (notch + .2), depth / 2)]);
  const furniture = cafe
    ? [makeProp("cafe-table", at(0, back + 1.4), angle, kit?.cafeTable ?? [1.95, 1.95], "ground")]
    : [makeProp("bench", at(-.34, back + .62), angle, bench, "ground"),
       makeProp(index % 2 ? "path-light" : "litter-bin", at(1.48, back + .6), angle, [.45, .45], "ground")];
  return { polygon, trees, furniture };
}

/** Keep handling equipment at the ends of pallet rows, facing the open apron. */
function warehouseBay({ center, angle, width, depth }: Frontage, index: number, kit: MetricKit | undefined) {
  const lift = depth >= 3.5 && width >= 8 && index % 3 === 0;
  const equipment: Point = lift ? [3.35, 1.6] : [2.1, 1.2];
  const role = lift ? "forklift" : index % 2 ? "utility-cabinet" : "cable-reel";
  const along = -width / 2 + equipment[0] / 2;
  const props = [makeProp(role, offset(center, angle, along, depth / 2), angle, equipment, "ground")];
  const pallet = kit?.pallets ?? [2.05, 1.18];
  const pitch = pallet[0] + .45;
  const count = Math.floor((width - equipment[0]) / pitch);
  for (let i = 0; i < count; i++) {
    const x = width / 2 - pallet[0] / 2 - i * pitch;
    for (const y of depth >= 3.5 ? [.8, 2.45] : [depth / 2]) {
      props.push(makeProp("pallets", offset(center, angle, x, y), angle, pallet, "ground"));
    }
  }
  return props;
}

/** Furnish the perimeter only. Keep the floor through the center available for assembly. */
export function composeOpenArea(boundary: Point[], plaza: boolean, density: Density, random: () => number, kit?: MetricKit) {
  const regions: Region[] = [];
  const props: PlazaProp[] = [];
  if (density === "none") return { regions, props };
  const site = edges(boundary);
  const groups = frontages(site, Math.sign(signedArea(boundary)), density);
  const occupied: Point[][] = [];
  for (const group of groups) {
    const { center, angle, width, depth } = group;
    // Reserve a standing strip in front of the bay, including around returns.
    const reserve = rectangle(offset(center, angle, 0, depth / 2 + .65), angle, [width + .35, depth + 1.3]);
    if (!fitsInside(reserve, site, .17) || occupied.some(other => overlaps(other, reserve))) continue;
    const index = occupied.length;
    occupied.push(reserve);
    if (!plaza) {
      props.push(...warehouseBay(group, index, kit));
      continue;
    }
    const { polygon, trees, furniture } = gardenBay(group, index, kit);
    const bed = plantingRegion(`edge-planter-${index + 1}`, "edge-pocket", polygon, site);
    regions.push(bed);
    populateBed({ ...bed, depth, treeRows: trees }, props, random, site, null, 0, density);
    props.push(...furniture);
  }
  return { regions, props };
}
