import { abs, add, div, floor, hash, length, min, mul, rotate, sampleData, seed, smoothstep, sub, vec2, vec3 } from "@superspec/material/v1";
import type { Scalar, ScalarInput, Vec2, Vec3 } from "@superspec/material/v1";
import { modulo } from "@standard/modules/noise.material";

const site = (cell: Vec2): Vec2 =>
  add(add(cell, 0.5), mul(sub(vec2(hash(cell, seed("pigment-site-x")), hash(cell, seed("pigment-site-y"))), 0.5), 0.46));

// The jitter and feather are bounded so no site outside the 3x3 neighborhood
// can win or contribute to the blend, even right on a lattice boundary.
const siteDistance = (at: Vec2, cell: Vec2): Scalar => length(sub(at, site(cell)));
const rowDistances = (at: Vec2, columns: Vec3, row: Scalar): Vec3 =>
  vec3(siteDistance(at, vec2(columns.x, row)), siteDistance(at, vec2(columns.y, row)), siteDistance(at, vec2(columns.z, row)));
const rowMin = (row: Vec3): Scalar => min(row.x, min(row.y, row.z));

const mirror = (at: Vec2): Vec2 => sub(1, abs(sub(mul(sub(at, floor(at)), 2), 1)));
const rotationFor = (cell: Vec2): Scalar => mul(6.283185307, hash(cell, seed("pigment-rotation")));
const offsetFor = (cell: Vec2): Vec2 =>
  vec2(hash(cell, seed("pigment-offset-u")), hash(cell, seed("pigment-offset-v")));
const sampleCell = (at: Vec2, cell: Vec2): Scalar =>
  sampleData("textures/standard-concrete-v1-variation.png",
    mirror(add(mul(rotate(sub(at, site(cell)), rotationFor(cell)), 0.5), offsetFor(cell)))).x;

// Most of a Voronoi cell uses its own texture transform. Competing cells share
// a narrow feather, and all cells meeting at a junction contribute there.
const feather = (distance: Scalar, nearest: Scalar): Scalar => sub(1, smoothstep(0, 0.18, sub(distance, nearest)));
const weightedPatch = (at: Vec2, cell: Vec2, weight: Scalar): Vec2 => vec2(mul(sampleCell(at, cell), weight), weight);
const blendRow = (at: Vec2, columns: Vec3, row: Scalar, distances: Vec3, nearest: Scalar): Vec2 =>
  add(add(weightedPatch(at, vec2(columns.x, row), feather(distances.x, nearest)),
    weightedPatch(at, vec2(columns.y, row), feather(distances.y, nearest))),
    weightedPatch(at, vec2(columns.z, row), feather(distances.z, nearest)));

const composite = (sum: Vec2): Scalar => div(sum.x, sum.y);
const blendCells = (at: Vec2, columns: Vec3, rows: Vec3, first: Vec3, second: Vec3, third: Vec3, nearest: Scalar): Scalar =>
  composite(add(add(blendRow(at, columns, rows.x, first, nearest), blendRow(at, columns, rows.y, second, nearest)),
    blendRow(at, columns, rows.z, third, nearest)));
const nearestBlend = (at: Vec2, columns: Vec3, rows: Vec3, first: Vec3, second: Vec3, third: Vec3): Scalar =>
  blendCells(at, columns, rows, first, second, third, min(rowMin(first), min(rowMin(second), rowMin(third))));
const neighbors = (at: Vec2, columns: Vec3, rows: Vec3): Scalar =>
  nearestBlend(at, columns, rows, rowDistances(at, columns, rows.x), rowDistances(at, columns, rows.y),
    rowDistances(at, columns, rows.z));

// Assign sites to sampling slots by lattice index modulo three. A slot only
// changes when its previous and next sites have zero weight, keeping mip
// derivatives stable for all contributing samples at a neighborhood boundary.
const latticeIndex = (start: Scalar, slot: ScalarInput): Scalar => add(start, modulo(sub(slot, start), 3));
const latticeSlots = (start: Scalar): Vec3 => vec3(latticeIndex(start, 0), latticeIndex(start, 1), latticeIndex(start, 2));
const pigmentAt = (at: Vec2): Scalar =>
  neighbors(at, latticeSlots(sub(floor(at.x), 1)), latticeSlots(sub(floor(at.y), 1)));

export const tiledConcretePigment = (at: Vec2, scale: ScalarInput): Scalar =>
  pigmentAt(rotate(div(at, scale), 0.47));
