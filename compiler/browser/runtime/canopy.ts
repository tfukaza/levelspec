import { decodePacket, PLACEMENT_FLOATS, type SceneBatch, type SceneMesh, type ScenePacket } from "../model/packet.ts";

type PreparedLook = "leaves" | "sprays" | "shells" | "impostors";

export interface CanopyInput {
  look?: Exclude<PreparedLook, "leaves"> | "impostor-atlas";
  twigs: number[][][];
  cell: number;
  placements: number[][];
}

interface DrawBinding {
  center: [number, number, number];
  size: number;
  groundcover: boolean;
  shellTile?: number;
  shellCount?: number;
}

export type CanopyDraw = DrawBinding & { packet: ScenePacket } & (
  | { look: "leaves" | "sprays" | "impostors"; batch: SceneBatch }
  | { look: "shells"; mesh: SceneMesh; batch?: SceneBatch }
);

export function canopyInput(packet: ScenePacket, batch: SceneBatch, look: CanopyDraw["look"] = "leaves"): CanopyInput {
  const mass = batch.foliage?.mass;
  if (!mass) throw Error("The foliage carrier has no source twigs.");
  const source = { twigs: mass.twigs, cell: mass.cell, placements: foliagePlacements(packet, batch) };
  return look === "leaves" ? source : { ...source, look };
}

export function foliagePlacements(packet: ScenePacket, batch: SceneBatch): number[][] {
  if (!packet.batches) throw Error("The foliage carrier has no placements.");
  const data = packet.batches.placements;
  return Array.from({ length: batch.instanceCount }, (_, index) => {
    const start = (batch.instanceStart + index) * PLACEMENT_FLOATS;
    return Array.from(data.subarray(start, start + PLACEMENT_FLOATS));
  });
}

export function decodeCanopy(bytes: ArrayBuffer, count: number, look: CanopyDraw["look"] = "leaves"): ReadonlyMap<number, CanopyDraw> {
  if (bytes.byteLength < 12) throw Error("Invalid prepared canopy header.");
  const length = new DataView(bytes).getUint32(0, true);
  if (length < 2 || 4 + length + 8 > bytes.byteLength) throw Error("Invalid prepared canopy metadata length.");
  const bindings: Record<string, DrawBinding> = JSON.parse(new TextDecoder("utf-8", { fatal: true })
    .decode(new Uint8Array(bytes, 4, length)));
  const packet = decodePacket(bytes.slice(4 + length));
  if (!packet.manifest.success || packet.manifest.colliders.length) throw Error("Invalid prepared canopy draw packet.");
  const draws = new Map<number, CanopyDraw>();
  const indexOf = (id: string, type: PreparedLook) => {
    const match = /^(leaves|sprays|shells|impostors)-(0|[1-9][0-9]*)$/.exec(id);
    const index = match?.[1] === type ? Number(match[2]) : -1;
    if (index < 0 || index >= count) throw Error(`Unexpected prepared canopy draw ${id}.`);
    return index;
  };
  const bindingOf = (id: string): DrawBinding => {
    const binding = bindings[id];
    if (!binding || !Array.isArray(binding.center)
        || binding.center.length !== 3 || !binding.center.every(Number.isFinite)
        || !Number.isFinite(binding.size) || binding.size < 0.5 || binding.size > 1
        || typeof binding.groundcover !== "boolean") throw Error("Invalid prepared canopy draw metadata.");
    return binding;
  };
  if (look === "shells") {
    const sprays = new Map<number, SceneBatch>();
    for (const batch of packet.manifest.batches ?? []) {
      const index = indexOf(batch.id, "sprays");
      if (sprays.has(index)) throw Error(`Duplicate prepared canopy spray ${batch.id}.`);
      sprays.set(index, batch);
    }
    for (const mesh of packet.manifest.meshes) {
      const index = indexOf(mesh.id, "shells"), binding = bindingOf(mesh.id);
      if (!(binding.shellTile! > 0) || !Number.isFinite(binding.shellTile)
        || !(binding.shellCount! > 0) || !Number.isSafeInteger(binding.shellCount) || draws.has(index)) throw Error("Invalid prepared shell pattern metadata.");
      draws.set(index, { ...binding, mesh, batch: sprays.get(index), look, packet });
      sprays.delete(index);
    }
    if (sprays.size) throw Error("A prepared canopy spray has no shell.");
  } else {
    if (packet.manifest.meshes.length) throw Error("Unexpected prepared canopy geometry.");
    for (const batch of packet.manifest.batches ?? []) {
      const index = indexOf(batch.id, look);
      if (draws.has(index)) throw Error(`Duplicate prepared canopy draw ${batch.id}.`);
      draws.set(index, { ...bindingOf(batch.id), packet, batch, look });
    }
  }
  return draws;
}
