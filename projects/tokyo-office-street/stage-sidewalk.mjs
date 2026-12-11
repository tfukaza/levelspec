import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { libraryAssets, withLibraryImports } from '../../compiler/tools/libraries.mjs';

const [source, output] = process.argv.slice(2).map(argument => resolve(argument));
assert(source && output && source !== output, 'Pass the existing Tokyo office Studio project directory and a separate output directory.');
const load = async file => JSON.parse(await readFile(file, 'utf8'));
const save = (file, data) => writeFile(file, JSON.stringify(data, null, 2) + '\n');
const project = await load(join(source, 'project.studio.json'));
const composition = await load(join(source, project.composition));
let aml = (await readFile(join(source, project.entry), 'utf8')).replaceAll('\r\n', '\n');

function replace(match, replacement) {
  assert(new RegExp(match.source, match.flags).test(aml), `Expected AML to match ${match}`);
  aml = aml.replace(match, replacement);
}

const prefix = '@standard/tokyo-office/';
const tactile = `${prefix}frontage/tactile-paving.geometry.json`;
const cover = `${prefix}street/utility-cover.geometry.json`;
const bollard = `${prefix}street/stainless-bollard.geometry.json`;
function place(id, entry, position, parameters) {
  const item = { id, entry, transform: [[1, 0, 0], [0, 1, 0], [0, 0, 1], position] };
  if (parameters) item.parameters = parameters;
  composition.world.items.push(item);
}

const paint = `${prefix}road-paint.material.ts`;
replace(/<material id="street-paint"[^\n]+/, `<material id="street-paint" recipe="${paint}" recipe-mapping="metric" recipe-texel-density="160"/>`);
replace(/(<profile id="street-surface-plan"[^\n]+)>\n(?: +<hole[^\n]+\n)+ +<\/profile>/, '$1/>');
replace(/(<slab id="(?:crosswalk-stripe|lane-marking)-\d+"[^\n]+)elevation="-0\.12" thickness="0\.001"/g,
  '$1elevation="-0.118" thickness="0.001"');

// Both ramps share a clear line west of the Screened Service and Dark Ribbon corners.
const crossing = { left: 0.55, right: 3.15, center: 1.85, road: 5.83, curb: 6.13, top: 7.63 };
replace(/(<profile id="crosswalk-stripe-\d+-plan" points=")([^"]+)("\/>)/g,
  (_, opening, outline, close) => opening + outline.replace(/\b(3\.500|6\.800) /g,
    x => `${x.startsWith('3') ? crossing.left : crossing.right} `) + close);
// The new round cover takes the place of the rectangular cover inside the north ramp.
replace(/^    <hole points="1\.150 7\.170; 1\.870 7\.170; 1\.870 6\.580; 1\.150 6\.580"\/>\n/m, '');
replace(/^  <profile id="screened-corner-utilities-rim-plan"[\s\S]+?^  <slab id="screened-corner-utilities-seated-cover"[^\n]+\n/m, '');
const pitch = 0.3;
const warningColumns = 5;
const warningRows = 2;
const guideRows = 3;
const tileLeft = crossing.center - warningColumns * pitch / 2;
const coverRadius = 0.32;
const fixed = n => String(Number(n.toFixed(7)));
const point = coordinates => coordinates.map(fixed).join(' ');
const points = outline => outline.map(point).join('; ');
const street = [];

for (const [side, sign, material] of [['north', 1, 'honed-walk'], ['south', -1, 'station-setts']]) {
  const y = distance => sign * distance;
  const crossingNotch = [[-3, y(crossing.curb)], [crossing.left, y(crossing.curb)],
    [crossing.left, y(crossing.top)], [crossing.right, y(crossing.top)],
    [crossing.right, y(crossing.curb)], [18 - (sign > 0 ? 1 : 0), y(crossing.curb)]];
  const warningStart = 7.81;
  const guideStart = warningStart + warningRows * pitch;
  const end = guideStart + guideRows * pitch;
  const right = tileLeft + warningColumns * pitch;
  const guideLeft = crossing.center - pitch / 2;
  const guideRight = guideLeft + pitch;
  const tactileOutline = [[tileLeft, y(warningStart)], [right, y(warningStart)],
    [right, y(guideStart)], [guideRight, y(guideStart)], [guideRight, y(end)],
    [guideLeft, y(end)], [guideLeft, y(guideStart)], [tileLeft, y(guideStart)]];
  const center = sign > 0 ? [4.42, 7.14] : [4.38, -6.91];
  const manhole = Array.from({ length: 64 }, (_, i) => {
    const angle = -i * 2 * Math.PI / 64;
    return [center[0] + coverRadius * Math.cos(angle), center[1] + coverRadius * Math.sin(angle)];
  });
  replace(new RegExp(String.raw`  <profile id="${side}-approach-1-plan" points="([^"\n]+)">\n([\s\S]*?)  </profile>`),
    (_, original, existingHoles) => {
      const bounds = original.split('; ').slice(sign > 0 ? 2 : 0, sign > 0 ? 4 : 2);
      if (sign < 0) bounds.reverse();
      const outline = `${points(crossingNotch)}; ${bounds.join('; ')}`;
      return `  <profile id="${side}-approach-1-plan" points="${outline}">\n${existingHoles}  </profile>\n` +
        `  <profile id="${side}-approach-1-paving-plan" points="${outline}">\n${existingHoles}` +
        `    <hole points="${points(tactileOutline)}"/>\n    <hole points="${points(manhole)}"/>\n  </profile>`;
    });
  // Surface insets leave a single continuous collision receiver for the approach.
  replace(new RegExp(`  <slab id="${side}-approach-1"[^\n]+`),
    `  <slab id="${side}-approach-1" profile="${side}-approach-1-plan" elevation="0" thickness="0.22" visible="false"/>\n` +
    `  <slab id="${side}-approach-1-paving" profile="${side}-approach-1-paving-plan" elevation="0" thickness="0.22" material="${material}" collidable="false"/>`);

  replace(new RegExp(`  <box id="${side}-curb"[^\n]+`),
    [[-26, crossing.left], [crossing.right, 224]].map(([left, right], i) =>
      `  <box id="${side}-curb-${i}" position="${point([left, sign > 0 ? crossing.road : y(crossing.curb), -0.12])}" width="${fixed(right - left)}" depth="0.30" height="0.12" material="street-curb"/>`).join('\n'));

  street.push(
    `  <path id="${side}-curb-ramp-axis" points="${point([crossing.center, y(crossing.road), -0.12])}; ${point([crossing.center, y(crossing.top), 0])}"/>`,
    `  <ramp id="${side}-curb-ramp" path="${side}-curb-ramp-axis" width="${fixed(crossing.right - crossing.left)}" thickness="0.18" material="${material}"/>`,
    `  <profile id="${side}-tactile-seat-plan" points="${points(tactileOutline)}"/>`,
    `  <slab id="${side}-tactile-bedding" profile="${side}-tactile-seat-plan" elevation="-0.018" thickness="0.202" material="street-concrete" collidable="false"/>`,
  );
  for (let row = 0; row < warningRows + guideRows; row++) {
    const warning = row < warningRows;
    const columns = warning ? warningColumns : 1;
    const start = warning ? tileLeft : guideLeft;
    const bottom = y(warningStart + (row + (sign < 0 ? 1 : 0)) * pitch);
    for (let column = 0; column < columns; column++) {
      place(`${side}-tactile-${row}-${column}`, tactile, [start + column * pitch, bottom, 0],
        { pattern: warning ? 'warning' : 'directional' });
    }
  }
  place(`${side}-round-utility-cover`, cover, [...center, 0]);
  for (const [i, x] of [0.12, 3.58].entries()) {
    place(`${side}-crossing-bollard-${i}`, bollard, [x, y(6.42), 0]);
  }
}
replace(/<\/architecture>/, `${street.join('\n')}\n</architecture>`);

const catalog = new Map(libraryAssets().map(({ key, path }) => [key, path]));
const facadePanels = `${prefix}facade-panels.material.ts`;
assert(catalog.has(facadePanels), `Missing catalog entry ${facadePanels}`);
composition.modules[facadePanels] = await readFile(catalog.get(facadePanels), 'utf8');
const refreshed = new Set([tactile, cover, bollard,
  `${prefix}banded-corner.geometry.json`, `${prefix}frontage/banded-corner-forecourt.geometry.json`,
  `${prefix}frontage/silver-slab-frontage.geometry.json`, `${prefix}service-roof-block.geometry.json`]);
const companions = new Map();
const entryDirectory = posix.dirname(project.entry);
for (const key of refreshed) {
  assert(catalog.has(key), `Missing catalog entry ${key}`);
  let text = await readFile(catalog.get(key), 'utf8');
  const item = JSON.parse(text);
  for (const { generator } of item.parts) {
    if (generator.kind === 'item' && generator.entry.startsWith(prefix) && !composition.modules[generator.entry]) {
      refreshed.add(generator.entry);
    }
  }
  for (const binding of [...Object.values(item.slots ?? {}), ...Object.values(item.layers ?? {}).flat()]) {
    if (catalog.has(binding.entry) && !composition.modules[binding.entry]) {
      composition.modules[binding.entry] = await readFile(catalog.get(binding.entry), 'utf8');
    }
  }
  for (const [reference] of text.matchAll(/(?:@standard\/tokyo-office\/|\.\.?\/)[^"\n]+\.(?:png|jpg|glb)(?=")/g)) {
    const asset = reference.startsWith('.') ? posix.join(posix.dirname(key), reference) : reference;
    assert(catalog.has(asset), `Missing catalog companion ${asset}`);
    const name = basename(asset);
    assert(!companions.has(name) || companions.get(name) === catalog.get(asset), `Conflicting companion ${name}`);
    companions.set(name, catalog.get(asset));
    project.assets[name] ??= posix.join(entryDirectory, name);
    text = text.replaceAll(reference, name);
  }
  composition.modules[key] = text;
}
composition.modules = withLibraryImports(composition.modules);

await mkdir(join(output, entryDirectory), { recursive: true });
for (const [name, path] of Object.entries(project.assets)) {
  await mkdir(dirname(join(output, path)), { recursive: true });
  await copyFile(companions.get(name) ?? join(source, path), join(output, path));
}
const settingsPath = join(output, project.assets['.superspec-project-settings.json']);
const settings = await load(settingsPath);
const { views } = await load(new URL('./sidewalk.views.json', import.meta.url));
settings.views.unshift(...views);
await save(settingsPath, settings);
await writeFile(join(output, project.entry), aml);
await save(join(output, project.composition), composition);
await save(join(output, 'project.studio.json'), { ...project, lighting: null });
console.log(`Staged ${composition.world.items.length} placements in ${output}`);
