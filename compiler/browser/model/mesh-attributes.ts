import { MAX_MESH_ATTRIBUTES, MAX_MESH_ATTRIBUTE_FLOATS } from "../../generated/contracts/index.ts";
import type { Manifest, SceneMesh } from "./packet.ts";

export type MeshAttributeLayout = Record<string, Record<string, { components: number }>>;
export interface MeshAttribute { name: string; components: number; values: Float32Array }
export type MeshAttributes = ReadonlyMap<string, readonly MeshAttribute[]>;

function entries(layout: MeshAttributeLayout | undefined, mesh: SceneMesh) {
  if (!layout || !Object.hasOwn(layout, mesh.id)) return [];
  const inputs = layout[mesh.id];
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) throw Error(`Invalid named mesh inputs for ${mesh.id}.`);
  return Object.keys(inputs).sort().map(name => [name, inputs[name]] as const);
}

/** The names and channel widths are admitted before reading any numeric payload. */
export function meshAttributeWords(manifest: Manifest): number {
  const layout = manifest.meshAttributes;
  if (layout === undefined) return 0;
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) throw Error("Invalid named mesh input layout.");
  let words = 0, owned = 0;
  for (const mesh of manifest.meshes) {
    if (!Object.hasOwn(layout, mesh.id)) continue;
    owned++;
    const inputs = entries(layout, mesh);
    if (inputs.length > MAX_MESH_ATTRIBUTES || !Number.isSafeInteger(mesh.vertexCount) || mesh.vertexCount < 0) {
      throw Error(`Named mesh inputs exceed their allowance for ${mesh.id}.`);
    }
    const names = new Set<string>();
    for (const [name, input] of inputs) {
      const key = name.toLowerCase(), width = input?.components;
      if (!/^_[A-Za-z0-9_]{1,127}$/.test(name) || key === "__proto__" || names.has(key) || ![1, 2, 3, 4].includes(width)) {
        throw Error(`Invalid or ambiguous named mesh input ${name} for ${mesh.id}.`);
      }
      names.add(key);
      words += width * mesh.vertexCount;
      if (words > MAX_MESH_ATTRIBUTE_FLOATS) throw Error("Scene exceeds its named mesh input allowance.");
    }
  }
  if (owned !== Object.keys(layout).length) throw Error("Named mesh inputs reference an unavailable mesh.");
  return words;
}

export function readMeshAttributes(manifest: Manifest, mesh: SceneMesh, read: (words: number) => Float32Array): MeshAttribute[] {
  return entries(manifest.meshAttributes, mesh).map(([name, { components }]) => ({
    name, components, values: read(components * mesh.vertexCount),
  }));
}

export function validateMeshAttributes(manifest: Manifest, decoded?: MeshAttributes): void {
  if (!manifest.meshAttributes && !decoded?.size) return;
  meshAttributeWords(manifest);
  let used = 0;
  for (const mesh of manifest.meshes) {
    const inputs = entries(manifest.meshAttributes, mesh), values = decoded?.get(mesh.id) ?? [];
    if (values.length !== inputs.length || values.some(({ name, components, values }, i) => name !== inputs[i][0]
      || components !== inputs[i][1].components || values.length !== components * mesh.vertexCount || !values.every(Number.isFinite))) {
      throw Error(`Invalid named mesh input values for ${mesh.id}.`);
    }
    if (values.length) used++;
  }
  if (used !== (decoded?.size ?? 0)) throw Error("Unexpected named mesh input values.");
}
