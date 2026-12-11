import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { publishLighting } from "../../tools/lighting/publish.mjs";
import { projectEntry } from "../../tools/lighting/project.mjs";
import { requireSmoothGi, selectProjects } from "./projects.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  out: { type: "string" }, engine: { type: "string" }, superspec: { type: "string" },
  resolution: { type: "string" },
  "mobile-resolution": { type: "string" }, probes: { type: "string" }, reflections: { type: "string" },
  receivers: { type: "string" }, preview: { type: "boolean" }, ultra: { type: "boolean" },
} });
const selected = new Map(selectProjects(positionals).map(project => [project.id, project.file]));
const directory = values.preview ? "lighting-previews" : "lighting-builds";
const output = resolve(values.out ?? fileURLToPath(new URL(`../../generated/${directory}/industrial-courtyard`, import.meta.url)));
const working = values.preview ? fileURLToPath(new URL("../../generated/lighting-builds/industrial-courtyard", import.meta.url)) : output;
for (const [id, starter] of selected) {
  const destination = join(output, id);
  const saved = join(working, id, projectEntry);
  const exists = await stat(saved).then(() => true, error => {
    if (error.code !== "ENOENT") throw error;
    return false;
  });
  await publishLighting(exists ? saved : starter, destination, {
    ...values, starter, engine: values.engine && resolve(values.engine), cache: join(output, "lighting-cache"),
    resolution: values.resolution ?? (values.preview ? "1024" : undefined),
    reflections: values.reflections ?? (values.preview ? "128" : undefined),
    validate: manifest => requireSmoothGi(manifest.style, id),
  });
  console.log(`Published ${join(destination, projectEntry)}`);
}
