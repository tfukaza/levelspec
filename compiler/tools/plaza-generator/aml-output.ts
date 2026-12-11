import type { PlazaLayout, PavingFrame } from "./plan-types.ts";
import type { Survey, SurveyParcel } from "./parcel-input.ts";
import { type ParcelCrossing, splitParcelRoad } from "./parcel-road.ts";
import { parcelWalkGates } from "./parcel-walk.ts";
import { type Point, polygonCorners } from "./geometry.ts";

import { plazaFragment } from "./physical-plaza.ts";

const validId = /^[A-Za-z_][A-Za-z0-9_.:/-]*$/;
const metricPoint = (point: number[]) => point.map(v => Number(v.toFixed(3)));
const metres = (point: number[]) => metricPoint(point).join(" ");
const points = (ring: number[][]) => ring.map(metres).filter((p, i, all) => !i || p !== all[i - 1]).join("; ");

function floorAml({ id, boundary, placement, program, density, seed, pavingFrame, route, keepClear, walkGates }:
  SurveyParcel & {pavingFrame?: PavingFrame; route?: ParcelCrossing; walkGates?: Point[]}) {
  const attributes = [
    `id="${id}"`, 'src="@standard/plaza.prefab.json"',
    `points="${points(boundary)}"`, `program="${program}"`,
    `circulation="${route ? "crossing" : "open"}"`, `density="${density}"`, `seed="${seed}"`,
  ];
  if (placement) attributes.push(`position="${metres(placement)}"`);
  if (pavingFrame) {
    attributes.push('paving="quay-stripe"', `paving-origin="${metres(pavingFrame.origin)}"`,
      `paving-angle="${Number((pavingFrame.rotationRadians * 180 / Math.PI).toFixed(8))}"`);
  }
  if (route) attributes.push(`path-width="${route.width}"`,
    `gates="${points(route.gates)}"`, `centerline="${points(route.centerline)}"`);
  if (keepClear?.length) attributes.push(`keep-clear="${points(keepClear)}"`);
  if (walkGates?.length) attributes.push(`walk-gates="${points(walkGates)}"`);
  return `  <floor ${attributes.join("\n         ")}/>`;
}

function siteAml(floors: string[]) {
  return `<architecture version="1" id="site" theme="modern-industrial" construction-profile="@standard/industrial-site.prefab.json">\n${floors.join("\n")}\n</architecture>\n`;
}

/** Export the same measured plan used for this parcel's drawing and editor preview. */
export function plazaAml(layout: PlazaLayout) {
  return siteAml([plazaFragment(layout.parcel?.id ?? "plaza", layout, layout.parcel?.placement)]);
}

export function parcelMapAml({ parcels, pavingDatum, roads = [] }: Pick<Survey,"parcels" | "pavingDatum" | "roads">) {
  if (!Array.isArray(roads)) throw Error("Supply roads as a list of map centerlines.");
  const crossings = new Map<string, ParcelCrossing>();
  for (const road of roads) {
    for (const [id, route] of splitParcelRoad(parcels, road)) {
      if (crossings.has(id)) throw Error(`Parcel ${id} can receive one crossing. Split the parcel for another road.`);
      crossings.set(id, route);
    }
  }
  const walking = parcelWalkGates(parcels.filter(p => p.program !== "garden"), crossings);
  return siteAml(parcels.map(({ id, boundary, placement, program = "industrial", seed = 0,
    density = "standard", paving, keepClear }) => {
    if (!validId.test(id) || !["industrial", "garden"].includes(program) ||
        !["none", "sparse", "standard", "dense"].includes(density) ||
        ![undefined, "site", "quay-stripe"].includes(paving) ||
        !Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
      throw Error(`Parcel ${id} needs an AML id, valid program, paving and density, and an unsigned 32-bit seed.`);
    }
    if (keepClear !== undefined && (!Array.isArray(keepClear) || keepClear.length % 2 || keepClear.length > 512 ||
        keepClear.some((p, i) => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) ||
          (i % 2 && p.some((v,k) => v <= keepClear[i - 1][k]))))) {
      throw Error(`Parcel ${id} needs local minimum and maximum XY points for each keep-clear rectangle.`);
    }
    const route = crossings.get(id);
    if (route && density === "none") throw Error(`Parcel ${id} needs a density for its crossing.`);
    // Neighboring floors can have different local origins. Snap coincident
    // survey points in world space before converting them to each AML frame.
    const position = metricPoint(placement) as SurveyParcel["placement"];
    const worldToLocal = (point: number[]): Point => [point[0] - position[0], point[1] - position[1]];
    const local = ([x, y]: Point) => worldToLocal(metricPoint([x + placement[0], y + placement[1]]));
    const pavingFrame = paving === "quay-stripe" ? {
      origin: worldToLocal(metricPoint(pavingDatum.worldOrigin)),
      rotationRadians: pavingDatum.rotationRadians,
    } : undefined;
    return floorAml({
      id, boundary: polygonCorners(boundary).map(local), placement: position, program, density, seed, pavingFrame,
      keepClear: keepClear?.map(local),
      walkGates: walking.get(id)?.map(p => worldToLocal(metricPoint(p))),
      route: route && { width: route.width, gates: route.gates.map(local), centerline: route.centerline.map(local) },
    });
  }));
}
