import { contains, distance, edges, fitsInside, overlaps, polygonCorners, segmentDistance, signedArea } from "./geometry.mjs";

const delta = (a,b) => [a[0]-b[0], a[1]-b[1]];
const dot = (a,b) => a[0]*b[0]+a[1]*b[1];
const cross = (a,b) => a[0]*b[1]-a[1]*b[0];
const unit = (a,b) => delta(b,a).map(v => v/distance(a,b));
const same = (a,b) => distance(a,b) < 1e-6;
const shift = (p,d,n) => p.map((v,i) => v+d[i]*n);
const left = ([x,y]) => [-y,x];

// Keep this in step with BuildingSpec's yard frontages: the two parcels
// must each accommodate the full local walk and its connection.
function walkReach(footprint, walls) {
  const size = Math.abs(signedArea(footprint));
  if (size < 55) return 0;
  const wall = walls.reduce((best, edge) =>
    Math.round(distance(...edge) * 500) > Math.round(distance(...best) * 500) ? edge : best);
  const normal = left(unit(...wall));
  const depths = footprint.map(p => dot(delta(p, wall[0]), normal));
  const short = Math.max(...depths) - Math.min(...depths);
  const verge = Math.min(Math.max(1.25, Math.sqrt(size) * .059), 3, short * .10);
  const walk = Math.min(Math.max(2.6, Math.sqrt(size) * .078), 5, short * .18);
  return verge >= .85 && walk >= 2.6 ? verge + walk - .21 : 0;
}

function portalFits(parcel, wall, gate) {
  const direction = left(unit(...wall));
  const landing = [gate[0], gate[1], shift(gate[1],direction,parcel.reach), shift(gate[0],direction,parcel.reach)];
  const interior = [shift(gate[0],direction,.003), shift(gate[1],direction,.003), ...landing.slice(2)];
  if (!fitsInside(interior, parcel.walls, .0001)) return false;
  if (parcel.masks.some(mask => overlaps(mask,landing))) return false;
  return parcel.road.every((p,i) => !contains(p,edges(landing)) && (!i ||
    edges(landing).every(([a,b]) => segmentDistance(a,b,parcel.road[i-1],p) > parcel.half + .1)));
}

// Continue an exterior footway where two coplanar parcels share a wall and
// their exposed edges have the same tangent. A free road opening stays free.
export function parcelWalkGates(parcels, crossings) {
  const sites = parcels.filter(p => p.program !== "garden" && crossings.has(p.id))
    .map(p => {
      const world = ([x,y]) => [x+p.placement[0], y+p.placement[1]];
      let footprint = polygonCorners(p.boundary).map(world);
      if (signedArea(footprint) < 0) footprint.reverse();
      const walls = edges(footprint);
      const route = crossings.get(p.id);
      const masks = [];
      const clear = p.keepClear ?? [];
      for (let i=0; i<clear.length; i+=2) {
        if (!Array.isArray(clear[i]) || !Array.isArray(clear[i+1])) continue;
        const [a,b]=[world(clear[i]),world(clear[i+1])];
        masks.push([a,[b[0],a[1]],b,[a[0],b[1]]]);
      }
      return {id:p.id,z:p.placement[2],walls,road:route.centerline.map(world),half:route.width/2,masks,
        reach:walkReach(footprint,walls)};
    }).filter(site => site.reach > 0);
  const gates = new Map();
  for (const [p, a] of sites.entries()) {
    for (const b of sites.slice(p+1)) {
      if (a.z !== b.z) continue;
      for (const [i, seam] of a.walls.entries()) {
        for (const [j, other] of b.walls.entries()) {
          if (!same(seam[0],other[1]) || !same(seam[1],other[0])) continue;
          for (const end of [0,1]) {
            const common = seam[end];
            const ai = (i+a.walls.length+(end ? 1 : -1)) % a.walls.length;
            const bi = (j+b.walls.length+(end ? -1 : 1)) % b.walls.length;
            const ax = unit(common,a.walls[ai][end ? 1 : 0]);
            const bx = unit(common,b.walls[bi][end ? 0 : 1]);
            if (dot(ax,bx) > -0.998) continue;
            const along = unit(common,seam[1-end]);
            const slope = Math.abs(cross(ax,along));
            if (slope < .45) continue;
            const center = 2.8/slope;
            const half = .72/slope;
            if (center+half > distance(...seam) - .1) continue;
            const opening = [shift(common,along,center-half),shift(common,along,center+half)];
            if (!portalFits(a,seam,opening) || !portalFits(b,other,opening)) continue;
            for(const site of [a,b]) {
              if (!gates.has(site.id)) gates.set(site.id,[]);
              gates.get(site.id).push(...opening);
            }
          }
        }
      }
    }
  }
  return gates;
}
