import { area, bounds, distance, edges, fitsInside, overlaps, project, signedArea, simpleRing, type Point } from "./geometry.ts";
import { siteEdging } from "./edging.ts";
import { generateLayout, themes } from "./layout.ts";
import { plazaFragment } from "./physical-plaza.ts";
import type { PlazaParcelRequest, PlazaLayout } from "./plan-types.ts";

export type { PlazaParcelRequest, PlazaLayout } from "./plan-types.ts";

/** Fit one parcel in its authored XY frame. The shared result drives drawing and 3D compilation. */
export function fitPlazaParcel(request: PlazaParcelRequest): {layout: PlazaLayout; aml: string} {
  const {boundary, entrances, centerline, keepClear, elevation = 0} = request;
  if (!/^[A-Za-z_][A-Za-z0-9_.:/-]*$/.test(request.id)) throw Error("A fitted plaza needs a valid AML ID.");
  if (!Number.isFinite(elevation)) throw Error("Set a finite plaza elevation.");
  if (!Array.isArray(boundary) || boundary.length > 4096 || !boundary.every(finitePoint) || !simpleRing(boundary))
    throw Error("Draw a simple plaza boundary with at least three finite XY vertices.");
  if (request.program !== "garden" && request.program !== "industrial") throw Error("Choose a garden or industrial program.");
  if (entrances?.length) {
    const perimeter = edges(boundary);
    if (!entrances.every((p, i) => finitePoint(p) && perimeter.some(([a,b]) => distance(p, project(p,a,b).point) <= .001) &&
        entrances.slice(0, i).every(other => distance(p, other) > .001)))
      throw Error("Place distinct plaza entrances on the parcel boundary.");
  } else if (centerline) throw Error("An authored road needs two entrances.");
  if (request.pavingFrame && (!finitePoint(request.pavingFrame.origin) || !Number.isFinite(request.pavingFrame.rotationRadians)))
    throw Error("Provide a finite paving origin and rotation.");
  const {width, height} = bounds(boundary);
  const theme = request.program === "garden" ? "stoa-plaza" : "industrial-yard";
  const layout = generateLayout({...request, theme, longestSide: Math.max(width,height), entrances: entrances ?? [],
    pathWidth: request.pathWidth ?? themes[theme].pathWidth, circulation: entrances?.length ? "crossing" : "open"});
  if (request.courtMode && request.courtMode !== "none" && !layout.route?.court)
    throw Error("The selected truck court needs more straight frontage or vehicle clearance.");
  const reserved = (keepClear ?? []).map(([a,b]): Point[] => {
    if (!finitePoint(a) || !finitePoint(b) || b[0] <= a[0] || b[1] <= a[1]) throw Error("Keep-clear areas need minimum and maximum XY coordinates.");
    return [a,[b[0],a[1]],b,[a[0],b[1]]];
  });
  if (request.walkGates?.length) {
    const width = layout.parameters.pathWidth;
    if (!width || !entrances?.length) throw Error("Connect pedestrian openings to a crossing parcel.");
    const walls = edges(boundary);
    const winding = Math.sign(signedArea(boundary));
    for (const [i,[a,b]] of request.walkGates.entries()) {
      const wall = finitePoint(a) && finitePoint(b) && walls.find(([p,q])=>[a,b].every(v=>distance(v,project(v,p,q).point) <= .001));
      if (!wall || distance(a,b) < .2) throw Error("Place each pedestrian opening along one parcel edge.");
      const length = distance(...wall);
      const normal: Point = [(wall[0][1]-wall[1][1])*winding/length,(wall[1][0]-wall[0][0])*winding/length];
      const inward = (p:Point,d:number):Point => [p[0]+normal[0]*d,p[1]+normal[1]*d];
      const reach = Math.max(2.6,Math.min(5,Math.sqrt(area(boundary))*.078));
      const polygon = [a,b,inward(b,reach),inward(a,reach)];
      if (!fitsInside([inward(a,.003),inward(b,.003),...polygon.slice(2)],walls,.0001))
        throw Error("The pedestrian opening needs more space inside the parcel.");
      reserved.push(polygon);
      const role = request.program === "garden" ? "garden-path" : "staff-walk";
      layout.regions.push({id:"walk-gate-"+(i+1),role,polygon});
    }
    layout.perimeter = siteEdging(boundary,entrances,width,request.walkGates,layout.route?.centerline);
  }
  if (reserved.length) reserveClearances(layout,reserved);
  return {layout, aml: plazaFragment(request.id, layout, [0,0,elevation])};
}

/** Check incoming coordinates from saved AML as well as editor controls. */
function finitePoint(p: Point): boolean {
  return Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
}

/** Keep the original plan and compiled furniture consistent around reserved door approaches. */
function reserveClearances(layout: PlazaLayout, reserved: Point[][]): void {
  const blocked = (polygon: Point[]) => reserved.some(box => overlaps(box,polygon));
  const beds = new Set(layout.regions.filter(r => r.role === "planting" && blocked(r.polygon)).map(r => r.id));
  layout.regions = layout.regions.filter(r => !beds.has(r.id));
  layout.props = layout.props.filter(p => !beds.has(p.region) && !blocked(p.footprint));
}
