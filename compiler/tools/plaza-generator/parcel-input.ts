import { type Point, bounds, simpleRing } from "./geometry.ts";
import type { Density } from "./plan-types.ts";

export type SurveyParcel = { id: string; placement: [number, number, number]; boundary: Point[]; program?: "industrial" | "garden"; keepClear?: Point[]; seed?: number; density?: Density; paving?: "site" | "quay-stripe" };
export type SurveyRoad = { elevation: number; width: number; centerline: Point[]; sidewalkReach?: number };
export type Survey = { version: 1; frame: {unit:"meter"; up:"Z"; boundary:"parcel-local"}; pavingDatum: {worldOrigin: Point; rotationRadians: number}; parcels: SurveyParcel[]; roads?: SurveyRoad[] };
type DrawingSite = Pick<SurveyParcel, "program" | "density" | "seed"> & { name: string; note: string; longestSide: number; outline: Point[]; parcel: Pick<SurveyParcel,"id" | "placement">; circulation: "open"; pavingFrame: { origin: Point; rotationRadians: number } };

const vector = (value: unknown, length: number) => Array.isArray(value) && value.length === length && value.every(Number.isFinite);

export function readParcelManifest(source: string): Survey {
  const document = JSON.parse(source);
  const { version, frame, pavingDatum, parcels } = document ?? {};
  if (version !== 1 || frame?.unit !== "meter" || frame.up !== "Z" || frame.boundary !== "parcel-local" ||
      !vector(pavingDatum?.worldOrigin, 2) || !Number.isFinite(pavingDatum.rotationRadians) ||
      !Array.isArray(parcels) || !parcels.length) {
    throw Error("Choose a metric plaza parcel manifest with a shared paving datum.");
  }
  const ids = new Set();
  for (const { id, placement, boundary } of parcels) {
    if (typeof id !== "string" || !id.trim() || ids.has(id) || !vector(placement, 3) ||
        !Array.isArray(boundary) || boundary.length < 3 || boundary.length > 1024 ||
        !boundary.every((point: unknown) => vector(point, 2)) || !simpleRing(boundary)) {
      throw Error("Each parcel needs a unique name, a placement and a simple metric outline.");
    }
    ids.add(id);
  }
  return document;
}

export function readParcelSites(source: string) {
  const { pavingDatum, parcels } = readParcelManifest(source);
  const sites = new Map<string, DrawingSite>();
  for (const { id, placement, boundary, program, density, seed } of parcels) {
    const { min, width, height } = bounds(boundary);
    const longestSide = Math.max(width, height);
    if (longestSide < 10 || longestSide > 200) throw Error(`The longest side of ${id} must be 10–200 m.`);
    const editorOrigin: [number,number,number] = [placement[0] + min[0], placement[1] + min[1], placement[2]];
    sites.set(id, {
      program, density, seed,
      name: id, note: `Surveyed parcel · elevation ${placement[2]} m`, longestSide,
      outline: boundary.map(([x,y]) => [(x-min[0])/longestSide, (y-min[1])/longestSide]),
      parcel: { id, placement: editorOrigin }, circulation: "open",
      pavingFrame: { origin: [pavingDatum.worldOrigin[0] - editorOrigin[0], pavingDatum.worldOrigin[1] - editorOrigin[1]], rotationRadians: pavingDatum.rotationRadians },
    });
  }
  return sites;
}
