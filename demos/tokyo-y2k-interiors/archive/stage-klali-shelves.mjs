// Historical ItemSpec wall-display reconstruction. Its input directory and engine layout belong to the pre-integration checkout.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, posix, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const roomDirectory = process.argv[3]
  ? pathToFileURL(resolve(process.argv[3]) + sep)
  : new URL("./", import.meta.url);
const source = name => new URL(name, roomDirectory);
const itemSource = source("../../../superspec/crates/engine/src/itemspec/");
const examples = new URL("examples/", itemSource);
const catalog = new URL("assets/tokyo-y2k/", itemSource);
const output = resolve(process.argv[2] ?? fileURLToPath(source("../../generated/tokyo-y2k-klali-cubby-display")));
const catalogPrefix = "@standard/tokyo-y2k/";
const spacerModule = "furniture/showroom-wall-spacer.geometry.json";
const spacerEntry = catalogPrefix + spacerModule;
const settings = ".superspec-project-settings.json";
const composition = ".superspec-composition.json";
const revision = "sources/wall-display";
const scene = ".superspec-scene.aml";

// Model-space presentation centering and contact points on the visible game meshes.
const models = {
  k86: { center: [0.28384, 0.0121], rear: 0.0476, contacts: [[-0.227, 0.0326, 0.0284], [0.438, 0.031, 0.0187]] },
  k24: { center: [0.06405, -0.0479], rear: 0.022, contacts: [[-0.2775, 0.0214, 0.0011], [0.2351, 0.0213, 0.0347]] },
  k09: { center: [0.00162, -0.02872], rear: 0.016, small: true, contacts: [[-0.0417, 0.016, -0.0856], [0.0485, 0.013, 0.0131]] },
  k57: { center: [-0.081, 0.0035], rear: 0.037, contacts: [[-0.2347, 0.0281, 0.0091], [0.051, 0.037, 0.0141]] },
  k03: { center: [0.0349, 0.011], rear: 0.0143, small: true, contacts: [[-0.0896, 0.0143, 0.0012], [0.072, 0.0028, 0.0165]] },
};

const studies = {
  "graphic-pop": {
    wall: [0.215, 2.683875, 0],
    axes: [[0, 1, 0], [-1, 0, 0], [0, 0, 1]],
    tint: "#60535c",
    contactLighting: "graphic-pop.contact.lighting.ts",
    walls: [
      { id: "integrated-cubby-wall-surround", parameters: { wideDisplayBay: 2, wideDisplayRow: 2, wideDisplayRows: 3, showcaseDepth: 0.16 } },
    ],
    moves: [{ id: "commons-portable-disc-player", position: "0.258 3.721 1.47" }],
    positions: { k86: [0, 1.704], k24: [-0.27, 1.231], k09: [0.48, 1.231], k57: [-0.25, 0.770], k03: [0.37, 0.770] },
    view: { position: [2.04, 2.43, 1.48], target: [0.27, 2.684, 1.22], fov: 49 },
    lensX: 0.326,
    lightColor: [1, 0.935, 0.85],
    lights: {
      k86: { z: 1.896, y: [2.25, 2.68, 3.10] },
      k24: { z: 1.437, y: [2.22, 2.61] },
      k09: { z: 1.437, y: [3.16] },
      k57: { z: 0.978, y: [2.31, 2.56] },
      k03: { z: 0.978, y: [3.05] },
    },
  },
  "media-display-lounge": {
    wall: [8.089, 3.80, 0],
    axes: [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    tint: "#526474",
    contactLighting: "display-lounge-contact.lighting.ts",
    walls: [{ id: "east-staggered-display", parameters: { showcase: true }, lightmapDensity: 88 }],
    moves: [{ id: "display-jade-jewel-cases", position: "8.115 5.23 0.7965" }],
    positions: { k86: [0, 1.53], k24: [-0.38, 0.985], k09: [0.735, 0.985], k57: [-0.47, 0.462], k03: [0.63, 0.460] },
    view: { position: [5.93, 4.05, 1.40], target: [8.04, 3.80, 1.01], fov: 46 },
    lensX: 8.013,
    lightColor: [0.89, 0.952, 1],
    lights: {
      k86: { z: 1.737, y: [4.27, 3.80, 3.32] },
      k24: { z: 1.197, y: [4.41, 3.99] },
      k09: { z: 1.197, y: [3.065] },
      k57: { z: 0.667, y: [4.41, 4.13] },
      k03: { z: 0.667, y: [3.17] },
    },
  },
};

function showroomLayout({ walls, moves }, aml) {
  for (const { id, parameters, lightmapDensity } of walls) {
    const node = new RegExp(`<visual-item id="${id}"[^>]*>`);
    if (!node.test(aml)) throw new Error(`Missing showcase casework ${id}`);
    aml = aml.replace(node, item => {
      const updated = item.replace(/parameters='([^']+)'/,
        (_, current) => `parameters='${JSON.stringify({ ...JSON.parse(current), ...parameters })}'`);
      return lightmapDensity === undefined ? updated : updated.replace(/\/>$/,
        ` dedicated-lightmap="true" lightmap-texels-per-meter="${lightmapDensity}"/>`);
    });
  }
  for (const { id, position } of moves) {
    const node = new RegExp(`(<visual-item id="${id}"[^>]* position=")[^"]+"`);
    if (!node.test(aml)) throw new Error(`Missing adjacent display piece ${id}`);
    aml = aml.replace(node, (_, start) => `${start}${position}"`);
  }
  return aml;
}

// Snapshot each room's ItemSpec definitions and their visual companions together.
async function stageRoomItems(aml, inputs, assets) {
  const reference = /src="@standard\/tokyo-y2k\/([^"]+\.geometry\.json)"/g;
  const pending = new Set([...aml.matchAll(reference)].map(([, path]) => path));
  for (const path of pending) {
    const key = `tokyo-y2k/${path}`;
    const outputFile = join(inputs, key);
    const input = new URL(path, catalog);
    await mkdir(dirname(outputFile), { recursive: true });
    if (path.endsWith(".geometry.json")) {
      const definition = await readFile(input, "utf8");
      const companion = /("(?:entry|asset|image)"\s*:\s*")([^"]+\.(?:item\.json|glb|png|jpe?g))"/g;
      const staged = definition.replace(companion, (match, start, ref) => {
        if (ref.startsWith(catalogPrefix)) {
          const name = ref.slice(catalogPrefix.length);
          pending.add(name);
          return `${start}tokyo-y2k/${name}"`;
        }
        if (ref.startsWith(".")) pending.add(posix.join(posix.dirname(path), ref));
        return match;
      });
      await writeFile(outputFile, staged);
    } else {
      await copyFile(input, outputFile);
    }
    assets[key] = `${revision}/${key}`;
  }
  return aml.replace(reference, 'src="tokyo-y2k/$1"');
}

function showroomProfile(study, profile) {
  if (study !== "media-display-lounge") return profile;
  const displaced = /\s*\{\s*"id": "display-bay-(?:[13]-[234]|2-[23])",[^{}]+\},/g;
  if ([...profile.matchAll(displaced)].length !== 8) throw new Error("Expected eight replaced cubby fixtures.");
  return profile.replace(displaced, "");
}

function showcaseSpots(display) {
  const forward = -display.axes[1][0];
  const targetX = display.wall[0] + forward * 0.045;
  return Object.entries(display.lights).flatMap(([model, { z, y }]) =>
    y.map((lensY, index) => {
      const direction = [targetX - display.lensX, 0, display.positions[model][1] - z];
      const distance = Math.hypot(...direction);
      return {
        id: `klali-${model}-spot-${index + 1}`, kind: "spot", role: "local",
        position: [display.lensX, lensY, z], aim: direction.map(axis => axis / distance),
        color: display.lightColor, intensity: models[model].small ? 0.105 : 0.15,
        range: 0.53, innerAngle: 0.39, outerAngle: 0.81, runtime: true, castsShadow: false,
      };
    }));
}

function atWall({ wall, axes }, offset) {
  return [...axes, wall.map((coordinate, axis) =>
    coordinate + axes.reduce((shift, vector, index) => shift + vector[axis] * offset[index], 0))];
}

async function stageModels(display, inputs, assets, modules) {
  const items = [];
  for (const [model, { center, rear, contacts, small }] of Object.entries(models)) {
    const id = `klali-${model}`;
    const modelDirectory = new URL(`${id}/`, examples);
    const entry = `${id}.geometry.json`;
    modules[entry] = await readFile(new URL(entry, modelDirectory), "utf8");
    const finishes = [`${model}-finish.material.ts`];
    if (model === "k57") finishes.push(`${model}-glass.material.ts`);
    for (const finish of finishes) modules[finish] = await readFile(new URL(finish, modelDirectory), "utf8");
    const mesh = `${model}.glb`;
    await copyFile(new URL(mesh, modelDirectory), join(inputs, mesh));
    assets[mesh] = `${revision}/${mesh}`;
    const [x, z] = display.positions[model].map((value, axis) => value - center[axis]);
    const offset = rear + 0.014;
    items.push({ id, entry, transform: atWall(display, [x, -offset, z]) });
    contacts.forEach(([px, py, pz], index) => items.push({
      id: `showroom-spacer-${model}-${index + 1}`, entry: spacerEntry,
      parameters: { width: small ? 0.023 : 0.044, height: small ? 0.018 : 0.030, tint: display.tint,
        projection: Number((offset - py + 0.001).toFixed(4)) },
      transform: atWall(display, [x + px, 0, z + pz]),
    }));
  }
  return items;
}

// Current room entries already carry these placements. A pre-integration source directory can still reproduce the original study.
for (const room of Object.keys(studies)) {
  const aml = await readFile(source(`${room}.aml`), "utf8");
  if (aml.includes('id="klali-k86"')) {
    throw new Error(`Open ${room}.aml directly. The current room already includes the mounted Klali display.`);
  }
}

for (const [study, display] of Object.entries(studies)) {
  const folder = join(output, study);
  const inputs = join(folder, revision);
  await mkdir(inputs, { recursive: true });
  const entry = `${study}.aml`;
  const lightingProfile = `${study}.lighting.ts`;
  const lightingRig = `${study}.lighting.json`;
  const assets = Object.fromEntries([lightingProfile, lightingRig, display.contactLighting, settings]
    .map(name => [name, `${revision}/${name}`]));
  const aml = showroomLayout(display, await readFile(source(entry), "utf8"));
  await writeFile(join(inputs, scene), await stageRoomItems(aml, inputs, assets));
  const profile = showroomProfile(study, await readFile(source(lightingProfile), "utf8"));
  await writeFile(join(inputs, lightingProfile), profile);
  const rig = JSON.parse(await readFile(source(lightingRig), "utf8"));
  rig.lights.push(...showcaseSpots(display));
  await writeFile(join(inputs, lightingRig), JSON.stringify(rig, null, 2) + "\n");
  await copyFile(source(display.contactLighting), join(inputs, display.contactLighting));
  const roomViews = JSON.parse(await readFile(source(`${study}.views.json`), "utf8"));
  const displayView = { id: "klali-wall-display", ...display.view, frameAspect: 1.5 };
  await writeFile(join(inputs, settings), JSON.stringify({ views: [displayView, ...roomViews] }));

  const modules = { [spacerEntry]: await readFile(new URL(spacerModule, catalog), "utf8") };
  const items = await stageModels(display, inputs, assets, modules);
  await writeFile(join(inputs, composition), JSON.stringify({
    schemaVersion: 1, kind: "world", entry, modules, parameters: {}, seed: 0, resolution: 128,
    inspection: "final", mapping: "object", domain: [1, 1], base: { kind: "swatch" },
    target: { scope: "mesh", enabled: false }, world: { items, materials: [] },
  }));
  const project = join(folder, "project.studio.json");
  await writeFile(project, JSON.stringify({
    schemaVersion: 1, kind: "world", entry: `${revision}/${scene}`, assets,
    composition: `${revision}/${composition}`, lighting: null,
  }, null, 2) + "\n");
  console.log(project);
}
