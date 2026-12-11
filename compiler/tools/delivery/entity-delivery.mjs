import { buildingDelivery } from "./building-delivery.mjs";
import { tierFidelity } from "superspec/tools/publication/fidelity-ladder.mjs";

export function matchGlob(pattern) {
  return new RegExp(`^${pattern.split("*").map(part => RegExp.escape(part)).join(".*")}$`);
}

/** Exact entity IDs and entity patterns take precedence over the AML object's
 * declared material. Never infer a source finish from a rendered atlas or name. */
export function entityDelivery(record, preset, architecture) {
  const fallback = record.profiles.default[preset];
  // Reduced rungs give entities without a profile automatic building delivery and static batching.
  const mobile = tierFidelity(record, preset).entityDefaults;
  const buildings = mobile ? buildingDelivery(architecture, preset) : new Map();
  const byMaterial = new Map();
  if (record.sourceMaterials && Array.isArray(architecture?.objects)) {
    for (const object of architecture.objects) {
      const material = object.attributes?.material;
      if (typeof material === "string" && Object.hasOwn(record.sourceMaterials, material))
        byMaterial.set(object.id, record.sourceMaterials[material]);
    }
  }
  const patterns = Object.entries(record.entities).filter(([name]) => name.includes("*"))
    .map(([name, profile]) => [matchGlob(name), profile]);
  const prefabPlacements = new Set((architecture?.objects ?? [])
    .filter(object => typeof object.attributes?.["studiospec-prefab"] === "string").map(object => object.id));
  function compile(name, building) {
    const overrides = record.profiles[name][preset];
    const policy = { ...fallback, ...overrides };
    if (overrides?.geometryLevels) delete policy.geometryLevelOffset;
    if (overrides?.geometryLevelOffset) delete policy.geometryLevels;
    // Explicit batching without a cell size requests per-owner batches.
    if (mobile && policy.batchStatic === undefined) {
      policy.batchStatic = true;
      policy.batchSpatialMeters = building?.batchSpatialMeters ?? 10;
    }
    if (building && !policy.geometryLevels && !policy.geometryLevelOffset && !policy.keepParts && !policy.omitParts) {
      policy.geometryLevelOffset = building.geometryLevelOffset;
      policy.automaticGeometry = true;
      policy.omitParts = building.omitParts;
    }
    return { ...policy, omitParts: policy.omitParts?.map(matchGlob), keepParts: policy.keepParts?.map(matchGlob),
      surfaceParts: policy.surfaceParts?.map(matchGlob) };
  }
  const policies = new Map(Object.keys(record.profiles).map(name => [name, compile(name)]));
  function entityProfile(id) {
    if (Object.hasOwn(record.entities, id)) return record.entities[id];
    const matches = patterns.filter(([pattern]) => pattern.test(id));
    if (matches.length > 1) throw Error(`Multiple LOD profiles apply to ${id}. Assign its profile explicitly.`);
    return matches[0]?.[1];
  }
  function assignedProfile(id) {
    const direct = entityProfile(id);
    if (direct !== undefined) return direct;
    // Generated draws inherit assignments on their authored prefab placement.
    for (let end = id.lastIndexOf("/"); end > 0; end = id.lastIndexOf("/", end - 1)) {
      const ancestor = id.slice(0, end);
      if (prefabPlacements.has(ancestor)) {
        const inherited = entityProfile(ancestor);
        if (inherited !== undefined) return inherited;
      }
    }
    return byMaterial.get(id) ?? "default";
  }
  const resolved = new Map(), variants = new Map();
  return id => {
    if (typeof id !== "string") return policies.get("default");
    if (!resolved.has(id)) {
      const name = assignedProfile(id), building = buildings.get(id);
      if (building && !variants.has(building)) variants.set(building, new Map());
      const cache = building ? variants.get(building) : policies;
      if (!cache.has(name)) cache.set(name, compile(name, building));
      resolved.set(id, cache.get(name));
    }
    return resolved.get(id);
  };
}
