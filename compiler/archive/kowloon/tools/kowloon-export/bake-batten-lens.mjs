import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readMaterialRecipe } from "../delivery/materials-cli.mjs";

const destination = process.argv[2];
if (!destination) throw Error("Specify the generated output directory.");
const names = ["batten-opal.png", "batten-opal-emission.png", "batten-opal-normal.png", "batten-opal-properties.png"];
const images = await readMaterialRecipe("ribbed-opal-cover", names);
await mkdir(destination, { recursive: true });
await Promise.all(names.map((name, index) => writeFile(join(destination, name), images[index])));
