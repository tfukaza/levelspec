import type { Point3 } from "./level-plan-source.ts";
import sharedFinishes from "../crates/engine/src/construction/standard/shared-finishes.json" with { type: "json" };

export type CeilingLight = {
  position: Point3;
  width: number;
  depth: number;
  thickness: number;
  yaw: number;
  mode: "baked" | "runtime";
};

const diffuser = sharedFinishes["fixture-diffuser"];
export type LightFinish = typeof diffuser;

export function printLightMaterial(finish: LightFinish = diffuser): string {
  return `  <material id="builder-light-panel" color="${finish.color}" roughness="${finish.roughness}" emissive="${finish.emissive}" emissive-strength="${finish.emissive_strength}"/>`;
}

export function readLightMaterial(element?: Element | null): LightFinish | undefined {
  if (!element) return;
  const color = element.getAttribute("color");
  const emissive = element.getAttribute("emissive");
  const roughness = Number(element.getAttribute("roughness"));
  const emissive_strength = Number(element.getAttribute("emissive-strength"));
  if (!color || !emissive || !/^#[\da-f]{6}$/i.test(color) || !/^#[\da-f]{6}$/i.test(emissive) ||
      !Number.isFinite(roughness) || !Number.isFinite(emissive_strength)) return;
  return { color, roughness, emissive, emissive_strength };
}

export function printLight(light: CeilingLight, index: number): string {
  return `  <box id="light-${index + 1}" position="${light.position.join(" ")}" anchor="bottom-center" rotation="0 0 ${light.yaw}" width="${light.width}" depth="${light.depth}" height="${light.thickness}" material="builder-light-panel" collidable="false" lighting-fixture="${light.mode}"/>`;
}

export function readLight(element: Element): CeilingLight | undefined {
  const position = element.getAttribute("position")?.split(" ").map(Number);
  const rotation = element.getAttribute("rotation")?.split(" ").map(Number);
  const width = Number(element.getAttribute("width"));
  const depth = Number(element.getAttribute("depth"));
  const thickness = Number(element.getAttribute("height"));
  const mode = element.getAttribute("lighting-fixture");
  if (position?.length !== 3 || rotation?.length !== 3 || rotation[0] !== 0 || rotation[1] !== 0 ||
      ![...position, rotation[2], width, depth, thickness].every(Number.isFinite) ||
      !(width > 0 && depth > 0 && thickness > 0) || (mode !== "baked" && mode !== "runtime")) return;
  return { position: position as Point3, width, depth, thickness, yaw: rotation[2], mode };
}

export const lightControls = `
  <span data-options="light">
    <label data-saved-light>Light <select aria-label="Saved light"></select></label>
    <label>Height <input data-value="light-z" type="number" value="3.19" step=".01"> m</label>
    <label>Width <input data-value="light-width" type="number" value="1.2" min=".001" step=".05"> m</label>
    <label>Depth <input data-value="light-depth" type="number" value="4" min=".001" step=".05"> m</label>
    <label>Thickness <input data-value="light-thickness" type="number" value=".06" min=".001" step=".01"> m</label>
    <label>Yaw <input data-value="light-yaw" type="number" value="0" step="1"> °</label>
    <label>Lighting <select aria-label="Light mode"><option value="baked">Baked</option><option value="runtime">Runtime</option></select></label>
  </span>`;
