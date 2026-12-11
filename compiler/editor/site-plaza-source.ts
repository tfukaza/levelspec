import type { PlazaParcelRequest } from "../tools/plaza-generator/fitted-plaza.ts";
import type { AmlElement } from "./level-building-source.ts";
import type { FittedGeometry, PlanStroke } from "./site-plaza-build.ts";
import { mergeFittedAml } from "./site-plaza-merge.ts";

export type FittedParcel = { request: PlazaParcelRequest; drawing: SitePoint[][]; paint:PlanStroke[]; road?:PlanStroke;
  hash: string; aml: string; floor: string; start: number; end: number; source: string };
export type SitePoint = [number, number];
const startMarker = "<?levelspec-plaza ";
const endMarker = "<?end-levelspec-plaza?>";

/** Pair real XML instructions, ignoring examples inside comments, attributes and CDATA. */
export function fittedParcels(source: string): FittedParcel[] {
  if (!source.includes(startMarker)) return [];
  const tokens = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?:[^<>"']|"[^"]*"|'[^']*')+>/g;
  const parcels: FittedParcel[] = [];
  let pending: Omit<FittedParcel, "source" | "end" | "aml"> | undefined;
  let amlStart = 0;
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    if (token.startsWith(startMarker)) {
      pending = undefined;
      try {
        const { request, floor, drawing, paint, road, hash } = JSON.parse(decodeURIComponent(token.slice(startMarker.length, -2)));
        const xy = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
        const stroke = (s: PlanStroke) => s && Number.isFinite(s.width) && s.width > 0 && Array.isArray(s.points) && s.points.every(xy);
        if (typeof request?.id === "string" && Array.isArray(request.boundary) && request.boundary.every(xy)
            && (request.entrances === undefined || Array.isArray(request.entrances) && request.entrances.every(xy))
            && typeof floor === "string" && /^<floor\b[^<>]*\/>$/.test(floor) && Array.isArray(drawing) &&
            typeof hash === "string" && drawing.every(ring => Array.isArray(ring) && ring.every(xy)) &&
            Array.isArray(paint) && paint.every(stroke) && (!road || stroke(road))) {
          pending = { request, floor, drawing, paint, road, hash, start: match.index! };
          amlStart = match.index! + token.length;
        }
      } catch { /* Unrecognized editor metadata stays ordinary AML. */ }
    } else if (token === endMarker && pending) {
      const end = match.index! + token.length;
      parcels.push({ ...pending, aml: source.slice(amlStart, match.index).trim(), end, source: source.slice(pending.start, end) });
      pending = undefined;
    }
  }
  return parcels;
}

/** Keep the editable recipe next to the native AML geometry so native consumers can compile the file directly. */
export function fittedMarkup(request: PlazaParcelRequest, floor: string, geometry: FittedGeometry, prior?: FittedParcel): string {
  const { drawing, paint, road, hash, baseline } = geometry;
  const aml = baseline && prior ? mergeFittedAml(baseline, prior.aml, geometry.aml) : geometry.aml;
  const recipe = encodeURIComponent(JSON.stringify({ request, floor, drawing, paint, road, hash }));
  return startMarker + recipe + "?>\n" + aml.trim() + "\n" + endMarker;
}

/** Read a list of XY points expressed in plan metres. */
export function sitePoints(value: string | null): SitePoint[] {
  if (!value?.trim()) return [];
  const pairs = value.trim().split(/[;\n]/).map(point => point.trim().split(/\s+/).map(Number));
  return pairs.every(point => point.length === 2 && point.every(Number.isFinite)) ? pairs as SitePoint[] : [];
}

const fittedAttributes = new Set(("id src points program density seed position elevation paving paving-origin paving-angle circulation path-width gates centerline keep-clear walk-gates use").split(" "));

/** Only translate a floor when every authored feature can be carried into the fitted geometry. */
export function plazaRequest(node: AmlElement): PlazaParcelRequest | undefined {
  const el = node.element;
  if (el.tagName !== "floor" || !el.id || el.children.length || node.openEnd !== node.end ||
      el.parentElement?.tagName !== "architecture" || el.getAttributeNames().some(name => !fittedAttributes.has(name))) return;
  const src = el.getAttribute("src");
  if (src && src !== "@standard/plaza.prefab.json") return;
  const use = el.getAttribute("use");
  if (use && use !== "plaza") return;
  const position = (el.getAttribute("position") ?? "0 0 0").trim().split(/\s+/).map(Number);
  if (position.length !== 3 || !position.every(Number.isFinite)) return;
  const move = ([x, y]: SitePoint): SitePoint => [x + position[0], y + position[1]];
  const boundary = sitePoints(el.getAttribute("points")).map(move);
  const program = el.getAttribute("program") ?? "industrial";
  const density = el.getAttribute("density") ?? "standard";
  if (boundary.length < 3 || (program !== "industrial" && program !== "garden") ||
      !["none", "sparse", "standard", "dense"].includes(density)) return;
  const gates = sitePoints(el.getAttribute("gates")).map(move);
  if ((el.getAttribute("circulation") === "crossing" || el.hasAttribute("gates")) && gates.length !== 2) return;
  const request: PlazaParcelRequest = { id: el.id, boundary, program, density: density as PlazaParcelRequest["density"],
    seed: Number(el.getAttribute("seed") ?? 0), elevation: position[2] + Number(el.getAttribute("elevation") ?? 0) };
  if (gates.length === 2) request.entrances = [gates[0], gates[1]];
  if (el.hasAttribute("path-width")) request.pathWidth = Number(el.getAttribute("path-width"));
  if (el.hasAttribute("centerline")) request.centerline = sitePoints(el.getAttribute("centerline")).map(move);
  for (const [attribute, key] of [["keep-clear","keepClear"], ["walk-gates","walkGates"]] as const) {
    if (!el.hasAttribute(attribute)) continue;
    const points = sitePoints(el.getAttribute(attribute)).map(move);
    if (!points.length || points.length % 2) return;
    const pairs: [SitePoint, SitePoint][] = [];
    for (let i = 0; i < points.length; i += 2) pairs.push([points[i], points[i + 1]]);
    request[key] = pairs;
  }
  if (el.getAttribute("paving") === "quay-stripe") request.surfaceMaterial = "quay-stripe";
  if (el.hasAttribute("paving-origin") || el.hasAttribute("paving-angle")) {
    const origin = sitePoints(el.getAttribute("paving-origin") ?? "0 0")[0];
    if (!origin) return;
    request.pavingFrame = { origin: move(origin), rotationRadians: Number(el.getAttribute("paving-angle")) * Math.PI / 180 };
  }
  return request;
}
