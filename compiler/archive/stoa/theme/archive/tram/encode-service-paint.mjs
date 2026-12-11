import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { findMaterialsCli, runMaterials } from "../../../../../../../../tools/delivery/materials-cli.mjs";

// Fine runoff on saturated red paint shows palette blocks under ETC1S.
// Supply this one Ultra color map in the city publisher's UASTC color profile.
const { data, width, height } = PNG.sync.read(readFileSync(0));
const cli = await findMaterialsCli(undefined, ["encode-delivery-texture"]);
if (!cli) throw Error("Service paint encoding requires superspec-materials. Set SUPERSPEC_MATERIALS to its executable.");
const encoded = await runMaterials(cli, ["encode-delivery-texture", "color", String(width), String(height)], data);
process.stdout.write(encoded);
