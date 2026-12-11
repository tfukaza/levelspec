import type { SourceEdge } from "../../browser/runtime/authoring.ts";
import type { StudioProject } from "./project.ts";

export const previewMeshes = { swatch: "Flat plane", sphere: "Sphere", cube: "Cube", wall: "Large wall", suzanne: "Suzanne (Blender)" } as const;
export type PreviewMesh = keyof typeof previewMeshes;

const wall = { width: 5, height: 3, depth: 0.25 };
const boxSources = {
  cube: boxSource("Cube", { width: 1, height: 1, depth: 1 }),
  wall: boxSource("Large wall", wall),
};
const curvedAssets = { sphere: "preview-mesh/sphere.glb", suzanne: "preview-mesh/suzanne.glb" } as const;

function boxSource(name: string, { width, height, depth }: typeof wall): string {
  return `<architecture version="1" id="material-preview" name="${name}"><material id="preview" color="#888888"/><box id="surface" position="${-width / 2} ${-depth / 2} 0" width="${width}" depth="${depth}" height="${height}" material="preview"/></architecture>`;
}

/** The native CLI also understands the saved base. Accept only the shipped sources in MaterialSpec. */
export function previewMesh(project: StudioProject): PreviewMesh | undefined {
  if (project.models?.length || project.materials?.length || project.batches?.length) return;
  if (project.base.kind === "swatch") return "swatch";
  if (project.base.kind === "aml") {
    return (Object.keys(boxSources) as (keyof typeof boxSources)[]).find(mesh => project.base.source === boxSources[mesh]);
  }
  if (project.base.kind === "glb") {
    return (Object.keys(curvedAssets) as (keyof typeof curvedAssets)[]).find(mesh => project.base.name === curvedAssets[mesh]);
  }
}

export function setPreviewMesh(project: StudioProject, mesh: PreviewMesh): void {
  for (const name of Object.values(curvedAssets)) delete project.assets[name];
  project.base = mesh === "swatch" ? { kind: "swatch" }
    : mesh === "cube" || mesh === "wall" ? { kind: "aml", source: boxSources[mesh] }
    : { kind: "glb", name: curvedAssets[mesh] };
  project.target = { scope: "mesh", enabled: mesh !== "swatch" };
}

export function previewTopEdge(project: StudioProject): SourceEdge | undefined {
  const mesh = previewMesh(project);
  if (mesh === "swatch") {
    const [width, height] = project.domain;
    return { start: [0, 0, height], end: [width, 0, height] };
  }
  if (mesh === "wall") return {
    start: [-wall.width / 2, -wall.depth / 2, wall.height],
    end: [wall.width / 2, -wall.depth / 2, wall.height],
  };
}

const loaded = new Map<string, Promise<Uint8Array>>();

/** Use the canonical curved mesh even when a saved project's companion had the reserved name. */
export async function loadPreviewMesh(project: StudioProject): Promise<void> {
  const mesh = previewMesh(project);
  if (mesh !== "sphere" && mesh !== "suzanne") return;
  const name = curvedAssets[mesh];
  let pending = loaded.get(name);
  if (!pending) {
    pending = readCurvedMesh(mesh).catch(error => { loaded.delete(name); throw error; });
    loaded.set(name, pending);
  }
  project.assets[name] = await pending;
}

async function readCurvedMesh(mesh: "sphere" | "suzanne"): Promise<Uint8Array> {
  const { default: url } = mesh === "sphere"
    ? await import("../../crates/engine/src/studiospec/assets/preview/sphere.glb?url&inline")
    : await import("./meshes/suzanne.glb?url&inline");
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${previewMeshes[mesh]}.`);
  return new Uint8Array(await response.arrayBuffer());
}
