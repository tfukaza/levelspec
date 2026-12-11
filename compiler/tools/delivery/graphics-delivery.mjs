import { GRAPHICS_PRESETS, graphicsBundleEntry, graphicsDeliveryPreset, resolveGraphicsParameters } from "../../adapters/three/src/graphicsSettings.ts";
import { LIGHTING_LIMITS } from "../../adapters/three/src/lighting/sceneRecords.generated.ts";
import { graphicsDeliveryAsset } from "../../browser/model/world-project-settings.ts";
export { entityDelivery,matchGlob } from "./entity-delivery.mjs";
import { validProbeBounds } from "./probe-bounds.mjs";
import { FIDELITY_RUNGS, LOSSY_CHOICES, tierFidelity } from "./fidelity-ladder.mjs";

export { graphicsDeliveryAsset };

const isObject = value => value && typeof value === "object" && !Array.isArray(value);
const inRange = (value, low, high) => Number.isFinite(value) && value >= low && value <= high;
const integer = (value, low, high) => Number.isInteger(value) && inRange(value, low, high);
const validTilePeriod = meters => inRange(meters, .01, 10_000);

/** A build may override the authored material repeat period, expressed in world metres. */
export function sharedMaterialTileMeters(delivery, override) {
  const meters = override === undefined ? delivery?.sharedMaterialTileMeters : Number(override);
  if (meters !== undefined && !validTilePeriod(meters))
    throw Error("Material tile period must be between 0.01 and 10,000 metres.");
  return meters;
}
const budgetFields = {
  texelsPerMeter: value => inRange(value, 1, 1024),
  texelDensityScale: value => value > 0 && inRange(value, 0, 1),
  maxSamples: value => integer(value, 16, 65536),
  shadowMaxSamples: value => integer(value, 16, 65536),
  targetError: value => inRange(value, .001, .5),
  bounces: value => integer(value, 1, 8),
  probeSpacing: value => inRange(value, .05, 20),
  probeSamples: value => integer(value, 16, 512),
  reflections: value => ["off", "auto", "on"].includes(value),
};
const entityFields = {
  geometryLevels: value => Array.isArray(value) && value.length > 0 &&
    value.every((level, index) => integer(level, 0, 255) && (!index || level > value[index - 1])),
  geometryLevelOffset: value => isObject(value) && Object.keys(value).length === 2 &&
    integer(value.skip, 0, 255) && integer(value.keepAtLeast, 1, 256),
  surface: value => ["authored", "baked-pbr", "base-color", "flat"].includes(value),
  surfaceFallback: value => ["authored", "baked-pbr", "base-color"].includes(value),
  surfaceParts: value => Array.isArray(value) && value.length > 0 && value.every(name => typeof name === "string" && name.length),
  batchStatic: value => typeof value === "boolean",
  batchSurfaceDecals: value => typeof value === "boolean",
  decalAtlasMaxEdge: value => value === 0 || integer(value, 16, 2048),
  batchSpatialMeters: value => Number.isFinite(value) && value > 0,
  batchTransparent: value => typeof value === "boolean",
  simplifyErrorMeters: value => Number.isFinite(value) && value > 0,
  triangleFraction: value => inRange(value, .01, 1),
  keepParts: value => Array.isArray(value) && value.length && value.every(name => typeof name === "string" && name.length),
  omitParts: value => Array.isArray(value) && value.every(name => typeof name === "string" && name.length),
};

function fields(value, validators, path) {
  if (!isObject(value)) throw Error(`${path} must be an object.`);
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(validators, key) || !validators[key](item)) throw Error(`Invalid ${path}.${key}.`);
  }
}

const preset = key => GRAPHICS_PRESETS.some(record => record.id === key);
// A preset that draws another's assets publishes nothing of its own, so it takes no delivery settings.
const delivered = key => {
  if (!preset(key)) throw Error(`Unknown graphics preset ${key}.`);
  if (graphicsDeliveryPreset(key) !== key) throw Error(`${key} draws the ${graphicsDeliveryPreset(key)} delivery; set its delivery settings there.`);
};

/** The finest authored mesh level a tier delivers: its own setting, else the preset's geometry detail. */
export function tierMeshLevelOffset(record, preset) {
  return record?.tiers?.[preset]?.meshLevelOffset ?? resolveGraphicsParameters({ preset }).settings.meshLevelOffset ?? 0;
}

/** Studio's publication host translates legacy named tiers into concrete resource limits once. */
export function resolveStudioDeliveryTiers(record) {
  return GRAPHICS_PRESETS.filter(({ id }) => graphicsDeliveryPreset(id) === id).map(({ id, label }) => {
    const tier = record?.tiers[id];
    const { settings } = resolveGraphicsParameters({ preset: id });
    const packingDensity = tier?.packing && resolveGraphicsParameters({ preset: tier.packing === "minimal" ? "very-low" : "low" }).settings.maxTextureDensity;
    const fidelity = tierFidelity(record, id);
    return { id, label, entry: graphicsBundleEntry(id), capture: id === "ultra", fidelity,
      mobile: fidelity.entityDefaults,
      meshLevelOffset: tierMeshLevelOffset(record, id),
      lighting: tier?.lighting,
      texture: { preset: id, sourceDensityFraction: tier?.texelDensity ?? Math.min(settings.maxTextureDensity, packingDensity ?? 1),
        maxEdge: tier?.textureMaxEdge, projectDensityOverride: tier?.texelDensity !== undefined || Boolean(tier?.packing) } };
  });
}

/** Version 1 tier switches. Version 2 states lossy choices as a `fidelity` rung and takes every lossless step. */
const LEGACY_TIER_FIELDS = {
  packing: "fidelity.textures (low or very-low)", gpuTextures: "fidelity.textures", atlas: "fidelity.atlas",
  compactGeometry: "fidelity.geometry", materialTables: null, compressLightmaps: null,
};

const validFidelity = value => typeof value === "string" ? FIDELITY_RUNGS.includes(value)
  : isObject(value) && Object.entries(value).every(([key, item]) => key === "level" ? FIDELITY_RUNGS.includes(item)
    : Object.hasOwn(LOSSY_CHOICES, key) && LOSSY_CHOICES[key].includes(item));

/** What a version 1 file's tier switches now mean, one warning per switch. */
export function legacyDeliveryWarnings(record) {
  if (record?.version !== 1) return [];
  const warnings = [];
  for (const [key, tier] of Object.entries(record.tiers ?? {})) for (const [field, replacement] of Object.entries(LEGACY_TIER_FIELDS)) {
    if (!Object.hasOwn(tier ?? {}, field)) continue;
    warnings.push(replacement
      ? `${graphicsDeliveryAsset}: tiers.${key}.${field} is a version 1 switch; it now sets ${replacement}.`
      : `${graphicsDeliveryAsset}: tiers.${key}.${field} is ignored; every tier takes this lossless step.`);
  }
  return warnings;
}

export function readGraphicsDelivery(bytes) {
  try {
    const record = JSON.parse(new TextDecoder().decode(bytes));
    fields(record, { version: value => value === 1 || value === 2, tiers: isObject, profiles: isObject, entities: isObject,
      sourceMaterials: isObject, sharedMaterialTileMeters: validTilePeriod }, "delivery");
    if (!record.tiers || !record.profiles || !record.entities || !Object.hasOwn(record.profiles, "default"))
      throw Error(`Version ${record.version} requires tiers, profiles (including default), and entities.`);
    for (const [key, tier] of Object.entries(record.tiers)) {
      delivered(key);
      if (record.version === 2) for (const [field, replacement] of Object.entries(LEGACY_TIER_FIELDS)) {
        if (isObject(tier) && Object.hasOwn(tier, field))
          throw Error(replacement ? `tiers.${key}.${field} is a version 1 switch. Set ${replacement} instead.`
            : `tiers.${key}.${field} is a version 1 switch. Every tier takes this lossless step.`);
      }
      if (isObject(tier) && Object.hasOwn(tier, "materialLevelOffset"))
        throw Error(`tiers.${key}.materialLevelOffset belongs in the viewer profile. Use an entity surface or texture ceiling to reduce shipped material data.`);
      if (key === "ultra" && Object.keys(tier ?? {}).some(name => !["texelDensity", "textureMaxEdge", "meshLevelOffset", "lightmapPageSize", "fidelity"].includes(name)))
        throw Error("Ultra capture tiers accept texelDensity, textureMaxEdge, meshLevelOffset, lightmapPageSize and fidelity. Set capture lighting in the authored LightingSpec.");
      fields(tier, { lighting: isObject, textureMaxEdge: value => integer(value, 16, 16_384),
        meshLevelOffset: value => integer(value, 0, 8),
        texelDensity: value => inRange(value, 0.125, 1),
        packing: value => ["reduced", "minimal"].includes(value),
        lightmapPageSize: value => integer(value, LIGHTING_LIMITS.minLightmapPageEdge, LIGHTING_LIMITS.maxLightmapPageEdge) && (value & (value - 1)) === 0,
        compactGeometry: value => typeof value === "boolean",
        compressLightmaps: value => typeof value === "boolean",
        probeBounds: validProbeBounds,
        atlas: value => typeof value === "boolean",
        gpuTextures: value => typeof value === "boolean",
        materialTables: value => typeof value === "boolean",
        fidelity: validFidelity,
        maxMapBytes: value => Number.isSafeInteger(value) && value > 0,
        maxDeliveryBytes: value => Number.isSafeInteger(value) && value > 0 }, `tiers.${key}`);
      tierFidelity(record, key);
      if (tier.lighting) {
        fields(tier.lighting, budgetFields, `tiers.${key}.lighting`);
        if (tier.lighting.shadowMaxSamples < tier.lighting.maxSamples)
          throw Error(`tiers.${key}.lighting.shadowMaxSamples must be at least maxSamples.`);
      }
    }
    for (const [name, profile] of Object.entries(record.profiles)) {
      if (!isObject(profile)) throw Error(`profiles.${name} must be an object.`);
      for (const [key, value] of Object.entries(profile)) {
        delivered(key);
        if (key === "ultra" && Object.keys(value ?? {}).length)
          throw Error("Ultra uses the authored capture geometry and materials.");
        fields(value, entityFields, `profiles.${name}.${key}`);
        if (value.geometryLevels && value.geometryLevelOffset)
          throw Error(`profiles.${name}.${key} must choose one geometry level policy.`);
        const effective = { ...record.profiles.default[key], ...value };
        if (effective.surfaceParts && (!effective.surface || effective.surface === "authored"))
          throw Error(`profiles.${name}.${key}.surfaceParts requires a reduced surface.`);
        if (effective.surfaceFallback && !effective.surfaceParts)
          throw Error(`profiles.${name}.${key}.surfaceFallback requires surfaceParts.`);
        if (effective.batchTransparent && (!effective.batchStatic || effective.surface !== "flat"))
          throw Error(`profiles.${name}.${key}.batchTransparent requires flat batching.`);
        if (effective.batchSurfaceDecals && !(effective.batchStatic && effective.batchSpatialMeters))
          throw Error(`profiles.${name}.${key}.batchSurfaceDecals requires static batching and a spatial cell size.`);
        if (value.decalAtlasMaxEdge !== undefined && !effective.batchSurfaceDecals)
          throw Error(`profiles.${name}.${key}.decalAtlasMaxEdge requires batchSurfaceDecals.`);
        if (effective.batchSpatialMeters && !effective.batchStatic)
          throw Error(`profiles.${name}.${key}.batchSpatialMeters requires static batching.`);
        if (effective.simplifyErrorMeters && !(effective.batchStatic && effective.surface === "flat") && !effective.triangleFraction)
          throw Error(`profiles.${name}.${key}.simplifyErrorMeters requires batching or a target triangle fraction.`);
        if (effective.triangleFraction < 1 && (tierFidelity(record, key).geometry === "full" || !effective.simplifyErrorMeters))
          throw Error(`profiles.${name}.${key}.triangleFraction requires quantized fidelity geometry and simplifyErrorMeters.`);
      }
    }
    for (const assignments of [record.entities, record.sourceMaterials ?? {}]) {
      for (const [selector, profile] of Object.entries(assignments)) {
        if (!selector || typeof profile !== "string" || !Object.hasOwn(record.profiles, profile))
          throw Error(`Invalid profile assignment for ${selector}.`);
      }
    }
    return record;
  } catch (error) {
    throw Error(`${graphicsDeliveryAsset}: ${error.message}`, { cause: error });
  }
}

