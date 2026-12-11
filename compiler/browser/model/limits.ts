/** Input allowances shared with Rust, generated from `superspec_types::limits` (`npm run contracts`). */
export {
  MAX_FILE_BYTES, MAX_IMAGE_BYTES, MAX_COMPANION_BYTES, MAX_COMPANIONS, MAX_SCENE_IMAGE_BYTES, MAX_PROJECT_FILE_BYTES,
  MAX_PREVIEW_VERTICES, MAX_PREVIEW_INDICES, MAX_PREVIEW_MESHES,
  MAX_SCENE_IMAGES, MAX_BATCHES, MAX_INSTANCES, MAX_BATCH_VERTICES, MAX_BATCH_INDICES, MAX_BATCH_ATTRIBUTE_FLOATS,
  MAX_PROJECT_MODELS, MAX_PROJECT_MATERIAL_ASSIGNMENTS, MAX_MATERIAL_LOD_ALTERNATIVES, MAX_GEOMETRY_LOD_LEVELS, MAX_GEOMETRY_LOD_GROUPS,
} from "../../generated/contracts/index.ts";

const MIB = 1024 * 1024;

/** A short human-readable size for limit messages. */
export function megabytes(bytes: number): string {
  return `${Math.round(bytes / MIB)} MB`;
}
