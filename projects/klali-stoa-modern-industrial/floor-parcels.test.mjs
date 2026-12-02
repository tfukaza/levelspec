import assert from 'node:assert/strict';
import test from 'node:test';
import { floorParcelManifest } from './floor-parcels.mjs';
import { readFloorSurvey } from './floor-survey.mjs';
import { floorTreatment } from './floor-treatment.mjs';

const survey = readFloorSurvey();
const manifest = floorParcelManifest(survey);
const world = ({placement, boundary}) => boundary.map(([x, y]) => [x + placement[0], y + placement[1]]);

function contains(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
  }
  return inside;
}

test('placing the local rings covers the exact survey once per elevation', () => {
  for (const level of survey.levels) {
    const parcels = manifest.parcels.filter(p => p.level === level.id);
    const rings = parcels.map(world);
    assert.ok(parcels.every(p => p.placement[2] === level.z));
    assert.deepEqual(parcels.flatMap(p => p.sourceBrushes).sort(), level.floors.map(f => f.id).sort());
    // Coverage is constant between consecutive coordinates on each axis:
    // both the source and the delivered polygons consist of axial edges.
    const intervals = (axis, locations) => {
      const cuts = [...new Set([...locations, ...rings.flat().map(p => p[axis])])].sort((a, b) => a - b);
      return cuts.slice(1).map((upper, i) => (upper + cuts[i]) / 2);
    };
    const xs = intervals(0, level.floors.flatMap(f => [f.x, f.x + f.w]));
    const ys = intervals(1, level.floors.flatMap(f => [f.y, f.y + f.h]));
    for (const x of xs) for (const y of ys) {
      const count = rings.filter(ring => contains(ring, x, y)).length;
      const hasFloor = level.floors.some(f => f.x < x && x < f.x + f.w && f.y < y && y < f.y + f.h);
      assert.equal(count, Number(hasFloor), `${level.id} at ${x},${y}`);
    }
  }
});

test('the footbridge shares its two three-metre ends only with the upper landings', () => {
  const seams = manifest.sharedFloorEdges.filter(s => s.parcels.includes('footbridge'));
  assert.deepEqual(seams, [
    {parcels: ['upper-hall-and-balconies', 'footbridge'], segment: [[7, -1.5], [7, 1.5]]},
    {parcels: ['footbridge', 'east-terrace'], segment: [[23, -1.5], [23, 1.5]]},
  ]);
  assert.deepEqual(manifest.pavingDatum, {worldOrigin: [0, 0], rotationRadians: 0});
});

test('the north hall inlay reaches the planter and follows it when the planter moves', () => {
  const street = survey.levels.find(level => level.id === 'street');
  const bed = street.obstacles.find(o => o.id === 'brush-406');
  const entrance = level => floorTreatment(level).surface.match(/<path data-access="brush-0" d="([^"]+)"/)?.[1];
  assert.equal(entrance(street), 'M-1.5 9H1.5V11H6.5V12.5H-1.5Z');
  const moved = {...street, obstacles: street.obstacles.map(o => o === bed ? {...bed, y: bed.y + 1} : o)};
  assert.equal(entrance(moved), 'M-1.5 9H1.5V12H6.5V13.5H-1.5Z');
});
