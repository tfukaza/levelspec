import type { Point } from "./geometry.ts";

export type Program = "garden" | "industrial";
export const gardenStyles = {
  auto: "Automatic", lawn: "Lawn & deck", grove: "Grove grid", mosaic: "Angular gardens",
  islands: "Rounded islands", promenade: "Edge gardens",
};
export type GardenStyle = keyof typeof gardenStyles;

/** Compact gate names for the drawing, controls and machine-readable plan. */
export function entranceLabel(index: number) {
  return "ABCDEFGHIJKLMNOPQRSTUVWXYZ"[index] ?? String(index + 1);
}
export type Density = "none" | "sparse" | "standard" | "dense";
export type PavingFrame = {origin: Point; rotationRadians: number};

/** Survey coordinates and dimensions are in right-handed XY metres; rotations are radians. */
export interface PlazaParcelRequest {
  id: string;
  boundary: Point[];
  /** A garden may have any number of entrances. A vehicle lane needs a pair. */
  entrances?: Point[];
  centerline?: Point[];
  walkGates?: [Point, Point][];
  keepClear?: [Point, Point][];
  program: Program;
  seed: number;
  density: Density;
  elevation?: number;
  pathWidth?: number;
  gardenStyle?: GardenStyle;
  yardProgram?: "logistics" | "port" | "utilities" | "workshop";
  courtMode?: "none" | "parking" | "offloading";
  roadShape?: "direct" | "sweep" | "offset";
  plotShape?: "site" | "rounded" | "chamfered";
  metricKit?: "stoa";
  pavingFrame?: PavingFrame;
  surfaceMaterial?: string;
  floorPattern?: "auto" | "staggered" | "bands" | "concrete";
}

export type LayoutOptions = Omit<PlazaParcelRequest, "id" | "program" | "elevation" | "entrances"> & {
  theme: "industrial-yard" | "stoa-plaza";
  entrances: Point[];
  longestSide: number;
  pathWidth: number;
  circulation?: "crossing" | "open";
};

export interface PlazaProp {
  role: string;
  region: string;
  center: Point;
  rotationRadians: number;
  footprint: Point[];
  crownDiameter?: number;
  crownForm?: string;
  stall?: string;
  canopy?: string;
  finish?: string;
}

export interface Marking {
  role: string;
  owner?: string;
  points?: Point[];
  runs?: Point[][];
  polygon?: Point[];
  width?: number;
}

export interface FloorPattern {
  asset?: string;
  surface?:string;
  kind?: string;
  panel?: Point;
  origin?: Point;
  rotationRadians?: number;
  stagger?: number;
  surfaceMaterial?: string;
  baseMaterial?: string;
  fields?: {polygon: Point[]}[];
  palette?: string[];
  tile?: Point;
  tones?: number[];
  joint?: {color: string; width: number};
  insets?: {center: Point; rotationRadians: number; size: Point; kind: string; fill:string; frame:{width:number;color:string}; bars:{pitch:number;length:number;skew:number;width:number;color:string}}[];
  accessPlates?: {centers: Point[]; size: Point};
}

export interface Region {
  form?:string; plotShape?:string; serves?:string|string[]; access?:Point[];
  id: string;
  role: string;
  polygon: Point[];
  pattern?: FloorPattern;
  surface?: FloorPattern;
  drainLine?: Point[];
  workPad?: Point[];
  roadShoulder?: {approach: Point[]; sides:number[]; clearance?:number};
  curb?: {width: number; runs: number[][]};
  outerEdges?: Point[][];
  stalls?: {id: string; polygon: Point[]}[];
}

export interface Decal {
  asset: string;
  owner: string;
  size: Point;
  center: Point;
  rotationRadians: number;
  corners?: number[];
  number?: number;
  label?: string;
}

export interface PlazaRoute {
  role: string;
  centerline: Point[];
  surveyCenterline?: Point[];
  width: number;
  fittedStyle: string;
  court?: string;
  treatment: {
    kind: string;
    edgeWidth: number;
    decoratedWidth?: number;
    surface?: string;
    workingApron?: boolean;
    apronOpenings?: Point[][];
    bandLayout?: string;
    bridge?: Point[];
    landing?: Point[];
    bridgeWidth?: number;
    landingWidth?: number;
    jointSpacing?: number;
    thresholdLength?: number;
  };
}

/** The blueprint and world builder consume this same fitted record. */
export interface PlazaLayout {
  version: 1;
  frame: {unit: string; up: string; origin: string; rotation: string};
  theme: LayoutOptions["theme"];
  seed: number;
  parameters: Partial<LayoutOptions> & Pick<LayoutOptions, "longestSide" | "density">;
  boundary: Point[];
  entrances: {id: string; position: Point}[];
  perimeter: {width: number; runs: Point[][]} | null;
  route: PlazaRoute | null;
  /** Paths from individual gates to the common garden junction in plan meters. */
  walks?: Point[][];
  props: PlazaProp[];
  regions: Region[];
  markings: Marking[];
  decals?: Decal[];
  parcel?: {id: string; placement: [number,number,number]};
}
