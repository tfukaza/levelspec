import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const looks = ["photographic", "painterly"];
const times = ["day", "night"];

/** Both looks and both rigs use the same authored objects, collision and cameras. */
export function variant(aml, look, time) {
  if (!looks.includes(look) || !times.includes(time)) throw Error("Expected a photographic or painterly day or night variant.");
  const selector = /(<architecture\b[^>]*?)\s+theme="industrial-photographic"/;
  if (!selector.test(aml)) throw Error("The courtyard source needs its default Industrial theme.");
  return aml.replace(selector, `$1 theme="industrial-${look}" lighting-profile="@standard/${look}-${time}.lighting.ts"`);
}

export async function writeVariants(output) {
  const aml = await readFile(join(root, "scene.aml"), "utf8");
  await mkdir(output, { recursive: true });
  for (const look of looks) for (const time of times) {
    await writeFile(join(output, `${look}-${time}.aml`), variant(aml, look, time));
  }
  await writeFile(join(output, "scene.aml"), aml);
  await writeFile(join(output, "views.json"), await readFile(join(root, "views.json")));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await writeVariants(resolve(process.argv[2] ?? join(root, "../../generated/industrial-courtyard/source")));
}
