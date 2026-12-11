import type { ObjectDefinition, Vector3 } from "../../studiospec/src/prefab.ts";

/** Place a shared catalog prototype in kit-local metres, using the scene's baked probes. */
export function kitModel(kit: string, id: string, key: string, position: Vector3, yaw: number,
  parameters?: Record<string, unknown>, repeat?: {count: number; step: Vector3}): ObjectDefinition {
  const src = key.startsWith("@") ? key : kit + key + ".geometry.json";
  return {
    id, transform:{position, ...(yaw && {rotation:[0,0,yaw] as Vector3})},
    components:[{id:"visual",type:"render.model",config:{src,lighting:"probes",...(parameters && {parameters}),...(repeat && {repeat})}}],
  };
}
