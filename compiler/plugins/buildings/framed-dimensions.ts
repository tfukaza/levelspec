import { buildingDimensions, dimensionSteps } from "./dimensions.ts";
import type { BuildInput } from "../../studiospec/src/build.ts";

const limits = buildingDimensions.framed;
export const left = -7.2;
export const front = -5.2;
export const floorPitch = 3.36;
export const bayPitch = limits.width.step;
export const baseWidth = limits.width.min;
export const baseDepth = limits.depth.min;

export function metres(value: number) { return Math.round(value * 1e6) / 1e6; }

function dimension(value: unknown, name: string, limit: { min: number; max: number; step: number }): number {
  const count = dimensionSteps(value === undefined ? limit.min : value, limit);
  if (count >= 0) return count;
  throw Error(`Framed Window office ${name} must be ${limit.min}–${limit.max} m in ${limit.step} m increments.`);
}

export function framedDimensions({ parameters, seed }: BuildInput) {
  const extraBays = dimension(parameters.width, "width", limits.width);
  const depthSteps = dimension(parameters.depth, "depth", limits.depth);
  const heightFloors = parameters.height === undefined ? undefined : 2 + dimension(parameters.height, "height", { min: 13.39, max: 36.91, step: floorPitch });
  const floors = parameters.floors === undefined ? heightFloors ?? 4 + Math.max(0, Math.min(0xffffffff, seed)) % 3 : parameters.floors;
  if (typeof floors !== "number" || !Number.isInteger(floors) || floors < limits.floors.min || floors > limits.floors.max) {
    throw Error("Framed Window office needs 2–9 office floors above the lobby.");
  }
  if (heightFloors !== undefined && heightFloors !== floors) throw Error("Framed Window office floor count disagrees with its height.");
  const shell = parameters.shell ?? "solid";
  if (shell !== "solid" && shell !== "ground-access" && shell !== "upper-storeys") {
    throw Error("Framed Window office shell must be solid, ground-access or upper-storeys.");
  }
  const width = metres(baseWidth + extraBays * bayPitch);
  const depth = metres(baseDepth + depthSteps * limits.depth.step);
  const roof = metres(20.11 + (floors - 4) * floorPitch);
  return { width, depth, extraBays, floors, shell, roof } as const;
}
