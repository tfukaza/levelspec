// Rebuild both Teal entrance stair companions with this script.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { writeEntryStepShell } from './entry-step-shell.mjs';

const catalog = new URL('../assets/tokyo-office/', import.meta.url);
const readItem = path => JSON.parse(readFileSync(new URL(path, catalog), 'utf8'));
const tower = readItem('teal.geometry.json');
const frontage = readItem('frontage/teal-frontage.geometry.json');
const stairPart = frontage.parts.find(part => part.id === 'west-entry-stair');
const matPart = frontage.parts.find(part => part.id === 'west-entry-tread-insert');
const [originX, originY] = stairPart.placement.position;
const [[matX, matY], [matRight], [, matBack]] = tower.parameters.westMatOpening.default[0];
const metres = value => Math.round(value * 1e6) / 1e6;
const matWidth = metres(matRight - matX);
const matDepth = metres(matBack - matY);
const matFitGap = 0.001;
const upperGrade = 0.453;
const matRecess = 0.022;
assert.deepEqual(tower.parameters.westMatOpening.default[0],
  [[matX, matY], [matRight, matY], [matRight, matBack], [matX, matBack]], 'The catalog mat pocket is rectangular.');
assert.deepEqual(matPart.generator.size.map(metres),
  [matWidth - 2 * matFitGap, matDepth - 2 * matFitGap, matRecess - 2 * matFitGap].map(metres),
  'The mat insert dimensions must fit the catalog recess.');
assert.deepEqual(matPart.placement.position.map(metres),
  [matX + matFitGap, matY + matFitGap, upperGrade - matRecess + 2 * matFitGap].map(metres),
  'The mat insert must sit in the catalog recess at finished grade.');

const width = 9.7;
const depth = 3.27;
const nose = 0.008;
const seamWidth = 0.0065;
function stoneJoints(stations, from, to, recess = 0.004) {
  return stations.map((station, index) => {
    const setback = [0, 0.0011, 0.0003, 0.0019, 0.0015, 0.0022, 0.0026, 0.0007][index];
    return {x: station - seamWidth / 2, y: from + setback, width: seamWidth, depth: to - from - 2 * setback, recess};
  });
}
const westStations = Array.from({length: 7}, (_, index) => 1.21 * (index + 1));
const westLandingStations = Array.from({length: 8}, (_, index) => 0.66 + 1.20 * index);
const westMatPocket = { x: metres(matX - originX), y: metres(matY - originY), width: matWidth, depth: matDepth, recess: matRecess };
const drainPocket = { x: 0.32, y: 0.576, width: 8.8, depth: 0.144, recess: 0.064 };
// Independent continuous slip nosings and the metal pocket rims finish each stone field.
const steps = [
  { run: 0, rise: 0.145, joints: stoneJoints(westStations, 0.037, 0.471) },
  { run: 0.48, rise: 0.295, pocket: drainPocket, joints: [
    ...stoneJoints(westStations, 0.516, drainPocket.y - 0.009),
    ...stoneJoints(westStations, drainPocket.y + drainPocket.depth + 0.009, 0.981),
  ] },
  { run: 0.99, rise: upperGrade, pocket: westMatPocket, joints: [
    ...stoneJoints(westLandingStations, 1.03, westMatPocket.y - 0.009, 0.002),
    ...stoneJoints(westLandingStations, westMatPocket.y + westMatPocket.depth + 0.009, 3.215, 0.002),
  ] },
];

const target = new URL('../assets/tokyo-office/frontage/teal-west-stair.glb', import.meta.url);
const { weldedVertices, triangles } = writeEntryStepShell({ width, depth, nose, steps,
  generator: 'Teal west entrance stair', shellName: 'West entrance stair shell',
  materialName: 'West stair stone', jointMaterial: 'Recessed stone mortar', target });
console.log(`${target.pathname}: ${weldedVertices} welded vertices, ${triangles} triangles`);

const eastStations = Array.from({length: 6}, (_, index) => 0.635 + 1.22 * index);
const eastSteps = [
  { run: 0, rise: 0.15, nose: 0.014, joints: stoneJoints(eastStations, 0.042, 0.37) },
  { run: 0.38, rise: 0.295, nose: 0.014, joints: stoneJoints(eastStations, 0.422, 0.75) },
  { run: 0.76, rise: 0.436, nose: 0.031, joints: stoneJoints(eastStations, 0.814, 1.12) },
];
const eastTarget = new URL('../assets/tokyo-office/frontage/teal-east-stair.glb', import.meta.url);
const east = writeEntryStepShell({ width: 7.41, depth: 3.67, nose: 0.008, steps: eastSteps,
  generator: 'Teal east entrance stair', shellName: 'East entrance stair shell',
  materialName: 'East stair stone', jointMaterial: 'Recessed stone mortar', target: eastTarget });
console.log(`${eastTarget.pathname}: ${east.weldedVertices} welded vertices, ${east.triangles} triangles`);
