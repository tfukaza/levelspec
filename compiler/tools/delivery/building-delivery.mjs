/** Defaults for visual delivery. Authored membership covers both native and
 * generated objects. Standalone procedural buildings use assembly ancestry. */
export function buildingDelivery(architecture, preset) {
  const policies = new Map();
  if (preset !== "very-low" && preset !== "low") return policies;
  const objects = architecture?.objects ?? [];
  const buildings = new Set();
  for (const object of objects) {
    if (object.kind === "assembly" && object.attributes?.["building-role"] === "building")
      buildings.add(object.id);
  }

  const minimal = preset === "very-low";
  const structure = {
    batchStatic: true, batchSpatialMeters: 16,
    geometryLevelOffset: { skip: minimal ? 2 : 1, keepAtLeast: 1 },
  };
  // The last authored furniture level carries the silhouette. Short chains
  // clamp to their final level. No decimation of glass or thin frames.
  const silhouette = { ...structure, geometryLevelOffset: { skip: 255, keepAtLeast: 1 } };
  const hidden = { ...silhouette, omitParts: ["*"] };
  for (const object of objects) {
    const attrs = object.attributes ?? {};
    if (!attrs["building-id"] && !object.assemblies?.some(id => buildings.has(id))) continue;
    const decorative = attrs.collidable === false ||
      (attrs.collidable === undefined && (object.kind === "visual-item" || object.kind === "foliage"));
    let policy = structure;
    if (decorative) {
      switch (attrs["building-role"]) {
        case "interior-furniture": policy = minimal ? hidden : silhouette; break;
        case "interior-fixture": policy = minimal ? hidden : structure; break;
        case "interior-decoration": policy = hidden; break;
      }
    }
    policies.set(object.id, policy);
  }
  return policies;
}
