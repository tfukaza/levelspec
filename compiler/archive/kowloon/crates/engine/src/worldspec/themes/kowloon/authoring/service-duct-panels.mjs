import { Vector3 } from "three";

const vec = (accessor, i) => new Vector3().fromArray(accessor.getElement(i, []));

export function ductPanelFaces(primitive, metric) {
  const indices = primitive.getIndices().getArray();
  const positions = primitive.getAttribute("POSITION"),
    uv = primitive.getAttribute("TEXCOORD_0");
  const faces = [];
  // Native rectangular routes emit two indexed triangles per face per pair of stations.
  for (let i = 0; i < indices.length; i += 6) {
    const ids = [indices[i], indices[i + 1], indices[i + 2], indices[i + 5]];
    const corners = ids.map((id) => vec(positions, id));
    const [p, q, r, s] = corners;
    const coordinates = ids.map((id) => metric.getElement(id, []));
    const n = new Vector3().crossVectors(q.clone().sub(p), s.clone().sub(p)).normalize();
    const width = coordinates[1][0] - coordinates[0][0],
      length = coordinates[0][1] - coordinates[3][1];
    if (!(width > 0 && length > 0)) throw Error("Unrecognized rectangular duct panel chart");
    const straight =
      s.clone().sub(p).sub(r.clone().sub(q)).lengthSq() < 1e-10 &&
      Math.abs(s.distanceTo(p) - length) < 0.0001;
    faces.push({
      corners,
      uv: ids.map((id) => uv.getElement(id, [])),
      width,
      length,
      n,
      straight,
      lock: coordinates[0][0] === 0,
    });
  }
  return faces;
}

export async function addDuctPanels(doc, body, primitive, faces, openings, trim, columns, repeat, prepare) {
  const fittings = doc
    .getRoot()
    .listNodes()
    .filter(
      (n) => n.getName().startsWith(body.getName().slice(0, -4)) && /\/(fitting|bracket)$/.test(n.getName()),
    )
    .flatMap((n) => n.getMesh().listPrimitives().map((part) => part.getAttribute("POSITION")));
  const metalPoints = new Float64Array(fittings.reduce((total, part) => total + part.getCount() * 3, 0));
  let offset = 0;
  const point = [];
  for (const fitting of fittings) {
    for (let i = 0; i < fitting.getCount(); i++) {
      metalPoints.set(fitting.getElement(i, point), offset);
      offset += 3;
    }
  }

  const { positions, normals, uv, indices } = await prepare({ faces, openings, metalPoints, trim, columns, repeat });
  if (!indices.length) return;
  const skinColor = primitive.getAttribute("COLOR_0")?.getElement(0, []) ?? [1, 1, 1];
  const color = new Float32Array(positions.length / 3 * skinColor.length);
  for (let i = 0; i < color.length; i += skinColor.length) color.set(skinColor, i);
  const buffer = primitive.getAttribute("POSITION").getBuffer();
  const accessor = (type, data) => doc.createAccessor().setBuffer(buffer).setType(type).setArray(data);
  const detail = doc
    .createPrimitive()
    .setMaterial(primitive.getMaterial())
    .setIndices(accessor("SCALAR", indices))
    .setAttribute("POSITION", accessor("VEC3", positions))
    .setAttribute("NORMAL", accessor("VEC3", normals))
    .setAttribute("TEXCOORD_0", accessor("VEC2", uv))
    .setAttribute("COLOR_0", accessor(skinColor.length === 3 ? "VEC3" : "VEC4", color));
  body.getMesh().addPrimitive(detail);
}
