import { buildingDimensions } from "./dimensions.ts";
import type { BuildInput } from "../../studiospec/src/build.ts";
import type { ObjectDefinition, Prefab, Vector3 } from "../../studiospec/src/prefab.ts";
import { screenedCollision } from "./screened-service-collision.ts";
import { collisionOverrides } from "./collision-overrides.ts";

export const screenedServiceGenerator = "construction.screened-service";
const limits = buildingDimensions["screened-service-midrise"];
const tokyo = "@standard/tokyo-office/";
const pitch = 3.6;
const metric = (n: number) => Math.round(n * 1000) / 1000;

export function buildScreenedService({parameters, context, seed, signal}: BuildInput): Prefab {
  signal.throwIfAborted();
  for (const key of Object.keys(parameters)) {
    if (!["width","depth","floors","height","roofUnit","shell","collidable"].includes(key))
      throw Error("Unknown Screened Service parameter " + key);
  }
  if ((parameters.width ?? limits.width.min) !== limits.width.min || (parameters.depth ?? limits.depth.min) !== limits.depth.min)
    throw Error("Screened Service uses a fixed 9.90 by 10.70 m structural plan.");
  const inferred = [6,7,8,9].find(n => metric(28.87 + (n-6)*pitch) === parameters.height);
  const floors = parameters.floors ?? inferred ?? 6 + Math.max(0, seed) % 4;
  if (typeof floors !== "number" || !Number.isInteger(floors) || floors < limits.floors.min || floors > limits.floors.max
      || (parameters.height !== undefined && inferred !== floors))
    throw Error("Screened Service needs six to nine switchbacks, starting at 28.87 m with 3.60 m between courses.");
  const shell = parameters.shell ?? "solid", roofUnit = parameters.roofUnit ?? "west-housing";
  if (shell !== "solid" && shell !== "upper-storeys") throw Error("Unknown Screened Service shell.");
  if (roofUnit !== "west-housing" && roofUnit !== "paired-vents") throw Error("Unknown Screened Service roof unit.");
  if (parameters.collidable !== undefined && typeof parameters.collidable !== "boolean") throw Error("Expected boolean collidable.");
  const upper = shell === "upper-storeys", paired = roofUnit === "paired-vents";
  const overrides = collisionOverrides(context);
  const rise = (floors-6)*pitch, roof = metric(26.3+rise);
  const children: ObjectDefinition[] = [];
  function part(id: string, z: number, count=1, settings?: Record<string,unknown>, source="screened-kit/"+id, x=0, y=0) {
    const position: Vector3 = [x,y,metric(z)];
    children.push({id, transform:{position}, components:[{id:"visual", type:"render.model", config:{
      src:tokyo+source+".geometry.json", lighting:"probes", ...(settings && {parameters:settings}),
      ...(count > 1 && {repeat:{count,step:[0,0,pitch]}}),
    }}]});
  }
  if (!upper) {
    for (const id of ["ground-core","ground-office","ground-entry-screen","ground-approach","ground-vestibule-glazing"]) part(id,0);
    part("street-entry",0,1,undefined,"frontage/screened-service-entry");
  }
  for (const id of ["envelope","lower-screen","stair-supports","west-rainwater"])
    part(id,0,1,{extraFloors:floors-6,upperOnly:upper});
  part("office-course",3.79,floors-3);
  part("office-header",14.59+rise);
  part("upper-screen",14.96+rise);
  part("stair-course",upper ? pitch : 0,floors-Number(upper));
  part("stair-landing",pitch,floors);
  part("stair-door",pitch,floors);
  part("stair-roof",floors*pitch);
  for (const id of ["roof-deck","roof-housings","roof-hardware"]) part(id,roof);
  part("roof-main-unit",roof+0.43,1,undefined,paired ? "dark-ribbon-kit/paired-roof-vents" : "screened-kit/roof-west-unit",
    -4.18,paired ? -0.17 : -3.66);
  if (parameters.collidable !== false) children.push(...(overrides ?? screenedCollision(floors,upper,paired,roof)));
  return {format:"studiospec-prefab",version:1,root:{id:"screened-service-midrise",children}};
}
