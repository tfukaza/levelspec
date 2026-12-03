// Visual finishes for the central hall. The port keeps the surveyed brushes for collision.
const lowerWalls = [
  { yaw: 0, ids: [683, 684, 685, 686, 687, 688, 689, 690] },
  { yaw: 90, ids: [80, 81, 82, 83, 84, 85, 86, 87] },
  { yaw: 180, ids: [382, 383, 384, 385, 386, 387, 388, 389] },
  { yaw: 270, ids: [90, 91] },
];
const lowerDividers = [[78, 0], [79, 180]];
const lowerPosts = [399, 400, 700, 701];
const middleWalls = [67, 68, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 390, 391, 392, 398, 691, 692, 693, 699];
const galleryDecks = [63, 65, 72, 73, 74, 75, 393, 694];

export const hallBrushIds = new Set([
  ...lowerWalls.flatMap(({ ids }) => ids), ...lowerPosts, ...middleWalls, ...galleryDecks,
  ...lowerDividers.map(([id]) => id),
]);

const family = "@standard/industrial";
const gallery = "hall-gallery-concrete";
const coping = "hall-gallery-coping";
const steel = "hall-graphite-steel";
const powerWall = "hall-courtyard-power-concrete";
const dimensions = ({ minX, maxX, minY, maxY, minZ, maxZ }) => ({
  x: minX, y: -maxZ, z: minY,
  width: maxX - minX, depth: maxZ - minZ, height: maxY - minY,
});
const n = value => Number(value.toFixed(4));
const v = (...values) => values.map(n).join(" ");

// The normal points into the hall. Offsets along it stay inside the source wall.
function wallFace({ x, y, z, width, depth }, yaw) {
  switch (yaw) {
    case 0: return { span: width, depth, at: (along, inward, zOffset = 0) => [x + along, y + inward, z + zOffset] };
    case 90: return { span: depth, depth: width, at: (along, inward, zOffset = 0) => [x + width - inward, y + along, z + zOffset] };
    case 180: return { span: width, depth, at: (along, inward, zOffset = 0) => [x + width - along, y + depth - inward, z + zOffset] };
    case 270: return { span: depth, depth: width, at: (along, inward, zOffset = 0) => [x + inward, y + depth - along, z + zOffset] };
  }
}

function box(id, { x, y, z, width, depth, height }, material, yaw = 0) {
  const rotation = yaw ? ` rotation="0 0 ${yaw}"` : "";
  return `  <box id="hall-${id}" position="${v(x, y, z)}"${rotation} width="${n(width)}" depth="${n(depth)}" height="${n(height)}" material="${material}" collidable="false"/>`;
}

function wallBox(id, face, yaw, range, material) {
  const { start = 0, inset = 0, base = 0, width = face.span, depth, height } = range;
  const [x, y, z] = face.at(start, inset, base);
  return box(id, { x, y, z, width, depth, height }, material, yaw);
}

function item(id, entry, position, rotation, parameters) {
  return `  <visual-item id="hall-${id}" src="${entry}" position="${v(...position)}" rotation="${v(...rotation)}" parameters='${JSON.stringify(parameters)}'/>`;
}

function lowerWall(source, id, yaw, finish = "warm-white-painterly") {
  const { height } = source;
  const face = wallFace(source, yaw);
  const { span, depth } = face;
  const lines = [];
  const direction = [0, 0, yaw];
  if (span >= 1.2 && height >= 1.2) {
    // Close the gap between the external liner and the light factory panels on the inside.
    lines.push(wallBox(`wall-${id}-core`, face, yaw, { inset: 0.038, depth: depth - 0.22, height }, gallery));
    const count = Math.ceil(span / 4);
    for (let bay = 0; bay < count; bay++) {
      const width = n(span / count);
      const along = bay * width;
      lines.push(item(`wall-${id}-bay-${bay}`, `${family}/factory-wall.item.json`,
        face.at(along, depth - 0.214), direction, { width, height, finish }));
      lines.push(item(`wall-${id}-outer-${bay}`, `${family}/ribbed-profile.item.json`,
        face.at(along, 0.046, 0.62), direction, { width, height: n(height - 0.62), appearance: finish }));
    }
    lines.push(wallBox(`wall-${id}-outer-plinth`, face, yaw, { depth: 0.038, height: 0.62 }, gallery));
    for (let bay = 1; bay < count; bay++) {
      lines.push(wallBox(`wall-${id}-seam-${bay}`, face, yaw, {
        start: span * bay / count - 0.027, inset: depth - 0.056, width: 0.054, depth: 0.049, height,
      }, steel));
    }
  } else {
    // Short spandrels keep the surveyed window apertures open. Their skins, backing and
    // folded sill or head close the entire existing thickness without an exposed gap.
    const trim = 0.065;
    const sheetBase = source.z > 0 ? trim : 0;
    const sheetHeight = n(height - trim);
    lines.push(wallBox(`wall-${id}-core`, face, yaw, {
      inset: 0.031, depth: depth - 0.062, base: sheetBase, height: sheetHeight,
    }, gallery));
    for (const [side, along, inward, bearing] of [
      ["outer", 0, 0.046, yaw], ["inner", span, depth - 0.046, (yaw + 180) % 360],
    ]) {
      lines.push(item(`wall-${id}-${side}`, `${family}/ribbed-profile.item.json`, face.at(along, inward, sheetBase),
        [0, 0, bearing], { width: span, height: sheetHeight, appearance: finish }));
    }
    const trimBase = sheetBase > 0 ? 0 : sheetHeight;
    lines.push(wallBox(`wall-${id}-flashing`, face, yaw, { base: trimBase, depth, height: trim }, steel));
  }
  return lines;
}

function lowerPost(source, id) {
  const { x, y, z, width, depth, height } = source;
  const beamSeat = 0.17;
  const cover = 0.014;
  const base = 0.045;
  const cap = 0.04;
  const shaft = n(height - beamSeat - base - cap);
  const web = 0.028;
  const flange = 0.048;
  const w = width / 2 - cover;
  const d = depth / 2 - cover;
  const section = [[-w, -d], [w, -d], [w, -d + flange], [web, -d + flange], [web, d - flange],
    [w, d - flange], [w, d], [-w, d], [-w, d - flange], [-web, d - flange], [-web, -d + flange], [-w, -d + flange]]
    .map(point => point.map(n));
  // The casing closes the two sides of the rolled section. The four plates
  // butt at the corners and present the same occupied footprint as the brush.
  const covers = [
    ["front", x, y, width, cover],
    ["rear", x, y + depth - cover, width, cover],
    ["left", x, y + cover, cover, depth - 2 * cover],
    ["right", x + width - cover, y + cover, cover, depth - 2 * cover],
  ];
  return [
    box(`post-${id}-foot`, { ...source, height: base }, steel),
    item(`post-${id}`, `${family}/steel-member.item.json`, [x + width / 2, y + depth / 2, z + base], [0, 0, 0],
      { length: shaft, section }),
    ...covers.map(([side, x, y, width, depth]) => box(`post-${id}-${side}-plate`, {
      x, y, width, depth, z: z + base, height: shaft,
    }, steel)),
    box(`post-${id}-cap`, { ...source, z: z + height - beamSeat - cap, height: cap + beamSeat }, steel),
  ];
}

function lightwell(roofWest, roofEast, roofSouth, roofNorth) {
  const left = roofWest.x + roofWest.width;
  const right = roofEast.x;
  const near = roofSouth.y + roofSouth.depth;
  const far = roofNorth.y;
  const rim = 0.2;
  const underside = roofWest.z;
  const top = roofWest.z + roofWest.height;
  return [
    `  <profile id="hall-lightwell-rim-plan" points="${v(left - rim, near - rim)}; ${v(right + rim, near - rim)}; ${v(right + rim, far + rim)}; ${v(left - rim, far + rim)}">`,
    `    <hole points="${v(left, near)}; ${v(left, far)}; ${v(right, far)}; ${v(right, near)}"/>`,
    "  </profile>",
    `  <slab id="hall-lightwell-rim" profile="hall-lightwell-rim-plan" elevation="${n(top + 0.17)}" thickness="0.17" material="${coping}" collidable="false" playable="false"/>`,
    `  <slab id="hall-lightwell-soffit-edge" profile="hall-lightwell-rim-plan" elevation="${n(underside)}" thickness="0.025" material="${coping}" collidable="false" playable="false"/>`,
  ];
}

function courtyardWindows(id, face, yaw, { start, span, inset, base, height }) {
  const bays = Math.ceil(span / 0.98);
  const width = span / bays;
  const groups = Math.ceil(bays / 12);
  return Array.from({ length: groups }, (_, index) => {
    const first = Math.floor(index * bays / groups);
    const end = Math.floor((index + 1) * bays / groups);
    return item(`${id}-${index + 1}`, "@standard/window/courtyard-window.item.json",
      face.at(start + first * width, inset, base), [0, 0, yaw], { width, height, bayCount: end - first });
  });
}

function lightwellWalls({ base, halfWidth, halfDepth, curbHeight, roofBottom }) {
  const wallDepth = 0.26;
  const inset = 0.095;
  const lintel = 0.18;
  const powerHalfWidth = 1.62;
  const height = roofBottom - base;
  const glassHeight = n(height - curbHeight - lintel);
  // Each wall's local +Y points away from the open court. The sill and lintel
  // stay on that side, as do the corner returns and the solid power bay.
  const screens = [
    { side: "south", yaw: 180, x: -halfWidth, y: -halfDepth - wallDepth, width: 2 * halfWidth, depth: wallDepth },
    { side: "east", yaw: 270, x: halfWidth, y: -halfDepth, width: wallDepth, depth: 2 * halfDepth },
    { side: "north", yaw: 0, x: -halfWidth, y: halfDepth, width: 2 * halfWidth, depth: wallDepth },
    { side: "west", yaw: 90, x: -halfWidth - wallDepth, y: -halfDepth, width: wallDepth, depth: 2 * halfDepth },
  ];
  const corners = [
    ["southwest", -halfWidth - wallDepth, -halfDepth - wallDepth], ["southeast", halfWidth, -halfDepth - wallDepth],
    ["northwest", -halfWidth - wallDepth, halfDepth], ["northeast", halfWidth, halfDepth],
  ];
  return [
    ...corners.map(([corner, x, y]) => box(`lightwell-${corner}-return`, {
      x, y, z: base, width: wallDepth, depth: wallDepth, height,
    }, gallery)),
    box("lightwell-power-wall", {
      x: -powerHalfWidth, y: halfDepth, z: base, width: 2 * powerHalfWidth, depth: wallDepth, height,
    }, powerWall),
    ...screens.flatMap(({ side, yaw, ...source }) => {
      const face = wallFace({ ...source, z: base }, yaw);
      const runs = side === "north"
        ? [["west", 0, halfWidth - powerHalfWidth], ["east", halfWidth + powerHalfWidth, halfWidth - powerHalfWidth]]
        : [["run", 0, face.span]];
      return runs.flatMap(([label, start, span]) => {
        const id = `lightwell-${side}-${label}`;
        return [
          wallBox(`${id}-sill`, face, yaw, { start, width: span, depth: wallDepth, height: curbHeight }, coping),
          ...courtyardWindows(`${id}-windows`, face, yaw, { start, span, inset, base: curbHeight, height: glassHeight }),
          wallBox(`${id}-lintel`, face, yaw, {
            start, width: span, depth: wallDepth, base: height - lintel, height: lintel,
          }, gallery),
        ];
      });
    }),
  ];
}

function glazedGallery(base) {
  const halfWidth = 6.6;
  const halfDepth = 8.55;
  const pier = 0.55;
  const curbHeight = 0.31;
  const glassHeight = 2.78;
  const roofBottom = base + curbHeight + glassHeight;
  const footprint = { x: -halfWidth, y: -halfDepth, z: base, width: 2 * halfWidth, depth: 2 * halfDepth };
  const inset = 0.095;
  const apertureX = 3.3;
  const apertureY = 4.6;
  const elevations = [
    ["south", 0], ["east", 90], ["north", 180], ["west", 270],
  ];
  const corners = [
    ["southwest", -halfWidth, -halfDepth], ["southeast", halfWidth - pier, -halfDepth],
    ["northwest", -halfWidth, halfDepth - pier], ["northeast", halfWidth - pier, halfDepth - pier],
  ];
  return [
    ...corners.map(([corner, x, y]) => box(`glass-gallery-${corner}-pier`, {
      x, y, z: base, width: pier, depth: pier, height: roofBottom - base,
    }, gallery)),
    ...elevations.flatMap(([side, yaw]) => {
      const face = wallFace(footprint, yaw);
      const span = face.span - 2 * pier;
      return [
        wallBox(`glass-gallery-${side}-sill`, face, yaw, {
          start: pier, width: span, depth: 0.28, height: curbHeight,
        }, coping),
        // Separate the glazing from the playable courtyard a level underneath.
        // Window frames and the roof overhang remain inside the surveyed roof.
        ...courtyardWindows(`glass-gallery-${side}-windows`, face, yaw, {
          start: pier, span, inset, base: curbHeight, height: glassHeight,
        }),
      ];
    }),
    ...lightwellWalls({ base, halfWidth: apertureX, halfDepth: apertureY, curbHeight, roofBottom }),
    `  <profile id="hall-glass-gallery-roof-plan" points="-6.72 -8.67; 6.72 -8.67; 6.72 8.67; -6.72 8.67">`,
    `    <hole points="${v(-apertureX, -apertureY)}; ${v(-apertureX, apertureY)}; ${v(apertureX, apertureY)}; ${v(apertureX, -apertureY)}"/>`,
    "  </profile>",
    `  <slab id="hall-glass-gallery-roof" profile="hall-glass-gallery-roof-plan" elevation="${n(roofBottom + 0.27)}" thickness="0.27" material="${gallery}" collidable="false" playable="false"/>`,
    ...[["west", -4.02, -2.07, -2.25], ["east", 1.95, 2.07, 2.25]].flatMap(([side, x, exitX, y]) => [
      item(`glass-gallery-${side}-plug-arm`, `${family}/steel-member.item.json`,
        [x, y, roofBottom - 0.06], [0, 90, 0], { length: 2.07 }),
      box(`glass-gallery-${side}-plug-hanger`, {
        x: exitX - 0.075, y: y - 0.075, z: roofBottom - 0.21,
        width: 0.15, depth: 0.15, height: 0.066,
      }, steel),
    ]),
  ];
}

export function industrialHall(brushes) {
  const brush = id => dimensions(brushes[id]);
  const length = 8.46;
  return [
    "  <!-- Central factory hall, concrete courtyard and glazed third-storey gallery. -->",
    `  <material id="${gallery}" role="gallery-concrete"/>`,
    `  <material id="${coping}" role="gallery-edge-concrete"/>`,
    `  <material id="${powerWall}" role="power-wall-concrete"/>`,
    `  <material id="${steel}" recipe="@standard/metal/brushed.material.ts" recipe-mapping="metric" recipe-parameters='{"tint":[0.022,0.024,0.026],"brushed":false,"roughness":0.64,"metalness":0.66,"edgeWidth":0.0056,"edgeRoughness":0.29,"edgeReflectance":1.35,"glint":1.65,"reflection":0.35}'/>`,
    ...galleryDecks.map(id => box(`deck-${id}`, brush(id), gallery)),
    ...lowerWalls.flatMap(({ yaw, ids }) => ids.flatMap(id => lowerWall(brush(id), id, yaw))),
    ...lowerDividers.flatMap(([id, yaw]) => {
      const source = brush(id);
      const face = wallFace(source, yaw);
      return [
        ...lowerWall(source, id, yaw, "charcoal-painterly"),
        wallBox(`divider-${id}-caution`, face, yaw, { inset: -0.006, base: 0.47, depth: 0.006, height: 0.1 }, "m-yellow"),
      ];
    }),
    ...lowerPosts.flatMap(id => lowerPost(brush(id), id)),
    ...[-5, 5].map(y => item(`crossbeam-${y < 0 ? "south" : "north"}`, `${family}/steel-member.item.json`,
      [-length / 2, y, 3.17], [0, 90, 0], { length })),
    ...middleWalls.map(id => box(`pier-${id}`, brush(id), gallery)),
    ...lightwell(brush(74), brush(75), brush(73), brush(72)),
    ...glazedGallery(brush(72).z + brush(72).height),
  ];
}
