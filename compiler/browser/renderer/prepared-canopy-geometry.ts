import * as THREE from "three";
import { batchAttribute, batchAttributeRecord, PLACEMENT_FLOATS, type BatchAttributeInput, type SceneBatch, type ScenePacket } from "../model/packet.ts";

/** Pack named instance inputs into the attributes used by a canopy shader. */
export function preparedCanopyGeometry(packet: ScenePacket, batch: SceneBatch,
  bindings: Record<string, readonly (BatchAttributeInput | "translation")[]>): THREE.InstancedBufferGeometry {
  const data = packet.batches;
  if (!data) throw Error("Prepared canopy draw has no batch buffers.");
  let stride = 0;
  const attributes = Object.entries(bindings).map(([name, inputs]) => {
    const offset = stride;
    const channels = inputs.map(input => {
      const offset = stride;
      const width = input === "translation" ? 3 : input.components;
      stride += width;
      if (input === "translation") {
        return { values: data.placements, start: batch.instanceStart * PLACEMENT_FLOATS, step: PLACEMENT_FLOATS, width, offset };
      }
      const attribute = batchAttributeRecord(batch, input);
      if (!attribute) throw Error(`Prepared canopy draw ${batch.id} needs ${input.name}.`);
      return { values: batchAttribute(data, batch, attribute), start: 0, step: width, width, offset };
    });
    return { name, channels, size: stride - offset, offset };
  });
  const count = batch.instanceCount, rows = new Float32Array(count * stride);
  for (const attribute of attributes) {
    for (const { values, start, step, width, offset } of attribute.channels) {
      for (let row = 0; row < count; row++) {
        for (let component = 0; component < width; component++) {
          rows[row * stride + offset + component] = values[start + row * step + component];
        }
      }
    }
  }
  const geometry = new THREE.InstancedBufferGeometry();
  const start = batch.vertexStart * 3, end = start + batch.vertexCount * 3;
  geometry.setAttribute("position", new THREE.BufferAttribute(data.positions.subarray(start, end), 3));
  geometry.setIndex(new THREE.BufferAttribute(data.indices.subarray(batch.indexStart, batch.indexStart + batch.indexCount), 1));
  const buffer = new THREE.InstancedInterleavedBuffer(rows, stride);
  for (const { name, size, offset } of attributes) geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, size, offset));
  geometry.instanceCount = count;
  return geometry;
}
