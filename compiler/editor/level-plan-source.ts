import { propAssets, propConfigOverrides } from "./level-prop-library.ts";
import { hexFromLinear } from "#render-engine";
import type { ParameterValue } from "../browser/runtime/authoring.ts";
import { printPlant, readPlant, type Plant } from "./level-plan-plants.ts";
import { readRoad, writeRoad, type RoadFinish } from "./level-plan-road.ts";
import { printLight, printLightMaterial, readLight, readLightMaterial, type CeilingLight, type LightFinish } from "./level-plan-light.ts";
import { isItemRoute } from "./studio/route-parameter.ts";
import painterlyTheme from "../crates/engine/src/construction/standard/painterly.theme.json" with { type: "json" };
import { buildNarrowStepped, narrowSteppedGenerator } from "../plugins/buildings/narrow-stepped.ts";
import { buildScreenedService, screenedServiceGenerator } from "../plugins/buildings/screened-service.ts";
import { buildBandedCorner, bandedCornerGenerator } from "../plugins/buildings/banded-corner.ts";
import { buildDarkRibbon, darkRibbonGenerator } from "../plugins/buildings/dark-ribbon.ts";
import { buildFramedWindow, framedWindowGenerator } from "../plugins/buildings/framed-window.ts";
import { buildExternalStair, externalStairGenerator } from "../plugins/buildings/external-stair.ts";
import { buildTealTower, tealTowerGenerator } from "../plugins/buildings/teal-tower.ts";
import { record } from "../studiospec/src/prefab.ts";
import type { BuildInput } from "../studiospec/src/build.ts";
import type { Prefab } from "../studiospec/src/prefab.ts";

export type Point = [number, number];
export type Point3 = [number, number, number];
export const waterScalars = {
  clarity: { label: "Clarity", initial: 0.72, min: 0, max: 1, step: 0.01 },
  roughness: { label: "Water roughness", initial: 0.11, min: 0.05, max: 0.35, step: 0.01 },
  reflectionStrength: { label: "Reflection strength", initial: 1, min: 0, max: 2, step: 0.01 },
  rippleScale: { label: "Ripple scale (m)", initial: 0.32, min: 0.08, max: 2, step: 0.01 },
  rippleStrength: { label: "Ripple strength", initial: 0.25, min: 0, max: 1, step: 0.01 },
  rippleSpeed: { label: "Ripple speed (m/s)", initial: 0.06, min: 0, max: 0.6, step: 0.01 },
  flowSpeed: { label: "Flow speed (m/s)", initial: 0, min: 0, max: 0.6, step: 0.01 },
  flowDirection: { label: "Flow direction (°)", initial: 0, min: 0, max: 360, step: 1 },
} as const;
export const waterColors = {
  tint: { label: "Water tint", initial: "45828c" },
  deepTint: { label: "Deep water tint", initial: "245d65" },
} as const;
export type WaterOutline = { outline: Point[]; holes?: Point[][] };
export type WaterFinish = Partial<Record<keyof typeof waterScalars, number>> & Partial<Record<keyof typeof waterColors, [number, number, number]>>;
type WaterDraft = { color: string; roughness: number; opacity: number };
export type Water = WaterOutline & { serial: number; elevation: number; finish: WaterFinish; draft?: WaterDraft };
const waterRecipe = "@standard/water/calm.material.ts";
export type Pad =
  | { kind: "rectangle"; x: number; y: number; width: number; depth: number }
  | { kind: "circle"; x: number; y: number; radius: number };

function painterlyConcrete(label: string, role: "wall-concrete" | "floor-concrete" | "gallery-concrete" |
  "gallery-edge-concrete" | "power-wall-concrete") {
  const finish = painterlyTheme.finishes[role];
  const detail = "preview_resolution" in finish ? { previewResolution: finish.preview_resolution }
    : "texel_density" in finish ? { texelDensity: finish.texel_density } : {};
  return { label, color: finish.color, roughness: finish.roughness, ...detail,
    recipe: finish.recipe.entry, mapping: finish.recipe.mapping, parameters: finish.recipe.parameters };
}

export const finishes = {
  stone: { label: "Stone", color: "#bd9f70" },
  asphalt: { label: "Asphalt", color: "#515f68" },
  "pale-concrete": { label: "Pale concrete", color: "#a5a7a5" },
  "backdrop-concrete": { label: "Backdrop concrete", color: "#a5a7a5", roughness: 0.90 },
  "planter-concrete": painterlyConcrete("Warm concrete", "wall-concrete"),
  "hall-concrete": painterlyConcrete("Hall concrete", "floor-concrete"),
  "gallery-concrete": painterlyConcrete("Gallery concrete", "gallery-concrete"),
  "gallery-edge-concrete": painterlyConcrete("Gallery edge concrete", "gallery-edge-concrete"),
  "power-wall-concrete": painterlyConcrete("Power wall concrete", "power-wall-concrete"),
  "bench-wood": { label: "Bench wood", ...painterlyTheme.finishes["bench-wood"],
    recipe: painterlyTheme.finishes["bench-wood"].recipe.entry, mapping: "metric", parameters: {} },
  "service-metal": { label: "Service metal", ...painterlyTheme.finishes["service-metal"],
    recipe: painterlyTheme.finishes["service-metal"].recipe.entry, parameters: {} },
  soil: { label: "Soil", color: "#51503c", roughness: 0.98 },
  graphite: { label: "Graphite", color: "#36404a" },
  "safety-yellow": { label: "Safety yellow", color: "#be9a55", roughness: 0.71 },
  "team-orange": { label: "Team orange", color: "#b8794c", roughness: 0.71 },
  "team-blue": { label: "Team blue", color: "#4d6680", roughness: 0.71 },
  "team-teal": { label: "Team teal", color: "#5c8380", roughness: 0.71 },
} as const;
export type Finish = keyof typeof finishes;
function readFinish(material: string | null | undefined): Finish | undefined {
  if (material && Object.hasOwn(finishes, material)) return material as Finish;
}
export type RunKind = "wall" | "ramp" | "stairs" | "bridge";
export type Arc = { center: Point; radius: number; angle: number; sweep: number };
export type PathSegment = { to: Point3; control?: Point3 };
export type WallOpening = {
  kind: "passage" | "window";
  station: number;
  sill: number;
  width: number;
  height: number;
  collidable?: boolean;
  hidden?: boolean;
};
export type Run = {
  serial?: number;
  kind: RunKind;
  start: Point3;
  end: Point3;
  width: number;
  height?: number;
  doorway?: boolean;
  doorwayWidth?: number;
  doorwayHeight?: number;
  openings?: WallOpening[];
  arc?: Arc;
  segments?: PathSegment[];
  guide?: true;
  finish?: Finish;
  thickness?: number;
  stairCount?: number;
  filled?: boolean;
  parapets?: boolean;
  visualOnly?: boolean;
  hidden?: boolean;
};
export type Platform = Extract<Pad, { kind: "rectangle" }> & { elevation: number };
export const officeStyles = { "office-glass": "Glass", "office-metal": "Metal", "office-ribbon": "Ribbon windows" } as const;
export const maxBuildingSeed = 0xffff_ffff;
type BuildingDimension = { min: number; step?: number; max?: number };
type Shell = "ground-access" | "upper-storeys";
type ProceduralKit = {
  label: string;
  width: BuildingDimension;
  depth: BuildingDimension;
  floors: BuildingDimension;
  shells?: readonly Shell[];
};

export const proceduralKits = {
  "framed-window-office": {
    label: "Framed Window office", width: { min: 14.4, step: 1.39, max: 22.74 },
    depth: { min: 10.4, step: 1.3, max: 16.9 }, floors: { min: 2, step: 1, max: 9 },
    shells: ["ground-access", "upper-storeys"],
  },
  "dark-ribbon-office": {
    label: "Dark Ribbon office", width: { min: 13.66, step: 1.71, max: 22.21 },
    depth: { min: 16.88, step: 1.3, max: 22.08 }, floors: { min: 3, step: 1, max: 9 },
  },
  "banded-corner": {
    label: "Banded Corner", width: { min: 32, step: 4.08, max: 40.16 },
    depth: { min: 24, step: 4.08, max: 32.16 }, floors: { min: 3, step: 1 }, shells: ["upper-storeys"],
  },
  "screened-service-midrise": {
    label: "Screened Service Midrise", width: { min: 9.9 }, depth: { min: 10.7 },
    floors: { min: 6, step: 1, max: 9 }, shells: ["upper-storeys"],
  },
  "narrow-stepped-midrise": {
    label: "Narrow Stepped Midrise", width: { min: 13.4 }, depth: { min: 10.6 },
    floors: { min: 3, step: 1 }, shells: ["upper-storeys"],
  },
  "external-stair-block": {
    label: "External Stair Block", width: { min: 15.7 }, depth: { min: 12.67 },
    floors: { min: 3, step: 1 }, shells: ["upper-storeys"],
  },
  "teal-tower": {
    label: "Teal Tower", width: { min: 62, step: 3.06 }, depth: { min: 41.5, step: 1.53 },
    floors: { min: 4, step: 1 }, shells: ["upper-storeys"],
  },
} satisfies Record<string, ProceduralKit>;

type ProceduralKitId = keyof typeof proceduralKits;
const levelGenerators: Partial<Record<ProceduralKitId, {id: string; build(input: BuildInput): Prefab}>> = {
  "framed-window-office": {id: framedWindowGenerator, build: buildFramedWindow},
  "narrow-stepped-midrise": {id: narrowSteppedGenerator, build: buildNarrowStepped},
  "screened-service-midrise": {id: screenedServiceGenerator, build: buildScreenedService},
  "banded-corner": {id: bandedCornerGenerator, build: buildBandedCorner},
  "dark-ribbon-office": {id: darkRibbonGenerator, build: buildDarkRibbon},
  "external-stair-block": {id: externalStairGenerator, build: buildExternalStair},
  "teal-tower": {id: tealTowerGenerator, build: buildTealTower},
};
export type ProceduralPlacement = { kit: ProceduralKitId; origin: Point; width: number; depth: number; yaw: number; shell?: Shell;
  parameters?: Record<string, unknown>; context?: Record<string,unknown> };

export function proceduralBuildData(kit: ProceduralKitId, parameters: Record<string,unknown>, seed?: number, context?: Record<string,unknown>) {
  const plugin = levelGenerators[kit];
  if (!plugin) return;
  const ordered = ["width","depth","floors","height","shell","collidable"];
  parameters = Object.fromEntries([...ordered,...Object.keys(parameters).filter(key=>!ordered.includes(key))]
    .filter(key=>Object.hasOwn(parameters,key)).map(key=>[key,parameters[key]]));
  const request = {generator:plugin.id,parameters,...(seed !== undefined && {seed}),...(context && {context})};
  const prefab = plugin.build({parameters,seed:seed ?? 0,context:context ?? {},signal:new AbortController().signal});
  return {build:JSON.stringify(request), prefab:JSON.stringify(prefab)};
}
export function proceduralBuildAttributes(kit: ProceduralKitId, parameters: Record<string,unknown>, seed?: number, context?: Record<string,unknown>) {
  const data = proceduralBuildData(kit, parameters, seed, context);
  if (data) return {build:attributeText(data.build), prefab:attributeText(data.prefab)};
}
export const shellLabels: Record<Shell, string> = { "ground-access": "Ground access", "upper-storeys": "Upper storeys" };

export function proceduralKit(id: string): ProceduralKit | undefined {
  return Object.hasOwn(proceduralKits, id) ? proceduralKits[id as ProceduralKitId] : undefined;
}

function proceduralAsset(kit: string): string {
  return `@standard/${kit}.prefab.json`;
}

export function proceduralKitId(asset: string): ProceduralKitId | undefined {
  const kits = Object.keys(proceduralKits) as ProceduralKitId[];
  return kits.find(id => asset === (levelGenerators[id]?.id ?? proceduralAsset(id)));
}

export function buildingDimensionFits(value: number, { min, step, max }: BuildingDimension): boolean {
  if (!Number.isFinite(value) || value < min || value > (max ?? 1e7)) return false;
  if (step === undefined) return value === min;
  const increments = (value - min) / step;
  return Math.abs(increments - Math.round(increments)) < 1e-6;
}

export function proceduralOutline({ kit, origin: [x, y], width, depth, yaw }: ProceduralPlacement): Point[] {
  const angle = yaw * Math.PI / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dimensions = proceduralKits[kit];
  // Use the nominal placement envelope. Teal grows on both flanks; the other
  // variable plans keep their street and west datums as they grow rearward and east.
  const left = -(kit === "teal-tower" ? width : dimensions.width.min) / 2;
  const front = -dimensions.depth.min / 2;
  return [[left, front], [left + width, front], [left + width, front + depth], [left, front + depth]]
    .map(([dx, dy]) => [rounded(x + dx * c - dy * s), rounded(y + dx * s + dy * c)]);
}

export type Parcel = {
  kind: "slab" | "roof" | "plaza" | "building";
  outline: Point[];
  holes?: Point[][];
  thickness?: number;
  visualOnly?: boolean;
  hidden?: boolean;
  finish?: Finish;
  elevation: number;
  density?: "none" | "sparse" | "standard" | "dense";
  program?: "garden" | "industrial";
  use?: "plaza" | "pedestrian" | "road" | "indoor";
  road?: RoadFinish;
  paving?: "quay-stripe";
  pavingOrigin?: Point;
  pavingAngle?: number;
  kit?: "industrial";
  procedural?: ProceduralPlacement;
  floors?: number;
  height?: number;
  frontEdge?: number;
  seed?: number;
  officeStyle?: keyof typeof officeStyles;
  closed?: boolean;
};
export const markerLabels = {
  spawn: "Spawn", attacker_spawn: "Attacker spawn", defender_spawn: "Defender spawn", objective: "Objective", waypoint: "Route point",
} as const;
export type Marker = { kind: keyof typeof markerLabels; position: Point3 };
export { propAssets } from "./level-prop-library.ts";

export type Prop = {
  serial?: number;
  asset: string; position: Point3; yaw: number; pitch?: number; scale: number;
  parameters?: Record<string, ParameterValue>;
  bakedLighting?: "surface" | "probes";
  dedicatedLightmap?: { texelsPerMeter?: number };
};
type Route = { from: number; to: number };
export type LevelPlan = {
  pads: Pad[];
  finish?: { area: Point[]; material: Finish };
  platforms?: Platform[];
  runs?: Run[];
  parcels?: Parcel[];
  waters?: Water[];
  markers?: Marker[];
  props?: Prop[];
  plants?: Plant[];
  lights?: CeilingLight[];
  lightFinish?: LightFinish;
  routes?: Route[];
};
export const initialPlan: LevelPlan = {
  pads: [
    { kind: "rectangle", x: -12, y: -5, width: 16, depth: 10 },
    { kind: "circle", x: 4, y: 0, radius: 4 },
  ],
  finish: { area: [[4, -100], [4, 100], [104, 100], [104, -100]], material: "stone" },
};

export function rounded(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function arcPoint(arc: Arc, station: number): Point {
  const radians = (arc.angle + arc.sweep * station) * Math.PI / 180;
  return [arc.center[0] + Math.cos(radians) * arc.radius, arc.center[1] + Math.sin(radians) * arc.radius];
}

export function runLength(run: Run): number {
  return run.arc ? run.arc.radius * Math.abs(run.arc.sweep) * Math.PI / 180
    : Math.hypot(run.end[0] - run.start[0], run.end[1] - run.start[1]);
}

export function centeredDoorway(run: Run): WallOpening | undefined {
  if (run.doorway) return {
    kind: "passage", station: rounded(runLength(run) / 2), sill: 0,
    width: run.doorwayWidth ?? 1.2, height: run.doorwayHeight ?? 2.1,
  };
}

function printOpening(id: string, host: string, opening: WallOpening): string {
  const { station, sill, width, height } = opening;
  return `  <opening id="${id}" host="${host}" shape="rectangle" center="${station} ${sill + height / 2}" width="${width}" height="${height}"/>`;
}

function printLoop(points: readonly Point[]): string {
  return points.map(point => point.join(" ")).join("; ");
}

function readLoop(points: string | null | undefined): Point[] | undefined {
  const loop = (points ?? "").split("; ").map(point => point.split(" ").map(Number));
  if (loop.length >= 3 && loop.every(point => point.length === 2 && point.every(Number.isFinite))) return loop as Point[];
}

function readPoint3(value: string | null): Point3 | undefined {
  const point = (value ?? "").split(" ").map(Number);
  if (point.length === 3 && point.every(Number.isFinite)) return point as Point3;
}

function attributeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
}

/** Inline XY profiles can be copied into an independent water footprint. */
export function readWaterOutline(profile: Element | null): WaterOutline | undefined {
  if (!profile?.matches("profile") || profile.hasAttribute("paths") || profile.hasAttribute("interior") ||
      (profile.hasAttribute("dimensions") && profile.getAttribute("dimensions") !== "2")) return;
  const loop = (element: Element) => {
    if (element.hasAttribute("paths") || (element.hasAttribute("dimensions") && element.getAttribute("dimensions") !== "2")) return;
    const points = (element.getAttribute("points") ?? "").split(";").map(point => point.trim().split(/\s+/).map(Number));
    if (points.length >= 3 && points.every(point => point.length === 2 && point.every(Number.isFinite))) return points as Point[];
  };
  const outline = loop(profile);
  if (!outline) return;
  const holes: Point[][] = [];
  for (const child of profile.children) {
    const hole = child.matches("hole") && loop(child);
    if (!hole) return;
    holes.push(hole);
  }
  return holes.length ? { outline, holes } : { outline };
}

function defaultWaterDraft(finish: WaterFinish): WaterDraft {
  const clarity = finish.clarity ?? waterScalars.clarity.initial;
  return {
    color: "#" + (finish.tint ? hexFromLinear(finish.tint) : waterColors.tint.initial),
    roughness: finish.roughness ?? waterScalars.roughness.initial,
    opacity: Number(Math.min(0.95, Math.max(0.08, 1 - clarity * clarity)).toFixed(6)),
  };
}

function printWater({ serial, outline, holes, elevation, finish, draft }: Water): string[] {
  const { color, roughness, opacity } = draft ?? defaultWaterDraft(finish);
  const id = `water-${serial}`;
  const parameters = attributeText(JSON.stringify(finish));
  const profile = `  <profile id="${id}-outline" points="${printLoop(outline)}"`;
  return [
    `  <material id="${id}-finish" color="${color}" roughness="${roughness}" opacity="${opacity}" recipe="${waterRecipe}" recipe-mapping="metric" recipe-parameters="${parameters}"/>`,
    ...(holes?.length ? [profile + ">", ...holes.map(hole => `    <hole points="${printLoop(hole)}"/>`), "  </profile>"] : [profile + "/>"]),
    `  <water id="${id}" profile="${id}-outline" elevation="${elevation}" material="${id}-finish"/>`,
  ];
}

function readWater(root: Element, element: Element, serial: number): Water | undefined {
  const profile = readWaterOutline(root.querySelector(`#water-${serial}-outline`));
  const material = root.querySelector(`material#water-${serial}-finish`);
  const elevation = Number(element.getAttribute("elevation"));
  if (!profile || material?.getAttribute("recipe") !== waterRecipe || !Number.isFinite(elevation)) return;
  try {
    const finish = JSON.parse(material.getAttribute("recipe-parameters") ?? "{}") as WaterFinish;
    if (!finish || typeof finish !== "object" || Array.isArray(finish)) return;
    if (!Object.entries(finish).every(([name, value]) => {
      if (Object.hasOwn(waterColors, name)) return Array.isArray(value) && value.length === 3 && value.every(channel => typeof channel === "number" && channel >= 0 && channel <= 1);
      if (!Object.hasOwn(waterScalars, name) || typeof value !== "number") return false;
      const { min, max } = waterScalars[name as keyof typeof waterScalars];
      return value >= min && value <= max;
    })) return;
    // Preserve the saved AML's draft appearance when editing a different object.
    const color = material.getAttribute("color");
    const roughness = Number(material.getAttribute("roughness")), opacity = Number(material.getAttribute("opacity"));
    if (!color || !/^#[\da-f]{6}$/i.test(color) || !(roughness >= 0 && roughness <= 1 && opacity >= 0 && opacity <= 1)) return;
    const water = { ...profile, serial, elevation, finish };
    const expected = defaultWaterDraft(finish);
    if (color === expected.color && roughness === expected.roughness && opacity === expected.opacity) return water;
    return { ...water, draft: { color, roughness, opacity } };
  } catch { /* Keep a hand-edited material in the imported document. */ }
}

/** Geometry point controls carry a planar outline in metres. */
export function isItemProfile(value: unknown): value is Point[] {
  return Array.isArray(value) && value.length >= 3 && value.length <= 64 && value.every(point =>
    Array.isArray(point) && point.length === 2 && point.every(axis =>
      typeof axis === "number" && Number.isFinite(axis) && Math.abs(axis) <= 1e5));
}

function readPropParameters(raw: string): Prop["parameters"] {
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value) && Object.values(value).every(item =>
      typeof item === "string" || typeof item === "boolean" || Number.isFinite(item) || isItemProfile(item) || isItemRoute(item) ||
      (Array.isArray(item) && item.every(Number.isFinite)))) {
      return value as Prop["parameters"];
    }
  } catch { /* A noncanonical prop stays in the imported document. */ }
}

export function printLevelPlan(plan: LevelPlan): string {
  const finish = plan.pads.length ? plan.finish : undefined;
  // Existing sketches retain their AML. Once catalog parts are added, reserve
  // the plain steel slot for those independent geometry builds.
  const steel = plan.props?.length ? "builder-steel" : "steel";
  const lines = [
    '<architecture version="1" id="level-builder-yard" name="Loading Yard" validation="premap">',
    '  <material id="concrete" color="#899d96"/>',
  ];
  const glazing = plan.runs?.some(run => run.openings?.some(opening => opening.kind === "window"));
  if (glazing || plan.runs?.some(run => run.kind === "bridge")) lines.push(`  <material id="${steel}" color="#68727a"/>`);
  if (glazing) lines.push('  <material id="glass" color="#b4cbd0" roughness="0.12" opacity="0.28"/>');
  if (plan.lights?.length) lines.push(printLightMaterial(plan.lightFinish));
  const surfaces = new Set<Finish>(finish ? [finish.material] : []);
  for (const run of plan.runs ?? []) if (run.finish) surfaces.add(run.finish);
  for (const parcel of plan.parcels ?? []) if (parcel.finish) surfaces.add(parcel.finish);
  for (const material of surfaces) {
    const finish = finishes[material];
    const roughness = "roughness" in finish ? ` roughness="${finish.roughness}"` : "";
    const metalness = "metalness" in finish ? ` metalness="${finish.metalness}"` : "";
    const mapping = "mapping" in finish ? ` recipe-mapping="${finish.mapping}"` : "";
    const recipe = "recipe" in finish ? ` recipe="${finish.recipe}"${mapping} recipe-parameters="${attributeText(JSON.stringify(finish.parameters))}"` : "";
    const resolution = "previewResolution" in finish ? ` recipe-preview-resolution="${finish.previewResolution}"` : "";
    const density = "texelDensity" in finish ? ` recipe-texel-density="${finish.texelDensity}"` : "";
    lines.push(`  <material id="${material}" color="${finish.color}"${roughness}${metalness}${recipe}${resolution}${density}/>`);
  }
  if (finish) {
    lines.push(`  <profile id="finish-profile" points="${printLoop(finish.area)}"/>`);
  }
  const composite = plan.pads.length > 1;
  if (composite) lines.push('  <union id="yard">');
  const indent = composite ? "    " : "  ";
  for (const [index, pad] of plan.pads.entries()) {
    const shared = `id="pad-${index + 1}" position="${pad.x} ${pad.y} -0.25" height="0.25" material="concrete"`;
    lines.push(pad.kind === "rectangle"
      ? `${indent}<box ${shared} width="${pad.width}" depth="${pad.depth}"/>`
      : `${indent}<cylinder ${shared} radius="${pad.radius}" segments="48"/>`);
  }
  if (composite) lines.push("  </union>");
  const host = composite ? "yard" : "pad-1";
  if (finish) lines.push(`  <face-material id="finish" host="${host}" face="top" profile="finish-profile" material="${finish.material}"/>`);
  for (const [index, deck] of (plan.platforms ?? []).entries()) {
    lines.push(`  <box id="platform-${index + 1}" position="${deck.x} ${deck.y} ${rounded(deck.elevation - 0.25)}" width="${deck.width}" depth="${deck.depth}" height="0.25" material="concrete"/>`);
  }
  for (const [index, parcel] of (plan.parcels ?? []).entries()) {
    const id = `parcel-${index + 1}`;
    const points = printLoop(parcel.outline);
    if (parcel.kind === "slab" || parcel.kind === "roof") {
      const profile = `  <profile id="${id}-outline" points="${points}"`;
      if (parcel.holes?.length) {
        lines.push(profile + ">", ...parcel.holes.map(hole => `    <hole points="${printLoop(hole)}"/>`), "  </profile>");
      } else lines.push(profile + "/>");
      const detailing = parcel.visualOnly ? ' collidable="false" playable="false"' : "";
      const visibility = parcel.hidden ? ' visible="false"' : "";
      lines.push(`  <${parcel.kind} id="${id}" profile="${id}-outline" elevation="${parcel.elevation}" thickness="${parcel.thickness ?? 0.25}" material="${parcel.finish ?? "concrete"}"${detailing}${visibility}/>`);
    } else if (parcel.kind === "plaza") {
      const use = parcel.use ? ` use="${parcel.use}"` : "";
      const paving = parcel.paving ? ` paving="${parcel.paving}"` : "";
      const origin = parcel.pavingOrigin ? ` paving-origin="${parcel.pavingOrigin.join(" ")}"` : "";
      const angle = parcel.pavingAngle === undefined ? "" : ` paving-angle="${parcel.pavingAngle}"`;
      const thickness = parcel.thickness === undefined ? "" : ` thickness="${parcel.thickness}"`;
      const physical = parcel.visualOnly ? ' collidable="false"' : "";
      const visibility = parcel.hidden ? ' visible="false"' : "";
      const road = parcel.road ? writeRoad(parcel.road) : "";
      const finish = parcel.finish ? ` material="${parcel.finish}"` : "";
      lines.push(`  <floor id="${id}" src="@standard/plaza.prefab.json" points="${points}" elevation="${parcel.elevation}" program="${parcel.program}" density="${parcel.density}"${use}${paving}${origin}${angle}${thickness}${physical}${visibility}${road}${finish}/>`);
    } else {
      const seed = parcel.seed !== undefined ? ` seed="${parcel.seed}"` : "";
      const physical = parcel.visualOnly ? ' collidable="false"' : "";
      const height = parcel.height !== undefined ? ` height="${parcel.height}"` : "";
      if (parcel.procedural) {
        const { kit, origin, width, depth, yaw, shell } = parcel.procedural;
        const rotation = yaw ? ` rotation="0 0 ${yaw}"` : "";
        if (levelGenerators[kit]) {
          const parameters = {width,depth,...(parcel.floors !== undefined && {floors:parcel.floors}),
            ...(parcel.height !== undefined && {height:parcel.height}), ...(shell && {shell}), ...(parcel.visualOnly && {collidable:false}),
            ...parcel.procedural.parameters};
          const baked = proceduralBuildAttributes(kit,parameters,parcel.seed,parcel.procedural.context)!;
          lines.push(`  <object id="${id}" position="${origin.join(" ")} ${parcel.elevation}"${rotation} build="${baked.build}" prefab="${baked.prefab}"/>`);
          continue;
        }
        const floors = parcel.floors === undefined ? "" : ` floors="${parcel.floors}"`;
        const mode = shell ? ` shell="${shell}"` : "";
        lines.push(`  <building id="${id}" src="${proceduralAsset(kit)}" position="${origin.join(" ")} ${parcel.elevation}"${rotation} width="${width}" depth="${depth}"${floors}${height}${seed}${mode}${physical}/>`);
        continue;
      }
      const kit = parcel.kit === "industrial" ? ' src="@standard/industrial-office.prefab.json"' : "";
      const frontage = parcel.frontEdge !== undefined ? ` front-edge="${parcel.frontEdge}"` : "";
      const style = parcel.officeStyle ? ` subtheme="${parcel.officeStyle}"` : "";
      const entrance = parcel.closed ? ' entrance="false"' : "";
      lines.push(`  <building id="${id}"${kit} footprint="${points}" position="0 0 ${parcel.elevation}" floors="${parcel.floors}"${height}${frontage}${seed}${style}${entrance}${physical}/>`);
    }
  }
  for (const [index, marker] of (plan.markers ?? []).entries()) {
    lines.push(`  <marker id="marker-${index + 1}" kind="${marker.kind}" position="${marker.position.join(" ")}"/>`);
  }
  for (const water of plan.waters ?? []) lines.push(...printWater(water));
  for (const [index, prop] of (plan.props ?? []).entries()) {
    const prefab = prop.asset.endsWith(".prefab.json");
    const controls = prefab && prop.parameters && Object.keys(prop.parameters).length
      ? ` overrides="${attributeText(JSON.stringify(propConfigOverrides(prop.asset, prop.parameters)))}"`
      : prop.parameters && Object.keys(prop.parameters).length
      ? ` parameters="${attributeText(JSON.stringify(prop.parameters))}"` : "";
    const receiver = prop.bakedLighting ? ` baked-lighting="${prop.bakedLighting}"` : "";
    const dedicated = prop.dedicatedLightmap ? ' dedicated-lightmap="true"' : "";
    const density = prop.dedicatedLightmap?.texelsPerMeter;
    const texels = density === undefined ? "" : ` lightmap-texels-per-meter="${density}"`;
    lines.push(`  <${prefab ? "object" : "visual-item"} id="prop-${prop.serial ?? index + 1}" src="${attributeText(prop.asset)}" position="${prop.position.join(" ")}" rotation="0 ${prop.pitch ?? 0} ${prop.yaw}" scale="${prop.scale} ${prop.scale} ${prop.scale}"${controls}${receiver}${dedicated}${texels}/>`);
  }
  for (const [index, plant] of (plan.plants ?? []).entries()) lines.push(printPlant(plant, index));
  for (const [index, light] of (plan.lights ?? []).entries()) lines.push(printLight(light, index));
  for (const [index, route] of (plan.routes ?? []).entries()) {
    lines.push(`  <route id="route-${index + 1}" from="marker-${route.from + 1}" to="marker-${route.to + 1}" min-routes="1"/>`);
  }
  for (const [index, run] of (plan.runs ?? []).entries()) {
    const id = `run-${run.serial ?? index + 1}`;
    const { arc, segments } = run;
    if (segments) {
      lines.push(`  <path id="${id}-${run.guide ? "guide" : "axis"}" points="${run.start.join(" ")}">`);
      for (const { to, control } of segments) {
        lines.push(control
          ? `    <quadratic controls="${control.join(" ")}" to="${to.join(" ")}"/>`
          : `    <line to="${to.join(" ")}"/>`);
      }
      lines.push("  </path>");
      if (run.guide) continue;
    } else {
      lines.push(arc
        ? `  <path id="${id}-axis" elevation="${run.start[2]} ${run.end[2]}"><arc center="${arc.center.join(" ")} 0" radii="${arc.radius} ${arc.radius}" start="${arc.angle}" sweep="${arc.sweep}"/></path>`
        : `  <path id="${id}-axis" points="${run.start.join(" ")}; ${run.end.join(" ")}"/>`);
    }
    const common = `id="${id}" path="${id}-axis" material="${run.finish ?? (run.kind === "bridge" ? steel : "concrete")}"`;
    if (run.kind === "wall") {
      const visibility = run.hidden ? ' visible="false"' : "";
      lines.push(`  <wall ${common} thickness="${run.width}" height="${run.height}"${run.visualOnly ? ' collidable="false"' : ""}${visibility}/>`);
      const doorway = centeredDoorway(run);
      if (doorway) lines.push(printOpening(`${id}-doorway`, id, doorway));
      for (const [index, opening] of (run.openings ?? []).entries()) {
        const openingId = `${id}-opening-${index + 1}`;
        lines.push(printOpening(openingId, id, opening));
        if (opening.kind === "window") {
          const visibility = opening.hidden ? ' visible="false"' : "";
          lines.push(`  <frame id="${openingId}-frame" opening="${openingId}" border="0.04" depth="0.06" material="${steel}" collidable="false"${visibility}/>`);
          lines.push(`  <glazing id="${openingId}-glass" opening="${openingId}" depth="0.012" material="glass" collidable="${opening.collidable ?? !run.visualOnly}"${visibility}/>`);
        }
      }
    } else {
      const tag = run.kind === "bridge" ? "ramp" : run.kind;
      const detailing = run.kind === "stairs"
        ? ` underside="${run.filled ? "filled" : "sloped"}"${run.stairCount ? ` count="${run.stairCount}"` : ""}`
        : "";
      const physical = run.visualOnly ? ' collidable="false"' : "";
      const visibility = run.hidden ? ' visible="false"' : "";
      lines.push(`  <${tag} ${common} width="${run.width}" thickness="${run.thickness ?? 0.25}"${detailing}${physical}${visibility}/>`);
      if (run.kind === "bridge" && run.parapets) {
        for (const side of ["left", "right"]) {
          lines.push(`  <enclosure id="${id}-${side}" host="${id}" side="${side}" construction="parapet" height="1" thickness="0.15" offset="-0.075" material="${run.finish ?? "concrete"}"/>`);
        }
      } else if (run.kind === "bridge") {
        lines.push(`  <profile id="${id}-rail" points="-0.035 -0.035; 0.035 -0.035; 0.035 0.035; -0.035 0.035"/>`);
        for (const side of ["left", "right"]) {
          lines.push(`  <enclosure id="${id}-${side}" host="${id}" side="${side}" construction="railing" height="1.1" material="${steel}"><rail profile="${id}-rail"/><posts profile="${id}-rail" maximum-spacing="1.2"/></enclosure>`);
        }
      }
    }
  }
  return [...lines, "</architecture>", ""].join("\n");
}

/** Only take ownership of documents this workspace can write without losing edits. */
export function readLevelPlan(source: string): LevelPlan | undefined {
  const root = new DOMParser().parseFromString(source, "application/xml").documentElement;
  const yard = root.querySelector("union");
  if (root.id !== "level-builder-yard") return;
  const pads: Pad[] = [];
  for (const element of yard?.children ?? [...root.children].filter(child => child.id === "pad-1")) {
    const [x, y] = (element.getAttribute("position") ?? "").split(" ").map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (element.tagName === "box") {
      const width = Number(element.getAttribute("width"));
      const depth = Number(element.getAttribute("depth"));
      if (!(width > 0 && depth > 0 && Number.isFinite(width + depth))) return;
      pads.push({ kind: "rectangle", x, y, width, depth });
    } else if (element.tagName === "cylinder") {
      const radius = Number(element.getAttribute("radius"));
      if (!(radius > 0 && Number.isFinite(radius))) return;
      pads.push({ kind: "circle", x, y, radius });
    } else return;
  }
  const plan: LevelPlan = { pads };
  const finish = readFinish(root.querySelector("face-material")?.getAttribute("material"));
  if (finish) {
    const area = (root.querySelector("profile")?.getAttribute("points") ?? "").split("; ").map(point => point.split(" ").map(Number));
    if (area.length !== 4 || area.some(point => point.length !== 2 || !point.every(Number.isFinite))) return;
    plan.finish = { area: area as Point[], material: finish };
  }
  const platforms: Platform[] = [];
  const runs: Run[] = [];
  const parcels: Parcel[] = [];
  const waters: Water[] = [];
  const markers: Marker[] = [];
  const props: Prop[] = [];
  const plants: Plant[] = [];
  const lights: CeilingLight[] = [];
  const routes: Route[] = [];
  for (const element of root.children) {
    const water = element.tagName === "water" && /^water-([1-9]\d*)$/.exec(element.id);
    if (water) {
      const parsed = readWater(root, element, Number(water[1]));
      if (!parsed) return;
      waters.push(parsed);
    }
    if (element.tagName === "box" && element.id === `light-${lights.length + 1}`) {
      const light = readLight(element);
      if (!light) return;
      lights.push(light);
    }
    if (element.matches("box") && element.id.startsWith("platform-")) {
      const [x, y, z] = (element.getAttribute("position") ?? "").split(" ").map(Number);
      const width = Number(element.getAttribute("width"));
      const depth = Number(element.getAttribute("depth"));
      if (![x, y, z, width, depth].every(Number.isFinite) || width <= 0 || depth <= 0) return;
      platforms.push({ kind: "rectangle", x, y, width, depth, elevation: rounded(z + 0.25) });
    }
    if (element.id === `parcel-${parcels.length + 1}`) {
      if (element.tagName === "object") {
        let request: unknown;
        try { request = JSON.parse(element.getAttribute("build") ?? ""); } catch { return; }
        if (!record(request) || typeof request.generator !== "string" || !record(request.parameters) ||
            (request.context !== undefined && !record(request.context))) return;
        const kit = proceduralKitId(request.generator);
        const plugin = kit && levelGenerators[kit];
        if (!kit || !plugin) return;
        const p = request.parameters;
        const at = readPoint3(element.getAttribute("position"));
        const turn = element.hasAttribute("rotation") ? readPoint3(element.getAttribute("rotation")) : [0,0,0];
        if (!at || !turn || turn[0] || turn[1] || typeof p.width !== "number" || typeof p.depth !== "number" ||
            (p.shell !== undefined && p.shell !== "upper-storeys" && p.shell !== "ground-access") ||
            (p.floors !== undefined && typeof p.floors !== "number") ||
            (p.height !== undefined && typeof p.height !== "number") ||
            (request.seed !== undefined && (typeof request.seed !== "number" || !Number.isSafeInteger(request.seed)))) return;
        const extra = Object.fromEntries(Object.entries(p).filter(([name]) =>
          !["width","depth","floors","height","shell","collidable"].includes(name)));
        const procedural: ProceduralPlacement = {kit,origin:[at[0],at[1]],width:p.width,depth:p.depth,
          yaw:turn[2],...(p.shell !== undefined && {shell:p.shell}),...(Object.keys(extra).length && {parameters:extra}),
          ...(request.context && {context:request.context})};
        parcels.push({kind:"building",procedural,outline:proceduralOutline(procedural),elevation:at[2],
          ...(typeof p.floors === "number" && {floors:p.floors}),...(typeof p.height === "number" && {height:p.height}),
          ...(typeof request.seed === "number" && {seed:request.seed}),...(p.collidable === false && {visualOnly:true})});
        continue;
      }
      const kind = element.tagName === "floor" ? "plaza" : element.tagName;
      if (kind !== "slab" && kind !== "roof" && kind !== "plaza" && kind !== "building") return;
      const deck = kind === "slab" || kind === "roof";
      const profile = deck ? root.querySelector(`#${element.id}-outline`) : undefined;
      if (deck && !profile) return;
      let procedural: ProceduralPlacement | undefined;
      const kit = kind === "building" ? proceduralKitId(element.getAttribute("src") ?? "") : undefined;
      const kitDefinition = kit && proceduralKit(kit);
      if (kit && kitDefinition) {
        const position = readPoint3(element.getAttribute("position"));
        const rotation = element.hasAttribute("rotation") ? readPoint3(element.getAttribute("rotation")) : [0, 0, 0];
        const width = Number(element.getAttribute("width"));
        const depth = Number(element.getAttribute("depth"));
        const shell = element.getAttribute("shell") as Shell | null;
        if (!position || !rotation || rotation[0] || rotation[1] ||
            !buildingDimensionFits(width, kitDefinition.width) || !buildingDimensionFits(depth, kitDefinition.depth) ||
            (shell && !kitDefinition.shells?.includes(shell))) return;
        procedural = { kit, origin: [position[0], position[1]], width, depth, yaw: rotation[2] };
        if (shell) procedural.shell = shell;
      }
      const outline = procedural ? proceduralOutline(procedural)
        : readLoop((profile ?? element).getAttribute(kind === "building" ? "footprint" : "points"));
      const elevation = kind === "building" ? Number(element.getAttribute("position")?.split(" ")[2]) : Number(element.getAttribute("elevation"));
      if (!outline || !Number.isFinite(elevation)) return;
      const parcel: Parcel = { kind, outline, elevation };
      if (element.getAttribute("collidable") === "false") parcel.visualOnly = true;
      if (deck) {
        parcel.finish = readFinish(element.getAttribute("material"));
        const thickness = Number(element.getAttribute("thickness"));
        if (!Number.isFinite(thickness) || thickness <= 0) return;
        if (thickness !== 0.25) parcel.thickness = thickness;
        if (element.getAttribute("visible") === "false") parcel.hidden = true;
        const holes: Point[][] = [];
        for (const hole of profile!.children) {
          const loop = hole.tagName === "hole" && readLoop(hole.getAttribute("points"));
          if (!loop) return;
          holes.push(loop);
        }
        if (holes.length) parcel.holes = holes;
      } else if (kind === "plaza") {
        const program = element.getAttribute("program");
        const density = element.getAttribute("density");
        if ((program !== "garden" && program !== "industrial") ||
            (density !== "none" && density !== "sparse" && density !== "standard" && density !== "dense")) return;
        parcel.program = program;
        parcel.density = density;
        const use = element.getAttribute("use");
        if (use === "plaza" || use === "pedestrian" || use === "road" || use === "indoor") parcel.use = use;
        if (use === "road") {
          parcel.road = readRoad(element);
          if (!parcel.road) return;
        }
        if (element.getAttribute("paving") === "quay-stripe") parcel.paving = "quay-stripe";
        const origin = element.getAttribute("paving-origin");
        if (origin !== null) {
          const axes = origin.split(" ").map(Number);
          if (axes.length !== 2 || !axes.every(Number.isFinite)) return;
          parcel.pavingOrigin = axes as Point;
        }
        const angle = element.getAttribute("paving-angle");
        if (angle !== null) {
          const value = Number(angle);
          if (!Number.isFinite(value)) return;
          parcel.pavingAngle = value;
        }
        const thickness = element.getAttribute("thickness");
        if (thickness !== null) {
          const depth = Number(thickness);
          if (!(depth > 0) || !Number.isFinite(depth)) return;
          parcel.thickness = depth;
        }
        if (element.getAttribute("visible") === "false") parcel.hidden = true;
        parcel.finish = readFinish(element.getAttribute("material"));
      } else if (kind === "building") {
        if (element.getAttribute("src") === "@standard/industrial-office.prefab.json") parcel.kit = "industrial";
        const floors = element.getAttribute("floors");
        if (floors !== null || !procedural) {
          parcel.floors = Number(floors);
          if (!Number.isInteger(parcel.floors) || parcel.floors < 1 ||
              (kitDefinition && !buildingDimensionFits(parcel.floors, kitDefinition.floors))) return;
        }
        if (procedural) parcel.procedural = procedural;
        const height = element.getAttribute("height");
        const front = element.getAttribute("front-edge");
        const seed = element.getAttribute("seed");
        const style = element.getAttribute("subtheme");
        if (height !== null) {
          parcel.height = Number(height);
          if (!Number.isFinite(parcel.height) || parcel.height <= 0) return;
        }
        if (front !== null) {
          parcel.frontEdge = Number(front);
          if (!Number.isInteger(parcel.frontEdge) || parcel.frontEdge < 0 || parcel.frontEdge >= outline.length) return;
        }
        if (seed !== null) {
          parcel.seed = Number(seed);
          if (!Number.isInteger(parcel.seed) || parcel.seed < 0 || parcel.seed > maxBuildingSeed) return;
        }
        if (style && Object.hasOwn(officeStyles, style)) parcel.officeStyle = style as keyof typeof officeStyles;
        if (element.getAttribute("entrance") === "false") parcel.closed = true;
      }
      parcels.push(parcel);
    }
    if (element.tagName === "marker") {
      const kind = element.getAttribute("kind");
      const position = (element.getAttribute("position") ?? "").split(" ").map(Number);
      if (!kind || !Object.hasOwn(markerLabels, kind) || position.length !== 3 || !position.every(Number.isFinite)) return;
      markers.push({ kind: kind as Marker["kind"], position: position as Point3 });
    }
    const propId = ["object", "visual-item"].includes(element.tagName) && /^prop-([1-9]\d*)$/.exec(element.id);
    if (propId) {
      const serial = Number(propId[1]);
      if (!Number.isSafeInteger(serial) || serial <= (props.at(-1)?.serial ?? props.length)) return;
      const asset = element.getAttribute("src");
      const position = (element.getAttribute("position") ?? "").split(" ").map(Number);
      const rotation = readPoint3(element.getAttribute("rotation"));
      const axes = (element.getAttribute("scale") ?? "").split(" ").map(Number);
      const [scale] = axes;
      if (!asset?.endsWith(element.tagName === "object" ? ".prefab.json" : ".geometry.json") || position.length !== 3 ||
        !rotation || rotation[0] !== 0 || ![...position, scale].every(Number.isFinite) || scale <= 0 ||
        axes.length !== 3 || axes.some(axis => axis !== scale)) return;
      const prop: Prop = { asset, position: position as Point3, yaw: rotation[2], scale };
      if (serial !== props.length + 1) prop.serial = serial;
      if (rotation[1]) prop.pitch = rotation[1];
      let controls = element.getAttribute("parameters");
      if (element.tagName === "object" && element.hasAttribute("overrides")) {
        try {
          const overrides = JSON.parse(element.getAttribute("overrides")!);
          controls = JSON.stringify(overrides.model.parameters);
          if (JSON.stringify(propConfigOverrides(asset, overrides.model.parameters)) !== JSON.stringify(overrides)) return;
        } catch { return; }
      }
      if (controls !== null) {
        const parameters = readPropParameters(controls);
        if (!parameters) return;
        prop.parameters = parameters;
      }
      const receiver = element.getAttribute("baked-lighting");
      if (receiver !== null) {
        if (receiver !== "surface" && receiver !== "probes") return;
        prop.bakedLighting = receiver;
      }
      const dedicated = element.getAttribute("dedicated-lightmap");
      const density = element.getAttribute("lightmap-texels-per-meter");
      if (dedicated !== null && dedicated !== "true" && dedicated !== "false") return;
      if (dedicated === "true") {
        if (receiver === "probes" || element.getAttribute("dynamic") === "true") return;
        const texelsPerMeter = density === null ? undefined : Number(density);
        if (texelsPerMeter !== undefined && !(texelsPerMeter >= 1 && texelsPerMeter <= 1024)) return;
        prop.dedicatedLightmap = { texelsPerMeter };
      } else if (density !== null) return;
      props.push(prop);
    }
    if (element.tagName === "foliage" && element.id === `plant-${plants.length + 1}`) {
      const plant = readPlant(element);
      if (!plant) return;
      plants.push(plant);
    }
    if (element.tagName === "route") {
      const from = markers.findIndex((_, index) => element.getAttribute("from") === `marker-${index + 1}`);
      const to = markers.findIndex((_, index) => element.getAttribute("to") === `marker-${index + 1}`);
      if (from < 0 || to < 0 || from === to) return;
      routes.push({ from, to });
    }
    const tag = element.tagName;
    const guide = tag === "path" && /^run-([1-9]\d*)-guide$/.exec(element.id);
    if (!guide && tag !== "wall" && tag !== "ramp" && tag !== "stairs") continue;
    const id = guide ? `run-${guide[1]}` : element.id;
    const serial = Number(/^run-([1-9]\d*)$/.exec(id)?.[1]);
    const previous = runs.at(-1)?.serial ?? runs.length;
    if (!Number.isSafeInteger(serial) || serial <= previous) return;
    const edge = root.querySelector(`#${id}-left`);
    const kind: RunKind = tag === "wall" || tag === "stairs" ? tag : edge ? "bridge" : "ramp";
    const path = guide ? element : root.querySelector(`#${id}-axis`);
    const arcElement = path?.querySelector("arc");
    let arc: Arc | undefined;
    let segments: PathSegment[] | undefined;
    let axis: number[][];
    if (arcElement) {
      const [x, y] = (arcElement.getAttribute("center") ?? "").split(" ").map(Number);
      arc = {
        center: [x, y], radius: Number(arcElement.getAttribute("radii")?.split(" ")[0]),
        angle: Number(arcElement.getAttribute("start")), sweep: Number(arcElement.getAttribute("sweep")),
      };
      if (!(arc.radius > 0) || ![x, y, arc.radius, arc.angle, arc.sweep].every(Number.isFinite)) return;
      const levels = (path?.getAttribute("elevation") ?? "").split(" ").map(Number);
      axis = [[...arcPoint(arc, 0), levels[0]], [...arcPoint(arc, 1), levels[1]]];
    } else if (path?.children.length) {
      if (kind !== "ramp") return;
      segments = [];
      for (const child of path.children) {
        const to = readPoint3(child.getAttribute("to"));
        if (!to) return;
        if (child.tagName === "line") segments.push({ to });
        else if (child.tagName === "quadratic") {
          const control = readPoint3(child.getAttribute("controls"));
          if (!control) return;
          segments.push({ to, control });
        } else return;
      }
      axis = [(path.getAttribute("points") ?? "").split(" ").map(Number), segments.at(-1)!.to];
    } else axis = (path?.getAttribute("points") ?? "").split("; ").map(point => point.split(" ").map(Number));
    if (axis.length !== 2 || axis.some(point => point.length !== 3 || !point.every(Number.isFinite))) return;
    const [start, end] = axis as Point3[];
    if (guide) {
      if (!segments) return;
      runs.push({ kind: "ramp", guide: true, serial, start, end, width: 0, segments });
      continue;
    }
    const width = Number(element.getAttribute(kind === "wall" ? "thickness" : "width"));
    if (!Number.isFinite(width) || width <= 0) return;
    const run: Run = { kind, start, end, width, arc };
    if (serial !== runs.length + 1) run.serial = serial;
    if (segments) run.segments = segments;
    if (kind !== "wall") {
      const thickness = Number(element.getAttribute("thickness"));
      if (!(thickness > 0) || !Number.isFinite(thickness)) return;
      if (thickness !== 0.25) run.thickness = thickness;
    }
    if (kind === "stairs") {
      const count = element.getAttribute("count");
      if (count !== null) {
        const value = Number(count);
        if (!Number.isInteger(value) || value < 1 || value > 10000) return;
        run.stairCount = value;
      }
      if (element.getAttribute("underside") === "filled") run.filled = true;
      if (element.getAttribute("visible") === "false") run.hidden = true;
      if (element.getAttribute("collidable") === "false") run.visualOnly = true;
      run.finish = readFinish(element.getAttribute("material"));
    }
    if (kind === "ramp") {
      run.finish = readFinish(element.getAttribute("material"));
      if (element.getAttribute("collidable") === "false") run.visualOnly = true;
      if (element.getAttribute("visible") === "false") run.hidden = true;
    }
    if (kind === "bridge") {
      run.finish = readFinish(element.getAttribute("material"));
      if (edge?.getAttribute("construction") === "parapet") run.parapets = true;
    }
    if (kind === "wall") {
      run.finish = readFinish(element.getAttribute("material"));
      if (element.getAttribute("collidable") === "false") run.visualOnly = true;
      if (element.getAttribute("visible") === "false") run.hidden = true;
      run.height = Number(element.getAttribute("height"));
      if (!Number.isFinite(run.height) || run.height <= 0) return;
      const opening = root.querySelector(`#${id}-doorway`);
      if (opening) {
        const width = Number(opening.getAttribute("width"));
        const height = Number(opening.getAttribute("height"));
        if (!(width > 0 && height > 0 && Number.isFinite(width + height))) return;
        run.doorway = true;
        if (width !== 1.2) run.doorwayWidth = width;
        if (height !== 2.1) run.doorwayHeight = height;
      }
      const openings: WallOpening[] = [];
      for (const element of root.querySelectorAll(`opening[host="${id}"][id^="${id}-opening-"]`)) {
        const [station, center] = (element.getAttribute("center") ?? "").split(" ").map(Number);
        const width = Number(element.getAttribute("width"));
        const height = Number(element.getAttribute("height"));
        if (width <= 0 || height <= 0 || ![station, center, width, height].every(Number.isFinite)) return;
        const glazing = root.querySelector(`glazing[opening="${element.id}"]`);
        const opening: WallOpening = {
          kind: glazing ? "window" : "passage",
          station, sill: rounded(center - height / 2), width, height,
        };
        const collision = glazing?.getAttribute("collidable");
        if (collision && (collision === "true") !== !run.visualOnly) opening.collidable = collision === "true";
        if (glazing?.getAttribute("visible") === "false") opening.hidden = true;
        openings.push(opening);
      }
      if (openings.length) run.openings = openings;
    }
    runs.push(run);
  }
  if (platforms.length) plan.platforms = platforms;
  if (runs.length) plan.runs = runs;
  if (parcels.length) plan.parcels = parcels;
  if (waters.length) plan.waters = waters;
  if (markers.length) plan.markers = markers;
  if (props.length) plan.props = props;
  if (plants.length) plan.plants = plants;
  if (lights.length) {
    plan.lights = lights;
    const finish = readLightMaterial(root.querySelector('material[id="builder-light-panel"]'));
    if (!finish) return;
    if (printLightMaterial(finish) !== printLightMaterial()) plan.lightFinish = finish;
  }
  if (routes.length) plan.routes = routes;
  // Authored edits outside the managed subset, including a changed generated prefab,
  // remain part of the imported document. Regenerate each candidate only once.
  try { if (printLevelPlan(plan).trim() === source.trim()) return plan; } catch { return; }
}
