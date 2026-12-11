import type { Edge, Point, polyline } from "./geometry.ts";
import type { stoaMetricKit } from "./metric-kit.ts";
import type { PlazaRoute } from "./plan-types.ts";

export type Walk = ReturnType<typeof polyline>;
export type MetricKit = typeof stoaMetricKit;
export interface GardenContext {
  scale: number;
  depth: number;
  inset: number;
  metricKit?: MetricKit;
  axes: number[];
  edgeCoverage: number;
  seats: number;
}

export interface GardenForm {
  kind: string;
  depth: number;
  polygon: Point[];
  treeRows?: Point[][];
}

export interface GardenPlanting {
  pointFits(point: Point): boolean;
  fits(polygon: Point[]): boolean;
  full(): boolean;
  add(form: GardenForm): void;
}

export interface BridgeLanding {
  bridge: Edge;
  landing: Edge;
  bridgeWidth: number;
  landingWidth: number;
  thresholdLength: number;
}
export function hasBridgeLanding(treatment: PlazaRoute["treatment"]): treatment is PlazaRoute["treatment"] & BridgeLanding {
  return treatment.bandLayout === "bridge-landing" && treatment.bridge?.length === 2 && treatment.landing?.length === 2
    && treatment.bridgeWidth !== undefined && treatment.landingWidth !== undefined && treatment.thresholdLength !== undefined;
}
