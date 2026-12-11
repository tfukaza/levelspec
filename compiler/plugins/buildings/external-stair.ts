import { buildingDimensions } from "./dimensions.ts";
import type { BuildInput } from "../../studiospec/src/build.ts";
import type { ObjectDefinition, Prefab, Vector3 } from "../../studiospec/src/prefab.ts";
import { collisionOverrides } from "./collision-overrides.ts";
import { externalStairPhysics } from "./external-stair-physics.ts";

export const externalStairGenerator = "construction.external-stair";
const limits = buildingDimensions["external-stair-block"];
const kit = "@standard/tokyo-office/external-stair-kit/",
  frontage = "@standard/tokyo-office/frontage/";
const pitch = 4.25,
  podium = 3.02;
const metres = (v: number) => Math.round(v * 1e6) / 1e6;

/** Two exposed switchbacks share a façade kit and advance by one complete return flight per storey. */
export function buildExternalStair({ parameters, context, seed, signal }: BuildInput): Prefab {
  signal.throwIfAborted();
  for (const key of Object.keys(parameters))
    if (!["width", "depth", "floors", "height", "shell", "roofUnit", "collidable"].includes(key))
      throw Error("Unknown External Stair parameter " + key);
  if ((parameters.width ?? limits.width.min) !== limits.width.min || (parameters.depth ?? limits.depth.min) !== limits.depth.min)
    throw Error("External Stair footprint is 15.70 by 12.67 m.");
  const { height } = parameters,
    inferred = typeof height === "number" ? Math.round((height - 7.53) / pitch) : undefined;
  const floors = parameters.floors ?? inferred ?? 7 + (Math.max(0, seed) % 4);
  if (
    typeof floors !== "number" ||
    !Number.isInteger(floors) ||
    floors < limits.floors.min ||
    floors > limits.floors.max ||
    (height !== undefined && height !== metres(7.53 + floors * pitch))
  )
    throw Error("Expected at least three 4.25 m switchback courses and matching height.");
  const shell = parameters.shell ?? "solid",
    roofUnit = parameters.roofUnit ?? "chiller";
  if (shell !== "solid" && shell !== "upper-storeys") throw Error("Unsupported External Stair shell.");
  if (roofUnit !== "chiller" && roofUnit !== "paired-vents")
    throw Error("Unsupported External Stair roof equipment.");
  if (parameters.collidable !== undefined && typeof parameters.collidable !== "boolean")
    throw Error("Expected boolean collidable.");
  const overrides = collisionOverrides(context),
    upper = shell === "upper-storeys",
    last = floors * pitch,
    deck = metres(last + 4.95);
  const children: ObjectDefinition[] = [];
  function part(
    id: string,
    key = id,
    z = 0,
    options: {
      position?: Vector3;
      parameters?: Record<string, unknown>;
      count?: number;
      step?: Vector3;
      localBatch?: boolean;
    } = {},
  ) {
    const { position = [0, 0, z], parameters, count, step = [0, 0, pitch], localBatch } = options;
    const src = (key.startsWith("@") ? key : kit + key) + ".geometry.json";
    children.push({
      id,
      transform: { position: position.map(metres) as Vector3 },
      components: [
        {
          id: "visual",
          type: "render.model",
          config: {
            src,
            lighting: "probes",
            ...(parameters && { parameters }),
            ...(count && { repeat: { count, step } }),
            ...(localBatch && { localBatch }),
          },
        },
      ],
    });
  }
  if (!upper) {
    for (const id of [
      "ground-base",
      "ground-side-walls",
      "ground-rear-entry",
      "ground-service-panel",
      "upper-riser-base",
    ])
      part(id);
    part("ground-service-entry", frontage + "external-stair-service-entry");
    part("ground-west-office", frontage + "external-stair-west-office");
    part("ground-stair-approach", "ground-stair-approach", 0, { count: 2, step: [9.53, 0, 0] });
    part("ground-turn-west-infill", "ground-turn-infill");
    part("ground-turn-east-infill", "ground-turn-infill", 0, {
      position: [9.53, 0, 0],
      parameters: { serviceWallAtTurn: false },
    });
    part("first-stair-course", "upper-stair-course", 0, { parameters: { firstCourse: true } });
    part("first-front-course", "upper-front-course", podium, { parameters: { firstCourse: true } });
  }
  const skipped = upper ? 0 : 1;
  part("upper-envelope-course", "upper-envelope-course", podium, { count: floors });
  part("upper-riser-course", "upper-riser-course", podium, { count: floors - 1 });
  part("terminal-riser-course", "upper-riser-course", podium + last - pitch, { parameters: { lastCourse: true } });
  part("upper-front-course", "upper-front-course", podium + skipped * pitch, { count: floors - skipped });
  part("upper-riser-transition", "upper-riser-transition", 0, { localBatch: true });
  part("upper-riser-slim-course", "upper-riser-slim-course", 11.52, { count: floors - 2 });
  part("upper-stair-course", "upper-stair-course", pitch, { count: floors - 1 });
  part("upper-stair-landing", "upper-stair-landing", pitch, { count: floors });
  for (const id of ["upper-envelope-closure", "upper-front-closure", "roof-riser-collar"])
    part(id, id, podium + last, { localBatch: id === "roof-riser-collar" });
  part("roof-stair-closure", "roof-stair-closure", last, { localBatch: true });
  for (const id of ["roof-deck", "roof-access"]) part(id, id, deck - 0.27);
  part(
    "roof-main-unit",
    roofUnit === "chiller" ? "roof-chiller" : "@standard/tokyo-office/dark-ribbon-kit/paired-roof-vents",
    0,
    { position: [-6.46, -3.97, deck] },
  );
  part("roof-secondary-unit", "roof-chiller", 0, { position: [-6.46, -0.53, deck] });
  if (parameters.collidable !== false)
    children.push({
      id: "physics",
      children: overrides ?? externalStairPhysics(floors, upper, roofUnit === "paired-vents"),
    });
  return { format: "studiospec-prefab", version: 1, root: { id: "external-stair-block", children } };
}
