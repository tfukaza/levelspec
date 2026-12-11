import * as THREE from "three";

const baseChannels = ["position", "normal", "uv", "color"] as const;
type StaticMesh = THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

function safeFlattenMatrix(matrix: THREE.Matrix4): boolean {
  const m = matrix.elements;
  if (!m.every(Number.isFinite) || m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1 || !(matrix.determinant() > 0)) return false;
  const x = new THREE.Vector3(m[0], m[1], m[2]), y = new THREE.Vector3(m[4], m[5], m[6]), z = new THREE.Vector3(m[8], m[9], m[10]);
  const [xx, yy, zz] = [x.lengthSq(), y.lengthSq(), z.lengthSq()];
  const relativeTolerance = 1e-6;
  // Match the orthogonal-TRS assumption of Three's WebGL instance normals.
  return Math.abs(x.dot(y)) <= (xx * yy) ** 0.5 * relativeTolerance &&
    Math.abs(x.dot(z)) <= (xx * zz) ** 0.5 * relativeTolerance && Math.abs(y.dot(z)) <= (yy * zz) ** 0.5 * relativeTolerance;
}

export function flattenStaticInstances(source: StaticMesh): THREE.BufferGeometry | undefined {
  const input = source.geometry, sourceIndex = input.index;
  const [position, normal, uv, color] = baseChannels.map(channel => input.getAttribute(channel));
  if (source.count < 1 || !sourceIndex || input.groups.length || input.drawRange.start !== 0 ||
    input.drawRange.count < sourceIndex.count || Object.keys(input.attributes).length !== baseChannels.length ||
    [position, normal, uv, color].some(a => !(a instanceof THREE.BufferAttribute) || a.normalized ||
      !(a.array instanceof Float32Array) || a.count !== position.count) ||
    position.itemSize !== 3 || normal.itemSize !== 3 || uv.itemSize !== 2 || color.itemSize !== 3) return;
  const matrices: THREE.Matrix4[] = [];
  for (let instance = 0; instance < source.count; instance++) {
    const matrix = new THREE.Matrix4();
    source.getMatrixAt(instance, matrix);
    if (!safeFlattenMatrix(matrix)) return;
    matrices.push(matrix);
  }
  const count = position.count * matrices.length;
  const outputPosition = new Float32Array(count * 3), outputNormal = new Float32Array(count * 3);
  const outputUv = new Float32Array(count * 2), outputColor = new Float32Array(count * 3);
  const Index = count <= 65535 ? Uint16Array : Uint32Array;
  const outputIndices = new Index(sourceIndex.count * matrices.length);
  const point = new THREE.Vector3(), direction = new THREE.Vector3(), normalMatrix = new THREE.Matrix3();
  for (const [instance, matrix] of matrices.entries()) {
    const offset = instance * position.count;
    const tint = source.instanceColor;
    const rgb = tint ? [tint.getX(instance), tint.getY(instance), tint.getZ(instance)] : [1, 1, 1];
    normalMatrix.getNormalMatrix(matrix);
    for (let vertex = 0; vertex < position.count; vertex++) {
      const target = offset + vertex;
      point.fromBufferAttribute(position, vertex).applyMatrix4(matrix).toArray(outputPosition, target * 3);
      direction.fromBufferAttribute(normal, vertex).applyMatrix3(normalMatrix).normalize().toArray(outputNormal, target * 3);
      outputUv[target * 2] = uv.getX(vertex);
      outputUv[target * 2 + 1] = uv.getY(vertex);
      outputColor[target * 3] = color.getX(vertex) * rgb[0];
      outputColor[target * 3 + 1] = color.getY(vertex) * rgb[1];
      outputColor[target * 3 + 2] = color.getZ(vertex) * rgb[2];
    }
    for (let index = 0; index < sourceIndex.count; index++) {
      outputIndices[instance * sourceIndex.count + index] = offset + sourceIndex.getX(index);
    }
  }
  return new THREE.BufferGeometry()
    .setAttribute("position", new THREE.BufferAttribute(outputPosition, 3))
    .setAttribute("normal", new THREE.BufferAttribute(outputNormal, 3))
    .setAttribute("uv", new THREE.BufferAttribute(outputUv, 2))
    .setAttribute("color", new THREE.BufferAttribute(outputColor, 3))
    .setIndex(new THREE.BufferAttribute(outputIndices, 1));
}
