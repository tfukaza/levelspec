import { bindRegisterGrille, openSheet, registerFaces, registerStation } from "./service-duct-register.mjs";

export async function addDuctBranch(doc, body, skin, register, strips, columns, repeat, finish, prepare) {
  if (!register) return;
  const main = body.getMesh();
  const patch = main.listPrimitives().find((p) => p !== skin && p.getMaterial() === skin.getMaterial());
  const face = patch && registerFaces(patch, 1.05).find((f) => f.lo >= register.max[f.axis] - 0.02);
  if (!face) return;
  const inletWidth = 0.255,
    inletHeight = Math.min(0.16, face.high - face.low - 0.025);
  const station = registerStation(doc, body, face, inletWidth + 0.035, 0.49);
  if (station === undefined) return;
  const z = (face.low + face.high) / 2;
  const origin = [0, 0, z], across = [0, 0, 0], outward = [0, 0, 0];
  origin[face.axis] = station;
  origin[face.side] = face.plane;
  across[face.axis] = 1;
  outward[face.side] = 1;
  // The branch uses the actual ceiling height measured at the main route's bracket.
  const bracket = doc.getRoot().listNodes()
    .find((node) => node.getName() === body.getName().replace(/body$/, "bracket"));
  const top = bracket?.getMesh()?.listPrimitives()[0].getAttribute("POSITION").getMax([])[2];
  const { positions, normals, uv, outlet, terminalSize } = await prepare.branch({
    frame: { origin, across, up: [0, 0, 1], outward },
    inlet: [inletWidth, inletHeight],
    ceiling: Number.isFinite(top) ? top : undefined,
    atlas: { strips: strips.slice(0, 5).map(({ start, count, span }) => ({ start, count, span })), columns, repeat },
  });
  const grille = await prepare.register(...terminalSize, outlet);

  openSheet(
    doc, main, patch, face,
    station - inletWidth / 2, station + inletWidth / 2,
    z - inletHeight / 2, z + inletHeight / 2,
  );
  const buffer = skin.getAttribute("POSITION").getBuffer();
  const mesh = doc.createMesh("Ventilation branch and terminal");
  const branch = doc.createNode(body.getName().replace(/body$/, "branch")).setMesh(mesh).setMatrix(body.getMatrix());
  (body.getParentNode() ?? doc.getRoot().listScenes()[0]).addChild(branch);
  bindRegisterGrille(doc, mesh, buffer, grille, finish);
  const accessor = (type, data) => doc.createAccessor().setBuffer(buffer).setType(type).setArray(data);
  mesh.addPrimitive(
    doc.createPrimitive().setMaterial(skin.getMaterial())
      .setAttribute("POSITION", accessor("VEC3", positions))
      .setAttribute("NORMAL", accessor("VEC3", normals))
      .setAttribute("TEXCOORD_0", accessor("VEC2", uv)),
  );
  const min = origin.slice(), max = origin.slice();
  min[face.axis] -= inletWidth / 2 + 0.014;
  max[face.axis] += inletWidth / 2 + 0.014;
  min[2] -= inletHeight / 2 + 0.014;
  max[2] += inletHeight / 2 + 0.014;
  return { normal: outward, min, max };
}
