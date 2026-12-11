import type { AuthoringProject, StudioMaterial, StudioModel } from "../browser/runtime/authoring.ts";
import type { ScenePacket } from "../browser/model/packet.ts";
import { projectLighting } from "#render-engine";
import catalog from "../crates/engine/src/worldspec/themes/kowloon/assets/materials/city/street-materials.json";
import reference from "../crates/engine/src/worldspec/themes/kowloon/building_presets/reference-corner.json";
import families from "../crates/engine/src/worldspec/themes/kowloon/building_presets/families.json";
import facades from "../crates/engine/src/worldspec/themes/kowloon/building_presets/facades.json";
import { ultraWallDeposits, useUltraWallCorners, useUltraRoundWallWeathering } from "../crates/engine/src/worldspec/themes/kowloon/authoring/ultra-wall-weathering.ts";
import courtyardBrush from "../crates/engine/src/worldspec/themes/kowloon/assets/textures/brush-field-soft.png?inline";
import { libraryKey, materialModules } from "../browser/runtime/material-library.ts";

const raw = import.meta.glob<string>(
  "../crates/engine/src/worldspec/themes/kowloon/assets/items/**/*.item.json",
  { eager: true, query: "?raw", import: "default" },
);
// The Kowloon item definitions, material library and shared recipes bound by the city catalog.
const modules = {
  ...Object.fromEntries(Object.entries(raw).map(([path, source]) => [libraryKey(path), source])),
  ...Object.fromEntries(Object.entries(materialModules).filter(([key]) => key.startsWith("@kowloon/"))),
  ...Object.fromEntries(catalog.materials.map(({ entry }) => [entry, materialModules[entry]])),
};
type CityNode = {
  id: string;
  kind: string;
  children?: { attributes: { points: [number, number][] } }[];
  attributes: {
    position: number[];
    step?: number[];
    heading?: number;
    count?: number;
    length?: number;
    width?: number;
    footprint?: [number, number][];
    floors?: number | string;
    depth?: number;
    height?: number;
    seed?: number;
    model?: string;
    facade?: keyof typeof facades;
    "facade-kit"?: "shared" | "legacy";
    projection?: "cantilever" | "staggered" | "overbuild";
    banner?: boolean;
    "ground-shops"?: boolean;
    pavement?: boolean;
    "front-trade"?: string;
    "graphics-detail"?: number;
    "variant-budget"?: number;
  };
};
type Role = keyof typeof catalog.roles;
function roleOf(kind: string): kind is Role {
  return Object.hasOwn(catalog.roles, kind);
}
/** The Kowloon library item whose name matches the city role. */
function roleEntry(kind: Role): string {
  const entry = Object.keys(modules).find(key => key.endsWith(`/${kind}.item.json`) && key.startsWith("@kowloon/"));
  if (!entry) throw new Error(`No Kowloon item for the ${kind} role.`);
  return entry;
}
export function modelsOf(packet: ScenePacket) {
  const models: StudioModel[] = [],
    owners = new Map<string, string>();
  // A repeated building design is delivered as batches of its first copy (crates/engine/src/worldspec/city.rs): later
  // copies that are wholly instanced own nothing in the packet, so they are left out of the shading project, and the
  // batches are shaded as their template, the first copy.
  const present = new Set([...packet.manifest.meshes.map(mesh => mesh.objectId),
    ...(packet.manifest.batches ?? []).filter(batch => batch.template).map(batch => batch.objectId)]);
  for (const section of packet.manifest.architecture?.metadata ?? []) {
    if (section.kind !== "city") continue;
    for (const node of (section as unknown as { children: CityNode[] }).children) {
      if (!roleOf(node.kind)) continue;
      const a = node.attributes,
        count = a.count ?? 1,
        angle = ((a.heading ?? 0) * Math.PI) / 180;
      for (let i = 0; i < count; i++) {
        const owner = "city/" + node.id + (count > 1 ? "/" + (i + 1) : "");
        if (!present.has(owner)) continue;
        const id = "p" + models.length;
        owners.set(id, owner);
        const params: Record<string, unknown> = {};
        if (node.kind === "building") {
          const resolved = packet.manifest.architecture?.itemParameters?.[node.id];
          if (resolved) Object.assign(params, resolved);
          else if (a.model === "reference-corner") Object.assign(params, reference);
          else {
            const seed = a.seed ?? (typeof a.floors === "number" ? a.floors : 4), w = a.width ?? 9.8, d = a.depth ?? 7;
            const appearance = a.facade
              ? { ...facades[a.facade], facadeLayout: a.facade }
              : families[seed % families.length];
            Object.assign(params, appearance, {
              seed, footprint: a.footprint ?? [[0, 0], [w, 0], [w, d], [0, d]],
            });
            if (a.facade && a["facade-kit"] !== "legacy") {
              params.sharedKit = true;
              if (a.projection !== undefined) params.projection = a.projection;
            }
            if (node.children?.length) params.courtyards = node.children.map(hole => hole.attributes.points);
            if (a["ground-shops"] !== undefined) params.groundShops = a["ground-shops"];
            if (a.pavement !== undefined) params.pavement = a.pavement;
            if (a["front-trade"] !== undefined)
              for (const [plan, value] of [["shopPlans", "open"], ["tradePlans", a["front-trade"]]] as const) {
                // The family rows are shared module data: copy before changing the front shop.
                const rows = structuredClone((params[plan] as string[][] | undefined) ?? [[]]);
                rows[0][0] = value;
                params[plan] = rows;
              }
          }
          if (!resolved) {
            if (typeof a.floors === "number") params.floors = a.floors;
            if (a["graphics-detail"] !== undefined) params.graphicsDetail = a["graphics-detail"];
            if (a["variant-budget"] !== undefined) params.variantBudget = a["variant-budget"];
          }
        } else {
          for (const key of ["width", "depth", "height"] as const)
            if (a[key] !== undefined) params[key] = a[key];
        }
        for (const key of ["length", "banner"] as const)
          if (a[key] !== undefined) params[key] = a[key];
        const role = catalog.roles[node.kind];
        const sharedWeathering = node.kind === "building" && params.sharedKit === true &&
          (params.graphicsDetail === undefined || params.graphicsDetail === 0 || params.graphicsDetail === 3);
        models.push({
          id,
          kind: "item",
          entry: roleEntry(node.kind),
          parameters: params as StudioModel["parameters"],
          ...role,
          ...(sharedWeathering ? {
            slots: { ...role.slots, "shared-wall": "render-paint", "shared-trim": "balcony-concrete", "shared-glass": "window-glass" },
          } : {}),
          transform: [
            [Math.cos(angle), Math.sin(angle), 0],
            [-Math.sin(angle), Math.cos(angle), 0],
            [0, 0, 1],
            a.position.map((v, k) => v + i * (a.step?.[k] ?? 0)),
          ],
        });
      }
    }
  }
  return { models, owners };
}

export function cityProject(slice: StudioModel[], packet: ScenePacket, assets: AuthoringProject["assets"]): AuthoringProject {
  const used = new Set(slice.flatMap((m) => Object.values(m.slots ?? {})));
  used.add("painted-bark");
  const materials = catalog.materials.filter((m) => used.has(m.id)) as unknown as StudioMaterial[];
  const mappings = { ...catalog.mappings } as NonNullable<AuthoringProject["mappings"]>;
  const texelDensities: Record<string, number> = { ...catalog.texelDensities };
  let projectModules = modules;
  let models = slice;
  if (slice.some(model => model.slots?.["shared-wall"] === "render-paint")) {
    const entry = "kowloon-shared-weathering.item.json";
    const ultraEntry = "kowloon-shared-ultra-weathering.item.json";
    const ultraCourtEntry = "kowloon-shared-ultra-courtyard.item.json";
    const courtyardRender = "render-paint-courtyard";
    const cornerEntry = "kowloon-corner-shared-weathering.item.json";
    const ultraCornerEntry = "kowloon-corner-ultra-weathering.item.json";
    const ultraCourt = (model: StudioModel) => model.parameters?.graphicsDetail === 3 &&
      Array.isArray(model.parameters.courtyards) && model.parameters.courtyards.length > 0;
    const building = JSON.parse(modules["@kowloon/building/building.item.json"]);
    const facade = JSON.parse(modules["@kowloon/building/facade-side.item.json"]);
    const cornerDefinition = JSON.parse(modules["@kowloon/building/corner.item.json"]);
    const arcRail = cornerDefinition.parts.find((part: { id: string }) => part.id === "verandah");
    arcRail.generator.rings = [{ name: "ledge", at: [{ parameter: "verandahDepth" }, 0.795] }];
    arcRail.zones = [{ name: "ledge", below: "ledge", length: 0.75, u0: { parameter: "u0" } }];
    const corner = building.parts.find((part: { id: string }) => part.id === "kit-curve");
    corner.slots["wall-round"] = "wall-round";
    corner.generator.entry = cornerEntry;
    corner.generator.parameters.paint = { parameter: "paint" };
    building.layers["shared-trim"] = facade.layers["suspended-concrete"];
    // Each kit bay is a separate panel in the mesh. Keep the opening and
    // fixture weathering, with less edge wear at those construction seams.
    const wallLayers = building.layers.wall as FinishLayer[];
    building.layers["shared-wall"] = wallLayers.map(layer => {
      const parameters = { ...layer.parameters };
      switch (layer.entry) {
        case "@kowloon/layers/paint/coat.material.ts":
          Object.assign(parameters, { arrisWear: 0, bareCover: 0.7 });
          break;
        case "@kowloon/layers/ink/edges.material.ts":
          Object.assign(parameters, { inkStrength: 0.12, highlight: 0.04, radius: 0.002 });
          break;
        case "@kowloon/layers/streaks/grime.material.ts":
          parameters.strength = Number(parameters.strength) * 0.48;
          break;
      }
      return { ...layer, parameters };
    });
    projectModules = { ...modules, [entry]: JSON.stringify(building), [cornerEntry]: JSON.stringify(cornerDefinition) };
    if (slice.some(model => model.slots?.["shared-wall"] === "render-paint" && model.parameters?.graphicsDetail === 3)) {
      const sheen = {
        entry: "@kowloon/layers/sheen/arris.material.ts",
        parameters: { width: 0.027, faceRoughness: 0.68, edgeRoughness: 0.4 },
        seed: 23,
      };
      const ultraFacadeEntry = "kowloon-shared-ultra-facade.item.json";
      const sharedFacade = JSON.parse(modules["@kowloon/building/shared-facade.item.json"]);
      useUltraWallCorners(building, sharedFacade, ultraFacadeEntry);
      useUltraRoundWallWeathering(cornerDefinition);
      building.layers["shared-wall"] = ultraWallLayers(wallLayers, false);
      building.layers["shared-trim"].push(sheen);
      cornerDefinition.layers["wall-round"] = ultraWallLayers(cornerDefinition.layers["wall-round"], true);
      corner.generator.entry = ultraCornerEntry;
      projectModules[ultraFacadeEntry] = JSON.stringify(sharedFacade);
      projectModules[ultraCornerEntry] = JSON.stringify(cornerDefinition);
      projectModules[ultraEntry] = JSON.stringify(building);
      if (slice.some(model => model.slots?.["shared-wall"] === "render-paint" && ultraCourt(model))) {
        building.layers["shared-wall"] = ultraWallLayers(wallLayers, false, true);
        projectModules[ultraCourtEntry] = JSON.stringify(building);
        const render = materials.find(material => material.id === "render-paint")!;
        materials.push({ ...render, id: courtyardRender, parameters: { ...render.parameters, chipAmount: 0.47 } });
        mappings[courtyardRender] = mappings["render-paint"];
        texelDensities[courtyardRender] = texelDensities["render-paint"];
        const pixels = atob(courtyardBrush.slice(courtyardBrush.indexOf(",") + 1));
        assets = { ...assets, "textures/brush-field-soft.png": Uint8Array.from(pixels, char => char.charCodeAt(0)) };
      }
    }
    models = slice.map(model => {
      if (model.slots?.["shared-wall"] !== "render-paint") return model;
      if (ultraCourt(model)) return { ...model, entry: ultraCourtEntry,
        slots: { ...model.slots, "shared-wall": courtyardRender } };
      return { ...model, entry: model.parameters?.graphicsDetail === 3 ? ultraEntry : entry };
    });
  }
  return {
    schemaVersion: 1,
    kind: "material",
    entry: materials[0].entry,
    parameters: {},
    modules: projectModules,
    models,
    materials,
    seed: 7,
    lighting: projectLighting(packet.manifest),
    profile: "production",
    resolution: 2048,
    texelDensity: 160,
    texelDensities,
    mappings,
    mapping: "world",
    domain: [1, 1],
    edges: [],
    gravity: [0, 0, -1],
    base: { kind: "swatch" },
    target: { enabled: false, scope: "mesh" },
    inspection: "final",
    assets,
  };
}

type FinishLayer = {
  entry: string;
  seed?: number;
  parameters: Record<string, unknown>;
  follow?: Record<string, string | string[]>;
};

function ultraWallLayers(layers: FinishLayer[], rounded: boolean, courtyard = false): FinishLayer[] {
  const finish: FinishLayer[] = [];
  for (const layer of layers) {
    switch (layer.entry) {
      case "@kowloon/layers/paint/coat.material.ts":
        finish.push(
          // The courtyard has its own ledge-driven peels. Do not read the
          // façade's repeating loose peel frames as damage on these walls.
          { ...layer, ...(courtyard ? { follow: { peel: "courtyard-peel", peelInner: "courtyard-peel-inner" } } : {}),
            parameters: { ...layer.parameters, arrisWear: 0, bareCover: 0.20, pairedExposure: true, proceduralPeeling: false,
              exposureClustering: 1,
            ...(courtyard
              ? { illustration: 0.12, brushStrokes: 0, unevenness: 0.28 }
              : { illustration: 0.48, brushStrokes: 0.31, peelShare: 0.50 }) } },
          { entry: "@kowloon/layers/plaster/finish.material.ts",
            parameters: courtyard
              ? { grainStrength: 0.45, repairStrength: 0.24, toneVariation: 0.68 }
              : { repairStrength: 0.75, toneVariation: 0.46 },
            seed: 41 },
        );
        break;
      case "@kowloon/layers/streaks/grime.material.ts":
        break;
      case "@kowloon/layers/ink/edges.material.ts":
        // Keep contact shadows at attached hardware and openings on the wall face.
        if (!rounded) finish.push({ ...layer, parameters: { ...layer.parameters, inkStrength: 0,
          highlight: 0, radius: 0.002, halo: 0.16, haloWidth: 0.078, fixtureHalo: 0.26, fixtureWidth: 0.23 } });
        break;
      default:
        finish.push(layer);
    }
  }
  if (courtyard) finish.push({
    entry: "@kowloon/layers/spall/courtyard.material.ts",
    parameters: {},
    seed: 47,
    follow: { fixture: ["drip", "runoff-sill"], ledge: ["wall-ledge", "runoff-coping", "runoff-top"] },
  });
  finish.push(ultraWallDeposits, {
    entry: "@kowloon/layers/wear/wall-edge.material.ts",
    parameters: { structural: !rounded },
    seed: 23,
    follow: rounded ? { joint: ["end", "start"] } : { corner: "wall-corner", opening: ["opening-edge", "sill"] },
  });
  return finish;
}
