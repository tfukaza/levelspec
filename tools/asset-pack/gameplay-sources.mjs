import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

export const componentFiles = {
  "garden.hinge": fileURLToPath(new URL("../../compiler/plugins/gates/runtime.ts",import.meta.url)),
};

/** Publish the host's TypeScript provider as a self-contained JavaScript module. */
export async function bundledComponentSources() {
  const modules = {};
  for (const [type,path] of Object.entries(componentFiles)) {
    modules[type] = stripTypeScriptTypes(await readFile(path,"utf8"));
  }
  return modules;
}
