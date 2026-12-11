import { buildingDimensions } from "./dimensions.ts";
import type { BuildInput } from "../../studiospec/src/build.ts";
import type { ObjectDefinition, Prefab, Vector3 } from "../../studiospec/src/prefab.ts";

export const narrowSteppedGenerator = "construction.narrow-stepped";
const limits = buildingDimensions["narrow-stepped-midrise"];
const kit = "@standard/tokyo-office/narrow-kit/";
const pairedVents = "@standard/tokyo-office/dark-ribbon-kit/paired-roof-vents.geometry.json";
const pitch = 3.2;
const podium = 3.75;
function mm(n: number) { return Math.round(n * 1000) / 1000; }

function model(id: string, part: string, position: Vector3, count = 1): ObjectDefinition {
  const src = part.startsWith("@") ? part : `${kit}${part}.geometry.json`;
  const repeat = count > 1 ? { repeat: { count, step: [0, 0, pitch] } } : {};
  return { id, transform: { position }, components: [{ id: "visual", type: "render.model", config: { src, lighting: "probes", ...repeat } }] };
}

interface Solid { id: string; min: Vector3; max: Vector3 }
type Bounds = [Vector3, Vector3];

function collider(id: string, boxes: Bounds[], rotation?: Vector3, position?: Vector3): ObjectDefinition {
  return { id, ...(rotation && position ? { transform: { rotation, position } } : {}), components: [{
    id: "solid", type: "collision.boxes", config: {
      boxes: boxes.map(([min, max]) => ({
        center: min.map((v, axis) => (mm(v) + mm(max[axis])) / 2),
        size: min.map((v, axis) => mm(max[axis] - v)),
      })),
    },
  }] };
}

/** Native stock podium, decomposed into boxes around its west and rear service-door recesses. */
const ground: Solid[] = [
  { id: "west-wing", min: [-6.7, -5.3, 0.23], max: [-3.46, -3.12, podium] },
  { id: "rear-center", min: [-6.45, -3.12, 0.23], max: [5.22, 5.114, podium] },
  { id: "west-wall-south", min: [-6.7, -3.12, 0.23], max: [-6.45, 3.16, podium] },
  { id: "west-wall-north", min: [-6.7, 4.21, 0.23], max: [-6.45, 5.114, podium] },
  { id: "west-service-head", min: [-6.7, 3.16, 2.81], max: [-6.45, 4.21, podium] },
  { id: "rear-wall-west", min: [-6.7, 5.114, 0.23], max: [-4.73, 5.3, podium] },
  { id: "rear-service-head", min: [-4.73, 5.114, 2.75], max: [-3.4, 5.3, podium] },
  { id: "rear-wall-east", min: [-3.4, 5.114, 0.23], max: [5.22, 5.3, podium] },
  { id: "foundation", min: [-6.825, -5.43, -0.04], max: [6.825, 5.43, 0.23] },
  { id: "front-pier", min: [5.29, -5.3, 0.23], max: [6.7, -4.7, podium] },
  { id: "front-lintel", min: [-3.46, -5.3, 3.3], max: [5.29, -4.88, podium] },
  { id: "return-pier", min: [5.22, 4.54, 0.23], max: [6.7, 5.3, podium] },
  { id: "return-glazing", min: [6.41, -4.7, 0.46], max: [6.46, 4.54, 3.11] },
  { id: "return-head", min: [6.35, -4.7, 3.11], max: [6.7, 4.54, podium] },
  { id: "return-sill", min: [6.35, -4.7, 0.23], max: [6.7, 4.54, 0.49] },
  { id: "entry-closed-glazing", min: [-3.46, -5.106, 0.49], max: [5.29, -5.02, 3.3] },
  { id: "lobby-floor", min: [-3.57, -5.116, 0.23], max: [5.11, -2.956, 0.49] },
  { id: "return-floor", min: [5.11, -5.116, 0.23], max: [6.57, 4.585, 0.49] },
  { id: "threshold", min: [1.44, -5.166, 0.49], max: [3.63, -5.013, 0.504] },
  { id: "canopy", min: [0.67, -6.14, 3.294], max: [4.56, -5.03, 3.498] },
  { id: "entry-apron", min: [0.16, -6.076, 0], max: [4.98, -5.43, 0.19] },
  { id: "entry-middle-tread", min: [0.781, -5.86, 0], max: [4.511, -5.6, 0.341] },
  { id: "entry-top-tread", min: [0.781, -5.6, 0], max: [4.511, -5.116, 0.49] },
  { id: "rail-street-post", min: [4.233, -5.985, 0.19], max: [4.267, -5.951, 1.092] },
  { id: "rail-upper-post", min: [4.233, -5.343, 0.49], max: [4.267, -5.309, 1.395] },
];

function collision(roof: number, upper: boolean, vents: boolean): ObjectDefinition {
  const deck = mm(roof + 0.22);
  const boxes: Bounds[] = [
    [[-6.7, -5.3, podium], [6.7, 5.3, roof]],
    [[-6.74, -5.34, roof], [6.74, 5.34, deck]],
    [[-6.74, -5.34, deck], [6.74, -5.14, deck + 0.53]],
    [[-6.74, 5.14, deck], [6.74, 5.34, deck + 0.53]],
    [[-6.74, -5.14, deck], [-6.54, 5.14, deck + 0.53]],
    [[6.54, -5.14, deck], [6.74, 5.14, deck + 0.53]],
    [[-4.12, 0.1, deck], [1.73, 4.1, roof + 3.34]],
    [[-4.21, 0.02, roof + 3.34], [1.81, 4.18, roof + 3.49]],
    [[-5.68, -3.63, deck], [-5.4, -3.41, deck + 0.2]],
  ];
  if (vents) {
    for (const x of [1.73, 3.39]) boxes.push([[x, 0.46, deck], [x + 0.442, 0.9, deck + 0.58]]);
  } else {
    boxes.push([[1.73, 0.46, deck], [4.53, 3.08, deck + 1.85]],
      [[1.73, 0.39, deck + 1.85], [4.6, 3.15, deck + 1.98]]);
  }
  const root = collider("collision", boxes);
  if (upper) return root;
  const parts = ground.map(({ id, min, max }) => collider(id, [[min, max]]));
  for (const [i, [from, to, top]] of [[0, 0.55, 0.463], [0.55, 0.83, 0.309], [0.83, 1.11, 0.154]].entries()) {
    parts.push(collider(`rear-stoop-${i}`, [[[-4.83, 5.07 + from, 0], [-3.3, 5.07 + to, top]]]),
      collider(`west-stoop-${i}`, [[[-6.405 - to, 2.974, 0], [-6.405 - from, 4.264, top]]]));
  }
  for (const [i, [y0, z0, y1, z1]] of [[-6.06, 1.092, -5.90, 1.092], [-5.90, 1.092, -5.46, 1.395], [-5.46, 1.395, -5.13, 1.395]].entries()) {
    const angle = Math.atan2(z1 - z0, y1 - y0);
    parts.push(collider(`handrail-${i}`, [[[0, 0, 0], [0.046, Math.hypot(z1 - z0, y1 - y0), 0.046]]],
      [angle * 180 / Math.PI, 0, 0], [4.227, mm(y0 + 0.023 * Math.sin(angle)), mm(z0 - 0.023 * Math.cos(angle))]));
  }
  root.children = parts;
  return root;
}

/** The generator only selects sources, placements and colliders. All finish and mesh detail comes from the active kit. */
export function buildNarrowStepped({ parameters, context, seed, signal }: BuildInput): Prefab {
  signal.throwIfAborted();
  for (const key of Object.keys(parameters)) {
    if (!["floors", "height", "width", "depth", "shell", "roofUnit", "collidable"].includes(key)) throw Error(`Unknown Narrow Stepped parameter ${key}.`);
  }
  if (Object.keys(context).length) throw Error("Narrow Stepped uses a fixed local footprint.");
  if ((parameters.width ?? limits.width.min) !== limits.width.min || (parameters.depth ?? limits.depth.min) !== limits.depth.min) {
    throw Error("Narrow Stepped uses a 13.40 × 10.60 m footprint.");
  }
  const height = parameters.height;
  const fromHeight = typeof height === "number" ? Math.round((height - 8.9) / pitch) : undefined;
  const floors = parameters.floors === undefined ? fromHeight ?? 8 + Math.max(0, seed) % 4 : parameters.floors;
  if (typeof floors !== "number" || !Number.isSafeInteger(floors) || floors < limits.floors.min || floors > limits.floors.max ||
      (height !== undefined && height !== mm(8.9 + floors * pitch))) {
    throw Error("Narrow Stepped requires at least three 3.20 m courses and a matching height of 8.90 m plus their rise.");
  }
  const shell = parameters.shell ?? "solid";
  const unit = parameters.roofUnit ?? "equipment";
  if (shell !== "solid" && shell !== "upper-storeys") throw Error("Narrow Stepped shell must be solid or upper-storeys.");
  if (unit !== "equipment" && unit !== "paired-vents") throw Error("Unknown Narrow Stepped roof unit.");
  if (parameters.collidable !== undefined && typeof parameters.collidable !== "boolean") throw Error("Expected boolean collidable.");
  const upper = shell === "upper-storeys", vents = unit === "paired-vents";
  const header = mm(podium + floors * pitch), roof = mm(header + 1.66);
  const children: ObjectDefinition[] = [];
  if (!upper) {
    for (const id of ["ground-foundation", "ground-podium", "ground-approach", "ground-canopy", "ground-front-glazing",
      "ground-return-glazing", "ground-lobby", "ground-entry-services", "ground-service-doors"]) {
      children.push(model(id, id, [0, 0, 0]));
    }
  }
  children.push(model("upper-course", "upper-course", [0, 0, podium], floors),
    model("upper-spandrel-course", "upper-spandrel-course", [0, 0, podium], floors - 1),
    model("upper-header", "upper-header", [0, 0, header]));
  for (const id of ["roof-deck", "roof-overrun", "roof-services"]) children.push(model(id, id, [0, 0, roof]));
  children.push(model("roof-main-unit", vents ? pairedVents : "roof-equipment", [1.73, 0.46, mm(roof + 0.22)]));
  if (parameters.collidable !== false) children.push(collision(roof, upper, vents));
  return { format: "studiospec-prefab", version: 1, root: { id: "narrow-stepped-midrise", children } };
}
