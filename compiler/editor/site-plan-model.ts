import type { SceneMesh, SceneBatch, SourceLocation } from "../browser/model/packet.ts";
import { readBuildingSource, type AmlElement } from "./level-building-source.ts";
import { fittedParcels, plazaRequest, sitePoints, type FittedParcel, type SitePoint } from "./site-plaza-source.ts";
import type { PlazaParcelRequest } from "../tools/plaza-generator/fitted-plaza.ts";

export type SiteFeature = {
  id: string;
  kind: string;
  building: boolean;
  start: number;
  end: number;
  location: SourceLocation;
  polygons: SitePoint[][];
  road: SitePoint[];
  roadWidth: number;
  bounds?: number[][];
  mesh?: string;
  fit?: FittedParcel;
  request?: PlazaParcelRequest;
};

const features = new Set("building building-membership industrial-building floor slab roof object instance group assembly union subtract intersect box cylinder wall ramp stairs path marker water".split(" "));

/** Map each authored site element to its compiled world-space bounds and mesh pick. */
export function readSite(source: string, objects: readonly (SceneMesh | SceneBatch)[]): SiteFeature[] {
  const document = readBuildingSource(source);
  if (!document) return [];
  const fitted = fittedParcels(source);
  const result: SiteFeature[] = [];
  const profiles = new Map(document.nodes.filter(n => n.element.tagName === "profile").map(n => [n.element.id, n.element]));
  const lines = [0];
  for (const newline of source.matchAll(/\n/g)) lines.push(newline.index! + 1);
  let line = 0;
  let fitIndex = 0;
  for (const node of document.nodes) {
    const el = node.element;
    if (el.parentElement !== document.root.element || !el.id) continue;
    while (fitIndex < fitted.length && fitted[fitIndex].end <= node.start) fitIndex++;
    const fit = fitted[fitIndex]?.start <= node.start ? fitted[fitIndex] : undefined;
    if (fit && el.id !== fit.request.id) continue;
    if (!features.has(el.tagName)) continue;
    while (lines[line + 1] <= node.start) line++;
    const location = { offset: node.start, end: node.openEnd, line: line + 1, column: node.start - lines[line] + 1 };
    const request = fit?.request ?? plazaRequest(node);
    const outline = request?.boundary ?? outlineOf(node, profiles);
    const [x,y] = (el.getAttribute("position") ?? "0 0 0").trim().split(/\s+/).map(Number);
    const road: SitePoint[] = (fit?.road?.points ?? sitePoints(el.getAttribute("centerline") ?? el.getAttribute("gates"))).map(([u,v]) => [u+x,v+y]);
    const roadWidth = fit?.road?.width ?? Number(el.getAttribute("path-width") || 6);
    const building = el.tagName === "building" || el.tagName === "building-membership" || el.tagName === "object" && el.hasAttribute("build");
    result.push({ id: el.id, kind: fit ? "plaza" : el.tagName, building, fit, request, road, roadWidth, start: fit?.start ?? node.start,
      end: fit?.end ?? node.end, location, polygons: outline.length ? [outline] : [] });
  }
  for (const object of objects) {
    if (!object.visible) continue;
    const feature = featureAt(result, object.source.offset);
    if (!feature) continue;
    if (!feature.mesh && !("instanceCount" in object)) feature.mesh = object.id;
    const [min, max] = object.bounds;
    if (!feature.bounds) feature.bounds = [min.slice(), max.slice()];
    else for (let axis = 0; axis < 3; axis++) {
      feature.bounds[0][axis] = Math.min(feature.bounds[0][axis], min[axis]);
      feature.bounds[1][axis] = Math.max(feature.bounds[1][axis], max[axis]);
    }
  }
  for (const feature of result) {
    if (!feature.polygons.length && feature.bounds) {
      const [[x, y], [u, v]] = feature.bounds;
      feature.polygons.push([[x, y], [u, y], [u, v], [x, v]]);
    }
    if (feature.fit) feature.polygons.push(...feature.fit.drawing);
  }
  return result;
}

/** Snap a street station to a nearby surveyed edge, keeping boundary gates exactly on the parcel. */
export function snapSurveyPoint(point: SitePoint, site: SiteFeature[], radius: number): SitePoint {
  let best = point;
  for (const feature of site) {
    const polygon = (feature.kind === "floor" || feature.kind === "plaza") && feature.polygons[0];
    if (!polygon) continue;
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      const dx = b[0]-a[0], dy = b[1]-a[1], length = dx*dx + dy*dy;
      if (!length) continue;
      const t = Math.max(0, Math.min(1, ((point[0]-a[0])*dx + (point[1]-a[1])*dy) / length));
      const candidate: SitePoint = [a[0]+t*dx, a[1]+t*dy];
      const distance = Math.hypot(point[0]-candidate[0],point[1]-candidate[1]);
      if (distance < radius) { best = candidate; radius = distance; }
    }
  }
  return best;
}

/** Find the containing top-level placement by its AML character range. */
export function featureAt(site: SiteFeature[], offset: number): SiteFeature | undefined {
  let low = 0, high = site.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (site[middle].start <= offset) low = middle + 1;
    else high = middle;
  }
  const candidate = site[low - 1];
  return candidate && offset < candidate.end ? candidate : undefined;
}

/** Project author-supplied root footprints, using compiled bounds for transformed 3D features. */
function outlineOf(node: AmlElement, profiles: Map<string, Element>): SitePoint[] {
  const el = node.element;
  if (el.hasAttribute("frame") || el.hasAttribute("scale") || el.hasAttribute("rotation")) return [];
  const profile = profiles.get(el.getAttribute("profile") ?? "");
  const points = sitePoints(el.getAttribute("footprint") ?? el.getAttribute("points") ?? profile?.getAttribute("points") ?? null);
  const [x, y] = (el.getAttribute("position") ?? "0 0").trim().split(/\s+/).map(Number);
  if (![x, y].every(Number.isFinite)) return [];
  return points.map(([px, py]) => [px + x, py + y]);
}
