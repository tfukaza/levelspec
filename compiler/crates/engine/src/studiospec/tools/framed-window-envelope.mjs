// Assembly coordinates are the original building's local, Z-up metres.
// The storefront and the west wall are fixed datums. Width changes move the east wall.
const library = '@standard/tokyo-office/framed-kit/';
const facadeLeft = -7.2;
const facadeFront = -5.2;
const bayPitch = 1.39;
const floorPitch = 3.36;
const glazingLeft = -6.47;
const firstMullion = -5.0775;
const rotations = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[0, 1, 0], [-1, 0, 0], [0, 0, 1]],
  [[-1, 0, 0], [0, -1, 0], [0, 0, 1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
];

// The assembly's common dimensions are exact authored millimetres or half millimetres.
// Canonicalize floating-point sums before delivering parameters or placement coordinates.
function metres(value) {
  return Number(value.toFixed(6));
}

export function framedEnvelope({
  bayCount = 7,
  officeFloors = 4,
  endRemainder = 0,
  depth = 10.4,
  facadeTint,
} = {}) {
  if (!Number.isInteger(bayCount) || bayCount < 7 ||
      !Number.isInteger(officeFloors) || officeFloors < 2 || officeFloors > 9 ||
      !Number.isFinite(endRemainder) || !Number.isFinite(depth) || depth < 9.3 || depth > 18) {
    throw new RangeError('The envelope needs at least seven bays, two to nine office floors, and an enclosure depth of 9.3 to 18 metres.');
  }

  const extraWidth = metres((bayCount - 7) * bayPitch + endRemainder);
  const width = metres(14.4 + extraWidth);
  const height = metres(20.11 + (officeFloors - 4) * floorPitch);
  const roofLevel = metres(height + 0.27);
  const ribbonWidth = metres(9.66 + extraWidth);
  const openingRight = metres(glazingLeft + ribbonWidth);
  const lastMullion = metres(firstMullion + (bayCount - 2) * bayPitch);
  const lastPane = metres(openingRight - 0.085 - lastMullion - 0.0125);
  if (width < 13.62 || width + 0.16 > 23 || ribbonWidth > 18 || lastPane < 0.65 || lastPane > 2.9) {
    throw new RangeError('The requested end bay must accommodate a seated pane of 0.65 to 2.9 metres, the fixed lobby and directory, and the enclosure width.');
  }

  const east = metres(facadeLeft + width);
  const rear = metres(facadeFront + depth);
  const depthDelta = metres(depth - 10.4);
  const tint = facadeTint === undefined ? {} : { facadeTint };
  const items = [];
  function place(id, asset, position, parameters, turns = 0) {
    items.push({
      id,
      entry: `${library}${asset}.geometry.json`,
      ...(parameters ? { parameters } : {}),
      transform: [...rotations[turns], position.map(metres)],
    });
  }

  place('foundation', 'stone-foundation', [-7.28, -5.28, 0], { width: metres(width + 0.16), depth: metres(depth + 0.16) });
  place('wall-street', 'street-wall', [facadeLeft, facadeFront, 0.25], { ribbonWidth, officeFloors, ...tint });
  place('wall-east', 'east-wall', [east, facadeFront, 0.25], { depth, officeFloors }, 1);
  place('wall-west', 'west-wall', [facadeLeft, rear, 0.25], { depth, officeFloors }, 3);
  place('wall-rear', 'rear-wall', [east, rear, 0.25], { width, officeFloors, ...tint }, 2);

  for (let floor = 0; floor < officeFloors; floor += 1) {
    const offset = floor * floorPitch;
    const windowHeadBase = 4.65 + offset;
    const row = `office-${floor + 1}`;
    const glassDepth = floor === 0 ? -4.671 : -4.7005;
    const finish = floor === 0 ? 'Umber' : 'Blue';
    place(`${row}-frame`, 'window-frame', [glazingLeft, -4.77, windowHeadBase], { width: ribbonWidth });
    place(`${row}-fascia`, 'fascia', [-6.48, -5.25, 3.8 + offset], { width: metres(ribbonWidth + 0.03) });

    for (let bay = 0; bay < bayCount; bay += 1) {
      // Panes stop under the glazing pockets in the perimeter or the adjacent mullion.
      // Only the final pane's width changes for an off-grid remainder.
      const left = bay === 0 ? glazingLeft + 0.085 : firstMullion + (bay - 1) * bayPitch + 0.0125;
      const right = bay === bayCount - 1 ? openingRight - 0.085 : firstMullion + bay * bayPitch - 0.0125;
      place(`${row}-pane-${bay + 1}`, 'glazing-pane', [left, glassDepth, windowHeadBase + 0.085], { width: metres(right - left), finish });
      if (bay + 1 < bayCount) {
        // The next pane uses this same cap. Ends are capped at the fascia or follow a real joint.
        place(`${row}-mullion-${bay + 1}`, 'mullion', [firstMullion + bay * bayPitch, -4.84, 3.92 + offset]);
      }
    }
  }
  place('office-roof-band', 'fascia', [-6.48, -5.25, 3.92 + officeFloors * floorPitch], { width: metres(ribbonWidth + 0.03), depth: 0.24, height: 0.36, arris: 0.026 });

  const sideFrame = { width: 0.88, height: 1.25, depth: 0.14, border: 0.07 };
  const serviceGlass = { width: 0.746, height: 1.116, thickness: 0.029, finish: 'Service' };
  function sideWindows(side, count, origins, x, y, firstZ, direction, turns) {
    for (let floor = 0; floor < count; floor += 1) {
      const z = firstZ + floor * floorPitch;
      origins.forEach((origin, index) => {
        const id = `${side}-window-${floor + 1}-${index + 1}`;
        place(`${id}-frame`, 'window-frame', [x - direction * 0.16, y + direction * origin, z], sideFrame, turns);
        place(`${id}-pane`, 'glazing-pane', [x - direction * 0.2155, y + direction * (origin + 0.067), z + 0.067], serviceGlass, turns);
      });
    }
  }
  sideWindows('east', officeFloors + 1, [5.25, 7.68], east, facadeFront, 1.91, 1, 1);
  sideWindows('west', officeFloors, [2.18, 4.2], facadeLeft, rear, 5.2, -1, 3);
  place('west-service-entry', 'single-service-entry', [-6.901, 2 + depthDelta, 0]);
  place('rear-service-entry', 'double-service-entry', [3.23 + extraWidth, 4.966 + depthDelta, 0]);
  place('rear-service-grille', 'service-return-grille', [2.01 + extraWidth, 4.96 + depthDelta, 0.43]);

  const roofWidth = metres(width + 0.05);
  const roofDepth = metres(depth + 0.05);
  const roofEast = east + 0.025;
  const roofRear = rear + 0.025;
  place('roof-deck', 'roof-deck', [-7.225, -5.225, height], { width: roofWidth, depth: roofDepth, ...tint });
  place('roof-coping-street', 'roof-coping', [-7.225, -5.225, roofLevel], { length: roofWidth, ...tint });
  place('roof-coping-east', 'roof-coping', [roofEast, -5.225, roofLevel], { length: roofDepth, ...tint }, 1);
  place('roof-coping-rear', 'roof-coping', [roofEast, roofRear, roofLevel], { length: roofWidth, ...tint }, 2);
  place('roof-coping-west', 'roof-coping', [-7.225, roofRear, roofLevel], { length: roofDepth, ...tint }, 3);
  place('roof-overrun', 'roof-overrun', [-5.91, 0.87, roofLevel]);
  place('roof-main-unit', 'roof-mechanical-unit', [-2.69, 1.75, roofLevel]);
  place('roof-vestibule-unit', 'roof-lobby-unit', [-2.14, -2.75, roofLevel]);
  place('roof-duct', 'roof-duct', [0.11, -1.29, roofLevel + 0.66]);
  place('roof-conduit', 'roof-conduit', [-5.98, 1.65, roofLevel + 0.19]);

  return {
    width,
    depth,
    height,
    collision: {
      kind: 'box',
      center: [metres(facadeLeft + width / 2), metres(facadeFront + depth / 2), metres(height / 2)],
      size: [width, depth, height],
    },
    items,
  };
}
