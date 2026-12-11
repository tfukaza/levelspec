import type {Point,Edge} from "./geometry.ts";
import { distance, edges, lerp, segmentDistance, signedArea } from "./geometry.ts";

// Rule the tapered end of a fitted apron on the bay's construction axes.
// Points (u,v) are metres along a work-pad edge and out into its shoulder.
export function apronHatching({ id, polygon, workPad, roadShoulder }: {id:string;polygon:Point[];workPad?:Point[];roadShoulder?:{sides:number[]}}, adjoining: Point[][] = []) {
  if (!workPad) return [];
  const winding = Math.sign(signedArea(workPad));
  let depth = 0, outline:Point[] = [], origin:Point = [0,0], tangent:Point = [0,0], normal:Point = [0,0];
  for (const [index,[a,b]] of edges(workPad).entries()) {
    if (roadShoulder && !roadShoulder.sides.includes(index)) continue;
    const length = distance(a,b);
    const t:Point = [(b[0]-a[0])/length, (b[1]-a[1])/length];
    const n:Point = [winding*t[1], -winding*t[0]];
    const local = polygon.map(([x,y]):Point => [
      (x-a[0])*t[0] + (y-a[1])*t[1], (x-a[0])*n[0] + (y-a[1])*n[1],
    ]);
    const reach = Math.max(...local.map(p => p[1]));
    if (reach <= depth) continue;
    depth = reach;
    outline = local;
    origin = a;
    tangent = t;
    normal = n;
  }
  if (depth < .75) return [];
  const from = Math.max(.22, depth - 3);
  const sides = edges(outline);
  const width = .10;
  if (!roadShoulder && !sides.some(([a,b]) => Math.max(a[1],b[1]) > from &&
      Math.abs(a[1]-b[1]) > .4 && Math.abs(a[0]-b[0]) > .4)) return [];

  const stations = outline.map(([u,v]) => u-v);
  const step = .62 * Math.SQRT2; // Perpendicular pitch of the 45-degree stripes.
  const marks: {role: string; owner:string; width:number; points:Point[]}[] = [];
  for (let i = Math.ceil(Math.min(...stations)/step); i <= Math.floor(Math.max(...stations)/step); i++) {
    const station = i*step, hits = [];
    for (const [a,b] of sides) {
      const low = a[0]-a[1], high = b[0]-b[1];
      if ((low > station) === (high > station)) continue;
      const fraction = (station-low)/(high-low);
      const setback = .13*distance(a,b)/Math.abs(high-low);
      hits.push({ v: lerp(a,b,fraction)[1], setback });
    }
    hits.sort((a,b) => a.v-b.v);
    // Concave shoulders can produce several disjoint intervals on one line.
    for (let j=1; j<hits.length; j+=2) {
      const start = Math.max(from, hits[j-1].v + hits[j-1].setback);
      const end = hits[j].v - hits[j].setback;
      if (end-start < .24) continue;
      const entry:Point = [station+start,start], exit:Point = [station+end,end];
      if (sides.some(([a,b]) => segmentDistance(entry,exit,a,b) < width / 2)) continue;
      const points = [start,end].map((v):Point => [origin[0]+(station+v)*tangent[0]+v*normal[0], origin[1]+(station+v)*tangent[1]+v*normal[1]]);
      marks.push({role: "apron-hatch", owner: id, points, width});
    }
  }
  // Where two stalls share this shoulder the diagonal seam is a pour joint.
  // Reserve clearance hatching for an exposed corner of the working apron.
  if (!roadShoulder && adjoining.some(ring => edges(ring).some(([p,q]) =>
    marks.some(({points: [a,b]}) => segmentDistance(a,b,p,q) < .35)))) return [];
  // Leave a very small nib plain. A pair of isolated strokes reads as a stray mark.
  return marks.length >= 3 ? marks : [];
}
