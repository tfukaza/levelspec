import { BATCH_INPUTS } from "../../generated/contracts/index.ts";
import { foliagePlacements } from "./canopy.ts";
import {
  batchAttribute, batchAttributeRecord, decodePacket, PLACEMENT_FLOATS,
  type BatchAttributeInput, type FoliageMass, type SceneBatch, type ScenePacket,
} from "../model/packet.ts";

export interface PaintedMassInput { mass: FoliageMass; placements: number[][] }
export interface PaintedSurface { positions: Float32Array; normals: Float32Array; indices: Uint32Array }
export interface FuzzRows { aAnchor: Float32Array; aFirst: Float32Array; aSecond: Float32Array; aRandom: Float32Array }
export interface DensityRows {
  aCentre: Float32Array; aNormal: Float32Array; aRandom: Float32Array; aLook: Float32Array;
  aPlane: Float32Array; aAxis: Float32Array; aKind: Float32Array; aForm: Float32Array;
}
export interface PaintedMassDraw { surface?: PaintedSurface; fuzz?: FuzzRows; cards?: DensityRows }

export function massInput(mass: FoliageMass, packet: ScenePacket, batch: SceneBatch): PaintedMassInput {
  return { mass: { ...mass, look: "" }, placements: foliagePlacements(packet, batch) };
}

/** Bind the ordinary packet's named inputs to the GLSL material's per-card rows. */
export function decodePaintedMass(bytes: ArrayBuffer, placements: number): PaintedMassDraw[] {
  const packet = decodePacket(bytes);
  if (!packet.manifest.success || packet.manifest.colliders.length) throw Error("Invalid painted foliage draw packet.");
  const draws = Array.from({ length: placements }, (): PaintedMassDraw => ({}));
  const find = (id: string, expected: string) => {
    const parts = /^(0|[1-9][0-9]*)\/(surface|fuzz|cards)$/.exec(id);
    const result = parts && parts[2] === expected ? draws[Number(parts[1])] : undefined;
    if (!result) throw Error(`Invalid painted foliage draw ${id}.`);
    return result;
  };
  for (const mesh of packet.manifest.meshes) {
    const draw = find(mesh.id, "surface");
    const start = mesh.vertexStart * 3, end = start + mesh.vertexCount * 3;
    draw.surface = {
      positions: packet.positions.subarray(start, end), normals: packet.normals.subarray(start, end),
      indices: packet.indices.subarray(mesh.indexStart, mesh.indexStart + mesh.indexCount),
    };
  }
  const bindings = BATCH_INPUTS.instance, buffers = packet.batches;
  if (!buffers) return draws;
  for (const batch of packet.manifest.batches ?? []) {
    const attribute = (input: BatchAttributeInput) => {
      const record = batchAttributeRecord(batch, input);
      if (!record) throw Error(`Painted foliage draw ${batch.id} needs ${input.name}.`);
      return batchAttribute(buffers, batch, record);
    };
    const count = batch.instanceCount, centers = new Float32Array(3 * count);
    for (let i = 0; i < count; i++) {
      const at = (batch.instanceStart + i) * PLACEMENT_FLOATS;
      centers.set(buffers.placements.subarray(at, at + 3), i * 3);
    }
    if (batch.id.endsWith("/fuzz")) {
      find(batch.id, "fuzz").fuzz = {
        aAnchor: centers, aFirst: attribute(bindings.faceNormalA), aSecond: attribute(bindings.faceNormalB), aRandom: attribute(bindings.random),
      };
    } else {
      const stamps = attribute(bindings.stampKind), lengths = attribute(bindings.partLength);
      const sparse = attribute(bindings.sparseCard), size = attribute(bindings.sizeFraction);
      const width = attribute(bindings.relativeWidth), height = attribute(bindings.relativeHeight), highlights = attribute(bindings.highlightCard);
      const aLook = new Float32Array(count), aKind = new Float32Array(count * 2), aForm = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        aLook[i] = sparse[i] + 0.5 * size[i];
        aKind[i * 2] = stamps[i]; aKind[i * 2 + 1] = lengths[i];
        aForm[i * 3] = width[i]; aForm[i * 3 + 1] = height[i]; aForm[i * 3 + 2] = highlights[i];
      }
      find(batch.id, "cards").cards = {
        aCentre: centers, aNormal: attribute(bindings.shadeNormal), aRandom: attribute(bindings.random), aLook,
        aPlane: attribute(bindings.planeDirection), aAxis: attribute(bindings.axisDirection), aKind, aForm,
      };
    }
  }
  return draws;
}
