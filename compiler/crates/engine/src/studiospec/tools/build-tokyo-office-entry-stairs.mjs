// Run with node crates/engine/src/studiospec/tools/build-tokyo-office-entry-stairs.mjs [asset-key].
import { writeEntryStepShell } from './entry-step-shell.mjs';

const catalog = new URL('../assets/tokyo-office/frontage/', import.meta.url);
const entrances = [
  {
    key: 'dark-ribbon-entry-stair',
    shellName: 'Dark Ribbon reception landing',
    width: 3.62,
    depth: 0.79,
    nose: 0.008,
    // Origin (-5.9, -9.2, -0.04). Treads finish at .098, .196 and .294 m.
    steps: [
      { run: 0, rise: 0.138, pocket: { x: 0.022, y: 0.029, width: 3.576, depth: 0.145, recess: 0.098 } },
      { run: 0.37, rise: 0.236, pocket: { x: 0.118, y: 0.379, width: 3.395, depth: 0.092, recess: 0.022 } },
      { run: 0.64, rise: 0.334 },
    ],
  },
  {
    key: 'framed-window-entry-stair',
    shellName: 'Framed Window storefront landing',
    width: 9.74,
    depth: 1.296,
    nose: 0.006,
    // Origin (-6.51, -5.756, -.02). Stone finishes at .165 and .331 m over the cast core.
    steps: [
      { run: 0, rise: 0.154 },
      { run: 0.279, rise: 0.319, pocket: { x: 0.078, y: 0.324, width: 9.564, depth: 0.148, recess: 0.121 } },
    ],
  },
];

const requestedKey = process.argv[2];
const targets = requestedKey ? entrances.filter(({ key }) => key === requestedKey) : entrances;
if (!targets.length) throw Error(`Unknown entry stair: ${requestedKey}`);
for (const { key, ...entry } of targets) {
  const { weldedVertices, triangles } = writeEntryStepShell({
    ...entry,
    generator: 'Tokyo office cast entry stair',
    materialName: 'Cast threshold stone',
    target: new URL(key + '.glb', catalog),
  });
  console.log(key, weldedVertices, 'welded vertices,', triangles, 'triangles');
}
