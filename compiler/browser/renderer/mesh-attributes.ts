import { BufferAttribute, type BufferGeometry } from "three";
import type { MeshAttribute } from "../model/mesh-attributes.ts";

/** Match Three's glTF binding of application-defined semantics in editable geometry. */
export function bindMeshAttributes(geometry: BufferGeometry, inputs?: readonly MeshAttribute[]): void {
  for (const { name, values, components } of inputs ?? []) {
    geometry.setAttribute(name.toLowerCase(), new BufferAttribute(values, components));
  }
}

export function matchesMeshAttributes(geometry: BufferGeometry, inputs?: readonly MeshAttribute[]): boolean {
  const bound = meshAttributeNames(geometry);
  if (bound.length !== (inputs?.length ?? 0)) return false;
  return (inputs ?? []).every(({ name, values, components }) => {
    const attribute = geometry.getAttribute(name.toLowerCase());
    return attribute?.itemSize === components && (attribute.array === values
      || attribute.array.length === values.length && values.every((value, i) => Object.is(value, attribute.array[i])));
  });
}

export function meshAttributeNames(geometry: BufferGeometry): string[] {
  return Object.keys(geometry.attributes).filter(name => name.startsWith("_"));
}

/** Duplicate input rows at the exact source corners assigned by the atlas. */
export function carryMeshAttributes(source: BufferGeometry, display: BufferGeometry, names: readonly string[], corners: Uint32Array): void {
  for (const name of names) {
    const attribute = source.getAttribute(name);
    const { itemSize } = attribute;
    const values = new Float32Array(corners.length * itemSize);
    for (let vertex = 0; vertex < corners.length; vertex++) {
      for (let component = 0; component < itemSize; component++) {
        values[vertex * itemSize + component] = attribute.getComponent(corners[vertex], component);
      }
    }
    display.setAttribute(name, new BufferAttribute(values, itemSize));
  }
}
