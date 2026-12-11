import type { BranchCardOptions } from "../../../browser/renderer/branch-cards.ts";
import { findMaterialsCli, runMaterials } from "../../../tools/delivery/materials-cli.mjs";

const materials = await findMaterialsCli(process.env.SUPERSPEC_MATERIALS, ["branch-card"]);
if (!materials) throw Error("Build superspec-materials in release mode or set SUPERSPEC_MATERIALS to the installed executable.");

export async function branchRelief(card: BranchCardOptions & { size: number }, radii: number[]) {
  const pixels = card.size * card.size, stride = 5 * 4, plane = pixels * stride;
  const bytes = await runMaterials(materials, ["branch-card", "relief"], Buffer.from(JSON.stringify({ card, radii })));
  if (bytes.byteLength !== radii.length * plane) throw Error("Native branch-card dimensions do not match the requested card.");
  return radii.map((_, i) => {
    const column = (lane: number) => Float32Array.from({ length: pixels }, (_, p) => bytes.readFloatLE(i * plane + p * stride + lane * 4));
    return { coverage: column(0), tone: column(1), hue: column(2), nx: column(3), ny: column(4) };
  });
}
