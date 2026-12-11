import { writeFile } from "node:fs/promises";
import { readMaterialRecipe } from "../delivery/materials-cli.mjs";

const destination = process.argv[2];
if (!destination) throw Error("Specify the generated output file.");
const [image] = await readMaterialRecipe("cabinet-markings", ["cabinet-markings.png"]);
await writeFile(destination, image);
