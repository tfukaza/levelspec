import * as THREE from "three";
import { visibleLightingSurface, type SurfaceLighting } from "#render-engine";

type LightingTarget = {
  canvas: HTMLElement;
  camera: THREE.Camera;
  model: THREE.Object3D;
  inspect(hit: THREE.Intersection): SurfaceLighting | undefined;
};

export function lightingInspector(anchor: HTMLElement, viewport: HTMLElement) {
  const button = document.createElement("button");
  button.className = "desktop-tools";
  button.type = "button";
  button.textContent = "Inspect lighting";
  button.setAttribute("aria-pressed", "false");
  anchor.before(button);
  const panel = document.createElement("div");
  panel.className = "lighting-inspector desktop-tools";
  panel.hidden = true;
  panel.setAttribute("role", "status");
  viewport.append(panel);
  const show = (result?: SurfaceLighting) => {
    if (panel.hidden) return;
    if (!result) { panel.textContent = "Click a surface to inspect its lighting."; return; }
    const surface = document.createElement("strong");
    surface.textContent = result.surface;
    const rows = document.createElement("dl");
    const values = [["Direct sun", result.direct], ["Indirect light", result.indirect], ["Reflections", result.reflections]];
    if (result.geometry) {
      const g=result.geometry;
      values.push(["Mesh detail", (g.overview ? "Region overview" : "LOD "+g.resident)+" · "+g.reason],
        ["Mesh ceiling", "LOD "+g.allowed+" · requested LOD "+g.requested]);
    }
    if (result.texture) {
      values.push(["Texture detail", result.texture.reason]);
      for (const { slot, wanted, allowed, resident } of result.texture.slots) {
        values.push([slot, `${resident.join("×")} px resident · ${wanted.join("×")} requested · ${allowed.join("×")} ceiling`]);
      }
    }
    for (const [label, value] of values) {
      const term = document.createElement("dt"), detail = document.createElement("dd");
      term.textContent = label;
      detail.textContent = value;
      rows.append(term, detail);
    }
    panel.replaceChildren(surface, rows);
  };
  button.onclick = () => {
    panel.hidden = !panel.hidden;
    viewport.dataset.inspectLighting = String(!panel.hidden);
    button.setAttribute("aria-pressed", String(!panel.hidden));
    show();
  };
  viewport.addEventListener("lighting-inspection-clear", () => show());
  viewport.addEventListener("lighting-inspection-result", event => show((event as CustomEvent<SurfaceLighting>).detail));
  return ({ canvas, camera, model, inspect }: LightingTarget) => {
    show();
    let pointer: [number, number] | undefined;
    const down = (event: PointerEvent) => { pointer = [event.clientX, event.clientY]; };
    const pick = (event: MouseEvent) => {
      const start = pointer;
      pointer = undefined;
      if (panel.hidden || !start || Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 4) return;
      const bounds = canvas.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2((event.clientX - bounds.left) / bounds.width * 2 - 1,
        1 - (event.clientY - bounds.top) / bounds.height * 2), camera);
      const hit = ray.intersectObject(model, true).find(visibleLightingSurface);
      show(hit && inspect(hit));
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("click", pick);
    return () => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("click", pick);
      show();
    };
  };
}
