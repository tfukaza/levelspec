import type { Point, Edge, polyline } from "./geometry.ts";
import type { PlazaProp, Region, Marking, Density, Decal, FloorPattern } from "./plan-types.ts";
type Line = ReturnType<typeof polyline>;

import { plantingRegion } from "./edging.ts";
import {
  area, distance, edges, fitsInside, makeProp, offset, overlaps, raySpan, rectangle, signedArea,
} from "./geometry.ts";
import { populateBed } from "./planting.ts";

function edgeSlots(site: Edge[], inward: number, length: number, depth: number, random: ()=>number) {
  return site.flatMap(([a, b]) => {
    const span = distance(a, b);
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const count = Math.floor(span / (length + 0.9));
    const slots = [];
    for (let i = 0; i < count; i++) {
      const station = ((i + 0.44 + random() * 0.12) / count) * span;
      const room = Math.min(...[-length / 2, 0, length / 2].map(along =>
        raySpan(offset(a, angle, station + along, inward * 0.04), angle + (inward * Math.PI) / 2, site)));
      // Small connector wings stay clear when the edge could take up much of their width.
      if (!Number.isFinite(room) || room < (depth + 0.5) * 3) continue;
      const center = offset(a, angle, station, inward * (0.48 + depth / 2));
      slots.push({ center, angle, score: Math.min(room, 15) * 0.035 + random() });
    }
    return slots;
  }).sort((a, b) => b.score - a.score);
}

export function composeOpenArea(boundary: Point[], plaza: boolean, density: Density, random: ()=>number, metricKit?: {bench:Point;pallets:Point}) {
  if (density === "none") return { regions: [], props: [] };
  const site = edges(boundary);
  const inward = Math.sign(signedArea(boundary));
  const bench:Point = metricKit?.bench ?? [2.4, 0.62];
  const pallets:Point = metricKit?.pallets ?? [2.05, 1.18];
  const equipmentBase:Point = [2.1, 1.2];
  const planter:Point = [3.3, 1.45];
  const dimensions = plaza ? [planter, bench] : [equipmentBase, pallets];
  const gap = 0.42;
  const length = dimensions[0][0] + dimensions[1][0] + gap;
  const depth = Math.max(dimensions[0][1], dimensions[1][1]);
  const slots = edgeSlots(site, inward, length, depth, random);
  const spacingByDensity = { sparse: 340, standard: 195, dense: 145 };
  const goal = Math.min(7, Math.max(1, Math.round(area(boundary) / spacingByDensity[density])));
  const selected:Point[][] = [];
  const regions = [];
  const props:PlazaProp[] = [];
  for (const { center, angle } of slots) {
    if (selected.length === goal) break;
    const endpoints = dimensions.map(([span], i) => offset(center, angle, (i ? 1 : -1) * (length - span) / 2, 0));
    const occupied = rectangle(center, angle, [length, depth]);
    if (!fitsInside(occupied, site, 0.17) || selected.some((prior) => overlaps(prior, occupied))) continue;
    selected.push(occupied);
    if (plaza) {
      const region = plantingRegion(`edge-planter-${regions.length + 1}`, "edge-pocket", rectangle(endpoints[0], angle, planter), site);
      const treeRow = [-1, 1].map(side => offset(endpoints[0], angle, side * planter[0] / 3, 0));
      populateBed({ ...region, depth: planter[1], treeRows: [treeRow] }, props, random, site, null, 0, "sparse");
      regions.push(region);
      props.push(makeProp("bench", endpoints[1], angle, bench, "ground"));
    } else {
      props.push(
        makeProp(selected.length % 2 ? "cable-reel" : "utility-cabinet", endpoints[0], angle, equipmentBase, "ground"),
        makeProp("pallets", endpoints[1], angle, pallets, "ground"),
      );
    }
  }
  return { regions, props };
}
