import { fitPlazaParcel, type PlazaParcelRequest } from "../tools/plaza-generator/fitted-plaza.ts";
import type { SitePoint } from "./site-plaza-source.ts";

export type PriorFit = {request:PlazaParcelRequest; aml:string; hash:string};
export type PlanStroke = {points:SitePoint[]; width:number};
export type FittedGeometry = {aml:string; drawing:SitePoint[][]; paint:PlanStroke[]; road?:PlanStroke; hash:string; baseline?:string};

/** Compile the new fit once; recover the previous generator output only to preserve a user's changes. */
export async function buildFittedParcel(request: PlazaParcelRequest, prior?: PriorFit): Promise<FittedGeometry> {
  const { layout, aml } = fitPlazaParcel(request);
  const drawing = [...layout.regions.slice(1).map(region => region.polygon), ...layout.props.map(prop => prop.footprint),
    ...layout.markings.flatMap(mark => mark.polygon ? [mark.polygon] : [])];
  const paint = layout.markings.flatMap(mark => (mark.runs ?? (mark.points ? [mark.points] : []))
    .map(points => ({points, width:mark.width ?? .1})));
  const road = layout.route ? {points:layout.route.surveyCenterline ?? layout.route.centerline, width:layout.route.width} : undefined;
  let baseline: string | undefined;
  if (prior && await digest(prior.aml) !== prior.hash) {
    baseline = fitPlazaParcel(prior.request).aml.trim();
    if (await digest(baseline) !== prior.hash) throw Error(request.id + ": the previous generator changed. Preserve the manually edited AML before replacing its fit.");
  }
  return { aml, drawing, paint, road, baseline, hash: await digest(aml.trim()) };
}

/** Identify generator-owned AML independently of the author's local modifications. */
async function digest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}
