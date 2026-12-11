export type BuildingDimension = { min: number; step?: number; max?: number };
export type Shell = "ground-access" | "upper-storeys";
export type BuildingDimensions = {
  width: BuildingDimension;
  depth: BuildingDimension;
  floors: BuildingDimension;
  shells?: readonly Shell[];
};

export const buildingDimensions = {
  "framed": {
    width: { min: 14.4, step: 1.39, max: 22.74 },
    depth: { min: 10.4, step: 1.3, max: 16.9 }, floors: { min: 2, step: 1, max: 9 },
    shells: ["ground-access", "upper-storeys"],
  },
  "dark-ribbon-office": {
    width: { min: 13.66, step: 1.71, max: 22.21 },
    depth: { min: 16.88, step: 1.3, max: 22.08 }, floors: { min: 3, step: 1, max: 9 },
  },
  "banded-corner": {
    width: { min: 32, step: 4.08, max: 40.16 },
    depth: { min: 24, step: 4.08, max: 32.16 }, floors: { min: 3, step: 1, max: 6247 }, shells: ["upper-storeys"],
  },
  "screened-service-midrise": {
    width: { min: 9.9 }, depth: { min: 10.7 },
    floors: { min: 6, step: 1, max: 9 }, shells: ["upper-storeys"],
  },
  "narrow-stepped-midrise": {
    width: { min: 13.4 }, depth: { min: 10.6 },
    floors: { min: 3, step: 1, max: 49999 }, shells: ["upper-storeys"],
  },
  "external-stair-block": {
    width: { min: 15.7 }, depth: { min: 12.67 },
    floors: { min: 3, step: 1, max: 2083 }, shells: ["upper-storeys"],
  },
  "teal-tower": {
    width: { min: 62, step: 3.06 }, depth: { min: 41.5, step: 1.53 },
    floors: { min: 4, step: 1, max: 49999 }, shells: ["upper-storeys"],
  },
} satisfies Record<string, BuildingDimensions>;

/** Return the number of modules beyond the stock size, or -1 for an unsupported dimension. */
export function dimensionSteps(value: unknown, { min, step, max }: BuildingDimension): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return -1;
  if (step === undefined) return value === min ? 0 : -1;
  const count = Math.round((value - min) / step);
  const snapped = Math.round((min + count * step) * 1e6) / 1e6;
  return count >= 0 && (max === undefined || snapped <= max) && Math.abs(value - snapped) < 1e-6 ? count : -1;
}

export function buildingDimensionFits(value: number, limit: BuildingDimension): boolean {
  return dimensionSteps(value, limit) >= 0;
}
