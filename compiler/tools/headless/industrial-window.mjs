import { readFile, writeFile } from "node:fs/promises";
import { runNativeBinary } from "./native-stdio.mjs";
import { studioExecutable } from "../native-executable.mjs";
import { windowFieldSource, windowModules, windowProject } from "../../crates/engine/src/studiospec/authoring/window-project.ts";

const source = new URL("../../crates/engine/src/studiospec/authoring/", import.meta.url);

export async function buildIndustrialWindow(output, dimensions) {
  const [modules, fields] = await Promise.all([
    Promise.all(Object.entries(windowModules).map(async ([name, path]) => [name, await readFile(new URL(path, source), "utf8")])),
    readFile(new URL(windowFieldSource, source)),
  ]);
  const project = windowProject(Object.fromEntries(modules), fields, true, dimensions);
  const input = output.replace(/\.glb$/i, ".studio.json");
  await writeFile(input, JSON.stringify({ ...project, assets: Object.fromEntries(
    Object.entries(project.assets).map(([path, bytes]) => [path, Buffer.from(bytes).toString("base64")]),
  ) }));
  await writeFile(output, await runNativeBinary(studioExecutable(), ["glb", input, "--textures", "png"]));
}
