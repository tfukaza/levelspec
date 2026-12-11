import type { AuthoringProject, StudioModel } from "../browser/runtime/authoring.ts";

export function modelsOf() {
  return { models: [] as StudioModel[], owners: new Map<string, string>() };
}

export function cityProject(): AuthoringProject {
  throw new Error("Kowloon city authoring requires the SuperSpec Kowloon Archive distribution.");
}
