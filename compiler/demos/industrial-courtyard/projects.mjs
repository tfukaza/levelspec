import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { projectEntry } from "../../tools/lighting/project.mjs";
import index from "./projects.json" with { type: "json" };

export const root = fileURLToPath(new URL(".", import.meta.url));
export const projects = index.map(({ id }) => ({ id, file: join(root, "projects", id, projectEntry) }));

export function selectProjects(files) {
  return files.length ? files.map(file => {
    const project = projects.find(candidate => resolve(file) === candidate.file);
    if (!project) throw Error(`Choose an Industrial Courtyard project file: ${file}`);
    return project;
  }) : projects;
}

export function requireSmoothGi(style, source) {
  if (style?.indirect?.look !== "smooth" || style.indirect.charted === "pigment")
    throw Error(`${source} must use smooth courtyard GI.`);
}
