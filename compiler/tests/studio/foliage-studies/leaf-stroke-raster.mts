import { LEAF_STROKE_NORMALS } from "../../../generated/contracts/index.ts";
import { findMaterialsCli, runMaterials } from "../../../tools/delivery/materials-cli.mjs";

export async function leafStrokeNormals(clumpLeaves = 0) {
  const materials = await findMaterialsCli(process.env.SUPERSPEC_MATERIALS, ["leaf-stroke-normal"]);
  if (!materials) throw Error("Build superspec-materials in release mode or set SUPERSPEC_MATERIALS to the installed executable.");
  const data = await runMaterials(materials, ["leaf-stroke-normal", "rgba"], Buffer.from(JSON.stringify({ clumpLeaves })));
  const { size } = LEAF_STROKE_NORMALS;
  if (data.byteLength !== size * size * 4) throw Error("Native leaf stroke normals have unexpected dimensions.");
  return { size, data };
}
