import { buildingDimensions } from "./dimensions.ts";
import type { BuildInput } from "../../studiospec/src/build.ts";
import type { ObjectDefinition, Prefab, Vector3 } from "../../studiospec/src/prefab.ts";
import type { ModelGuide, Point2 } from "../../studiospec/src/model-guide.ts";
import podiumRecipe from "../../crates/engine/src/studiospec/assets/tokyo-office/teal-kit/podium.geometry.json" with { type: "json" };
import { cleanOutline, entrance, fit, insetWing, paving, sampleWing, wingGuide, type Wing } from "./teal-plan.ts";
import { collisionOverrides } from "./collision-overrides.ts";

export const tealTowerGenerator = "construction.teal-tower";
const limits = buildingDimensions["teal-tower"];
const kit = "@standard/tokyo-office/teal-kit/",
  framed = "@standard/tokyo-office/framed-kit/",
  ribbon = "@standard/tokyo-office/dark-ribbon-kit/";
const shoulder = 10.98,
  pitch = 3.72;

function tiled(value: unknown, base: number, step: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw Error("Expected a finite Teal Tower dimension.");
  const n = (value - base) / step;
  if (n < -1e-6 || Math.abs(n - Math.round(n)) > 1e-6)
    throw Error("Teal Tower adds 3.06 m width bays and 1.53 m depth bays.");
  return Math.round(n) * step;
}
/** A pair of independently fitted curtain-wall wings anchored to a fixed street entrance and lift core. */
export function buildTealTower({ parameters, context, seed, signal }: BuildInput): Prefab {
  signal.throwIfAborted();
  for (const k of Object.keys(parameters))
    if (
      ![
        "width",
        "depth",
        "floors",
        "height",
        "shell",
        "planter",
        "roofUnit",
        "collidable",
        "terminalDistance",
      ].includes(k)
    )
      throw Error("Unknown Teal Tower parameter " + k);
  const width = tiled(parameters.width ?? limits.width.min, limits.width.min, limits.width.step),
    depth = tiled(parameters.depth ?? limits.depth.min, limits.depth.min, limits.depth.step);
  const inferred =
    typeof parameters.height === "number" ? Math.round((parameters.height - 176.44) / pitch) + 39 : undefined;
  const floors = parameters.floors ?? inferred ?? 39;
  if (
    typeof floors !== "number" ||
    !Number.isInteger(floors) ||
    floors < limits.floors.min ||
    floors > limits.floors.max ||
    (parameters.height !== undefined &&
      (typeof parameters.height !== "number" ||
        Math.abs(parameters.height - (176.44 + (floors - 39) * pitch)) > 1e-6))
  )
    throw Error("Teal Tower needs four or more 3.72 m courses and matching height.");
  const shell = parameters.shell ?? "solid",
    distance = parameters.terminalDistance ?? 700;
  if (shell !== "solid" && shell !== "upper-storeys") throw Error("Unsupported Teal Tower shell.");
  if (typeof distance !== "number" || !(distance >= 0 && distance <= 1e6))
    throw Error("Invalid terminal LOD distance.");
  const upper = shell === "upper-storeys",
    overrides = collisionOverrides(context),
    planter = parameters.planter ?? "stock",
    roofUnit = parameters.roofUnit ?? "mechanical";
  if (overrides && upper) throw Error("Author a hybrid podium's collision as independent game objects.");
  if (parameters.collidable !== undefined && typeof parameters.collidable !== "boolean")
    throw Error("Expected boolean collidable.");
  if (!["stock", "framed", "reception"].includes(String(planter)) || (upper && planter !== "stock"))
    throw Error("Unsupported Teal Tower planter seat.");
  if (roofUnit !== "mechanical" && roofUnit !== "paired-vents")
    throw Error("Unsupported Teal Tower rooftop equipment.");
  const rise = (floors - 39) * pitch,
    collision = parameters.collidable !== false && !overrides;
  const children: ObjectDefinition[] = [],
    near: string[] = [],
    solids: ObjectDefinition[] = [];
  const parametersFar: Record<string, unknown> = {
    shoulder,
    rise,
    hasPodium: !upper,
    hasMainUnit: roofUnit === "mechanical",
  };
  function item(
    id: string,
    key: string,
    position: Vector3,
    options: { params?: Record<string, unknown>; yaw?: number; guide?: ModelGuide; covered?: boolean } = {},
  ) {
    const { params, yaw, guide, covered = true } = options;
    children.push({
      id,
      transform: { position, ...(yaw && { rotation: [0, 0, yaw] as Vector3 }) },
      components: [
        {
          id: "visual",
          type: "render.model",
          config: {
            src: (key.startsWith("@") ? key : kit + key) + ".geometry.json",
            lighting: "probes",
            ...(params && { parameters: params }),
            ...(guide && { guide }),
          },
        },
      ],
    });
    if (covered) near.push(id);
  }
  const podiumControls: Record<string, unknown> = { entryPlanter: planter === "stock" };
  for (const wing of ["west", "east"] as Wing[]) {
    const west = wing === "west",
      guide = wingGuide(wing, width, depth);
    const regular = floors - (west ? 1 : 3),
      partial = west ? 1.76 : 2.6,
      crownHeight = west ? 13.2 : 12.5,
      coping = west ? 0.33 : 0.32;
    const regularTop = shoulder + regular * pitch,
      mainTop = regularTop + partial,
      crownBase = mainTop + 1.3,
      crownTop = crownBase + crownHeight;
    const outline = sampleWing(guide, 0.02);
    function reveal(ring: Point2[]): Point2[] {
      return ring.map(([x, y]) => [x * 0.978 + (west ? -16.5 : 16) * 0.022, y * 0.984]);
    }
    function facade(role: string, z: number, courses: number, courseHeight: number, glazing: string) {
      item(wing + "-" + role, "curtain-wall", [0, 0, z], {
        guide,
        params: { courses, courseHeight, glazing, seed: Math.min(4294967295, Math.max(0, seed)) },
      });
    }
    facade("office", shoulder, regular, pitch, "vision");
    facade("upper-office", regularTop, 1, partial, "vision");
    facade("crown", crownBase, 4, crownHeight / 4, "crown");
    function slab(role: string, points: Point2[], top: number, height: number, finish: string) {
      item(wing + "-" + role, "envelope-course", [0, 0, top - height], { params: { points, height, finish } });
    }
    slab("shoulder", outline, shoulder, 0.64, "stone");
    slab("cap", outline, mainTop + 0.1, 0.1, "roof");
    slab("shadow-band", reveal(outline), crownBase, 1.3, "shadow");
    slab("coping", outline, crownTop + coping, coping, "stone");
    if (collision) {
      const bottom = upper ? shoulder - 0.64 : 0;
      solids.push({
        id: wing + "-envelope",
        transform: { position: [0, 0, bottom] },
        components: [
          {
            id: "solid",
            type: "collision.prism",
            config: { points: sampleWing(guide, 0.01), depth: crownTop + coping - bottom },
          },
        ],
      });
    }
    if ((width || depth) && !upper)
      for (const suffix of ["Plan", "Plinth"] as const) {
        const key = (wing + suffix) as "westPlan" | "eastPlan" | "westPlinth" | "eastPlinth";
        podiumControls[key] = podiumRecipe.parameters[key].default.map((p) =>
          fit(wing, p as Point2, width, depth),
        );
      }
    if (distance) {
      const ring = cleanOutline(sampleWing(guide, 0.15));
      Object.assign(parametersFar, {
        [wing + "Outline"]: ring,
        [wing + "Reveal"]: reveal(ring),
        [wing + "MainTop"]: mainTop,
        [wing + "CrownBase"]: crownBase,
        [wing + "CrownTop"]: crownTop,
        [wing + "Coping"]: coping,
      });
      if (!upper) {
        const podium = insetWing(ring, west ? 2.8 : 2.25);
        parametersFar[wing + "Podium"] = podium;
        parametersFar[wing + "Entrance"] = west
          ? entrance(podium, -22.29, -13.84, -14.8)
          : entrance(podium, 10.99, 17.01, -13.55);
        parametersFar[wing + "Paving"] = paving(ring);
      }
    }
  }
  function block(id: string, position: Vector3, size: Vector3, finish: string) {
    const [width, depth, height] = size;
    item(id, "building-block", position, { params: { width, depth, height, finish } });
    if (collision)
      solids.push({
        id,
        transform: { position },
        components: [
          { id: "solid", type: "collision.boxes", config: { boxes: [{ size, center: size.map((n) => n / 2) }] } },
        ],
      });
  }
  const bottom = upper ? shoulder : 0;
  block("central-link", [-2.05, -13.8, bottom], [3.28, 28.2, 154.55 + rise - bottom], "shadow");
  block("lift-head-house", [-8.2, -4.5, 161.33 + rise], [14.1, 14.25, 13.6], "penthouse");
  block("roof-canopy-reveal", [-8.9, -5.2, 174.75 + rise], [15.6, 15.7, 0.63], "shadow");
  block("projecting-roof-canopy", [-12.45, -8.7, 175.38 + rise], [22.7, 22.6, 1.06], "stone");
  block("west-ventilation-plant", [-26.85, -9.4, 168.93 + rise], [9.1, 13.2, 2.25], "penthouse");
  item(
    "roof-main-unit",
    roofUnit === "mechanical" ? framed + "roof-mechanical-unit" : ribbon + "paired-roof-vents",
    [16, 4.8, 161.62 + rise],
    { covered: roofUnit === "mechanical" },
  );
  for (let level = 1; level <= floors - 3; level++) {
    const z = shoulder + level * pitch - 0.22;
    item("front-ledge-" + level, "channel-ledge", [-2.55, -16.35, z]);
    item("rear-ledge-" + level, "channel-ledge", [1.45, 16.22, z], { yaw: 180 });
  }
  if (!upper) {
    item("podium", "podium", [0, 0, 0], { params: podiumControls });
    if (planter !== "stock")
      item(
        "entry-planter",
        planter === "framed" ? framed + "entry-planter" : ribbon + "reception-planter",
        [-10.45, planter === "framed" ? -22.2 : -22.33, 0.02],
        { covered: false },
      );
  }
  if (parameters.collidable !== false) children.push({ id: "physics", children: overrides ?? solids });
  if (distance)
    item("terminal-envelope", "terminal-envelope", [0, 0, 0], { params: parametersFar, covered: false });
  return {
    format: "studiospec-prefab",
    version: 1,
    root: {
      id: "teal-tower",
      children,
      ...(distance && {
        components: [
          { id: "terminal-lod", type: "render.lod", config: { near, far: "terminal-envelope", distance } },
        ],
      }),
    },
  };
}
