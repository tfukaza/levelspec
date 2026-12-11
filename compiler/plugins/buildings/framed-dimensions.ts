import type { BuildInput } from "../../studiospec/src/build.ts";

export const left = -7.2;
export const front = -5.2;
export const floorPitch = 3.36;
export const bayPitch = 1.39;
export const baseWidth = 14.4;
export const baseDepth = 10.4;

export function metres(value: number) { return Math.round(value * 1e6) / 1e6; }

function dimension(value: unknown, name: string, base: number, pitch: number, maximum: number): number {
  const number = value === undefined ? base : value;
  if (typeof number === "number" && Number.isFinite(number)) {
    const step = Math.round((number - base) / pitch);
    if (step >= 0 && step <= maximum && Math.abs(metres(base + step * pitch) - number) < 1e-6) return step;
  }
  throw Error(`Framed Window office ${name} must be ${base}–${metres(base + pitch * maximum)} m in ${pitch} m increments.`);
}

export function framedDimensions({ parameters, seed }: BuildInput) {
  const extraBays = dimension(parameters.width, "width", baseWidth, bayPitch, 6);
  const depthSteps = dimension(parameters.depth, "depth", baseDepth, 1.3, 5);
  const heightFloors = parameters.height === undefined ? undefined : 2 + dimension(parameters.height, "height", 13.39, floorPitch, 7);
  const floors = parameters.floors === undefined ? heightFloors ?? 4 + Math.max(0, Math.min(0xffffffff, seed)) % 3 : parameters.floors;
  if (typeof floors !== "number" || !Number.isInteger(floors) || floors < 2 || floors > 9) {
    throw Error("Framed Window office needs 2–9 office floors above the lobby.");
  }
  if (heightFloors !== undefined && heightFloors !== floors) throw Error("Framed Window office floor count disagrees with its height.");
  const shell = parameters.shell ?? "solid";
  if (shell !== "solid" && shell !== "ground-access" && shell !== "upper-storeys") {
    throw Error("Framed Window office shell must be solid, ground-access or upper-storeys.");
  }
  const width = metres(baseWidth + extraBays * bayPitch);
  const depth = metres(baseDepth + depthSteps * 1.3);
  const roof = metres(20.11 + (floors - 4) * floorPitch);
  return { width, depth, extraBays, floors, shell, roof } as const;
}
