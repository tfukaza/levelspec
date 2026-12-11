import type layout from "./layout.json";
type SurveyBrush = typeof layout.brushes[number];
type Box = ReturnType<typeof dimensions>;
type Lookup = (id: number) => Box;
type Face = { span: number; depth: number; at: (along: number, inward: number, zOffset?: number) => number[] };

// Finishes and upper volumes for the central hall. The port retains the
// surveyed collision, with small native fillets at the courtyard corners.
const lowerWalls = [
  { yaw: 0, ids: [683, 684, 685, 686, 687, 688, 689, 690] },
  { yaw: 90, ids: [80, 81, 82, 83, 84, 85, 86, 87] },
  { yaw: 180, ids: [382, 383, 384, 385, 386, 387, 388, 389] },
  { yaw: 270, ids: [90, 91] },
];
const lowerDividers = [[78, 0], [79, 180]];
const lowerPosts = [399, 400, 700, 701];
const middleWalls = [92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 390, 391, 392, 398, 691, 692, 693, 699];
const lowerWindowBays = [[81, 82, 90], [85, 86, 90], [383, 384, 180], [387, 388, 180], [684, 685, 0], [688, 689, 0]];
const courtyardWindowBays = [[93, 94, 90], [97, 98, 90]];
const galleryDecks = [63, 64, 72, 73, 74, 75, 393, 694];
const balconyGuards = [
  { side: "north", front: [394, 395], returns: [396, 397], caps: [447, 448], tint: "#b8794c" },
  { side: "south", front: [695, 696], returns: [697, 698], caps: [748, 749], tint: "#4d6680" },
];
const courtyardPlanter = 76;
const planterCornerRadius = 0.29;
const bridgeDeck = 65;
const bridgeGuards = [67, 68];
const bridgeCaps = [150, 151];

export const hallBrushIds = new Set([
  ...lowerWalls.flatMap(({ ids }) => ids), ...lowerPosts, ...middleWalls, ...galleryDecks,
  ...lowerDividers.map(([id]) => id), courtyardPlanter, bridgeDeck, ...bridgeGuards, ...bridgeCaps,
  ...balconyGuards.flatMap(({ front, returns, caps }) => [...front, ...returns, ...caps]),
]);

const family = "@standard/industrial";
const gallery = "hall-gallery-concrete";
const coping = "hall-gallery-coping";
const steel = "hall-graphite-steel";
const tread = "hall-bridge-tread-finish";
const powerWall = "hall-courtyard-power-concrete";
const inlay = "hall-courtyard-inlay";
const dimensions = ({ minX, maxX, minY, maxY, minZ, maxZ }: SurveyBrush) => ({
  x: minX, y: -maxZ, z: minY,
  width: maxX - minX, depth: maxZ - minZ, height: maxY - minY,
});
const n = (value: number) => Number(value.toFixed(4));
const v = (...values: number[]) => values.map(n).join(" ");

// The normal points into the hall. Offsets along it stay inside the source wall.
function wallFace({ x, y, z, width, depth }: Box, yaw: number): Face {
  switch (yaw) {
    case 0: return { span: width, depth, at: (along, inward, zOffset = 0) => [x + along, y + inward, z + zOffset] };
    case 90: return { span: depth, depth: width, at: (along, inward, zOffset = 0) => [x + width - inward, y + along, z + zOffset] };
    case 180: return { span: width, depth, at: (along, inward, zOffset = 0) => [x + width - along, y + depth - inward, z + zOffset] };
    case 270: return { span: depth, depth: width, at: (along, inward, zOffset = 0) => [x + inward, y + depth - along, z + zOffset] };
  }
  throw Error("A hall wall needs an orthogonal orientation.");
}

function box(id: string, { x, y, z, width, depth, height }: Box, material: string, yaw = 0) {
  const rotation = yaw ? ` rotation="0 0 ${yaw}"` : "";
  return `  <box id="hall-${id}" position="${v(x, y, z)}"${rotation} width="${n(width)}" depth="${n(depth)}" height="${n(height)}" material="${material}" collidable="false"/>`;
}

function wallBox(id: string, face: Pick<Face, "at" | "span">, yaw: number, range: {start?: number; inset?: number; base?: number; width?: number; depth: number; height: number}, material: string) {
  const { start = 0, inset = 0, base = 0, width = face.span, depth, height } = range;
  const [x, y, z] = face.at(start, inset, base);
  return box(id, { x, y, z, width, depth, height }, material, yaw);
}

function item(id: string, entry: string, position: number[], rotation: number[], parameters: Record<string, unknown>) {
  return `  <visual-item id="hall-${id}" src="${entry}" position="${v(...position)}" rotation="${v(...rotation)}" parameters='${JSON.stringify(parameters)}'/>`;
}

const points = (outline: number[][]) => outline.map(point => v(...point)).join("; ");

function rectangle(left: number, south: number, right: number, north: number) {
  return [[left, south], [right, south], [right, north], [left, north]];
}

function profile(id: string, outline: number[][], hole?: number[][]) {
  const start = `  <profile id="hall-${id}" points="${points(outline)}"`;
  return hole
    ? [start + ">", `    <hole points="${points([...hole].reverse())}"/>`, "  </profile>"]
    : [start + "/>"];
}

function slab(id: string, plan: string, elevation: number, thickness: number, material: string, physical = false) {
  const flags = physical ? 'visible="false"' : 'collidable="false"';
  return `  <slab id="hall-${id}" profile="hall-${plan}" elevation="${n(elevation)}" thickness="${n(thickness)}" material="${material}" ${flags} playable="false"/>`;
}

function roundedRectangle(left: number, south: number, right: number, north: number, radius: number) {
  const corners = [
    [right - radius, south + radius, -90], [right - radius, north - radius, 0],
    [left + radius, north - radius, 90], [left + radius, south + radius, 180],
  ];
  return corners.flatMap(([x, y, start]) => Array.from({ length: 7 }, (_, index) => {
    const angle = (start + index * 15) * Math.PI / 180;
    return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
  }));
}

function courtyardDeck(brush: Lookup) {
  const main = brush(63);
  const landing = brush(64);
  const north = brush(393);
  const south = brush(694);
  const right = main.x + main.width;
  const back = main.y + main.depth;
  const outline = [
    [main.x, main.y], [south.x, main.y], [south.x, south.y],
    [south.x + south.width, south.y], [south.x + south.width, main.y], [right, main.y],
    [right, back], [north.x + north.width, back], [north.x + north.width, north.y + north.depth],
    [north.x, north.y + north.depth], [north.x, back], [main.x, back],
    [main.x, landing.y + landing.depth], [landing.x, landing.y + landing.depth],
    [landing.x, landing.y], [main.x, landing.y],
  ];
  const bed = brush(courtyardPlanter);
  const { x, y, width, depth } = bed;
  const margin = 0.29;
  return [
    ...profile("courtyard-deck-plan", outline),
    slab("deck-63", "courtyard-deck-plan", main.z + main.height, main.height, gallery),
    ...profile("courtyard-deck-inlay-plan", roundedRectangle(x - margin, y - margin, x + width + margin, y + depth + margin, 0.43),
      roundedRectangle(x, y, x + width, y + depth, planterCornerRadius)),
    `  <face-material id="hall-courtyard-deck-inlay" host="hall-deck-63" face="top" profile="hall-courtyard-deck-inlay-plan" material="${inlay}"/>`,
  ];
}

function galleryDeck(brush: Lookup) {
  const court = brush(63);
  const south = brush(73);
  const north = brush(72);
  const west = brush(74);
  const east = brush(75);
  return [
    ...profile("gallery-deck-plan", rectangle(court.x, court.y, court.x + court.width, court.y + court.depth),
      rectangle(west.x + west.width, south.y + south.depth, east.x, north.y)),
    slab("deck-72", "gallery-deck-plan", north.z + north.height, north.height, gallery),
  ];
}

function balconyFences(brush: Lookup) {
  return balconyGuards.flatMap(({ side, front, returns, tint }) => front.map((id, index) => {
    const rail = brush(id);
    const wall = brush(returns[index]);
    const west = index === 0;
    const x = wall.x + wall.width / 2;
    const y = side === "north" ? wall.y : wall.y + wall.depth;
    const corner = rail.y + rail.depth / 2;
    const end = west ? rail.x + rail.width : rail.x;
    // Recess the open ends to keep the footplates inside the deck and the center opening clear.
    const inset = 0.04;
    return item(`balcony-${side}-${west ? "west" : "east"}-fence`, `${family}/pipe-fence.geometry.json`,
      [x, y, rail.z], [0, 0, 0], {
        nodes: [[0, side === "north" ? inset : -inset, 0], [0, n(corner - y), 0],
          [n(end - x + (west ? -inset : inset)), n(corner - y), 0]],
        height: rail.height, tint,
      });
  }));
}

function raisedLawn(bed: Box) {
  const { x, y, z, width, depth, height } = bed;
  const top = z + height;
  const soil = top - 0.083;
  const edge = 0.17;
  const toe = 0.135;
  const outside = roundedRectangle(x, y, x + width, y + depth, planterCornerRadius);
  const inner = roundedRectangle(x + edge, y + edge, x + width - edge, y + depth - edge, 0.22);
  return [
    ...profile("courtyard-planter-body-plan", outside),
    slab("courtyard-planter-toe", "courtyard-planter-body-plan", z + toe, toe, inlay),
    slab("courtyard-planter-body", "courtyard-planter-body-plan", soil, soil - z - toe, gallery),
    ...profile("courtyard-planter-coping-plan", outside, inner),
    slab("courtyard-planter-coping", "courtyard-planter-coping-plan", top, top - soil, coping),
    ...profile("courtyard-planter-soil-plan", inner),
    slab("courtyard-planter-soil", "courtyard-planter-soil-plan", soil + 0.001, 0.012, "m-soil"),
    `  <foliage id="grass-76" role="courtyard-grass" position="${v(x + width / 2, y + depth / 2, soil + 0.002)}" width="${n(width - 0.48)}" depth="${n(depth - 0.48)}"/>`,
  ];
}

function courtyardMiddleWall(id: number, source: Box) {
  if (id === 398 || id === 699) {
    const y = source.y < 0 ? -9 : 8.5;
    return [-4.5, 0.75].map((x, bay) => box(`pier-${id}-lintel-${bay}`, {
      ...source, x, y, width: 3.75, depth: 0.5,
    }, gallery));
  }
  if (source.z !== 3.5) return [box(`pier-${id}`, source, gallery)];
  const toe = 0.14;
  return [
    box(`pier-${id}-skirt`, { ...source, height: toe }, inlay),
    box(`pier-${id}`, { ...source, z: source.z + toe, height: source.height - toe }, gallery),
  ];
}

function factoryWindow(brush: Lookup, [sillId, headId, yaw]: number[]) {
  const sill = brush(sillId);
  const head = brush(headId);
  const face = wallFace(sill, yaw);
  const sillTop = sill.z + sill.height;
  // The canonical frame starts 12 mm behind its placement datum.
  return item(`factory-window-${sillId}`, `${family}/factory-window.geometry.json`,
    face.at(0, -0.012, sill.height), [0, 0, yaw],
    { width: n(face.span), height: n(head.z - sillTop), lights: face.span >= 2.75 ? 4 : 3, glass: "clear" });
}

function courtyardCorners(base: number, top: number) {
  const radius = 0.82;
  const arc = Array.from({ length: 13 }, (_, index) => {
    const angle = index * Math.PI / 24;
    return [radius * (1 - Math.sin(angle)), radius * (1 - Math.cos(angle))];
  });
  return ([
    ["southwest", -6.5, -8.5, 1, 1], ["southeast", 6.5, -8.5, -1, 1],
    ["northeast", 6.5, 8.5, -1, -1], ["northwest", -6.5, 8.5, 1, -1],
  ] as const).flatMap(([corner, x, y, sx, sy]) => {
    const id = `courtyard-corner-${corner}`;
    const plan = [[x, y], ...arc.map(([dx, dy]) => [x + sx * dx, y + sy * dy])];
    const lightX = x + (sx > 0 ? 0.64 : -0.83);
    const lightY = y + (sy > 0 ? 0.92 : -2.44);
    const toe = 0.14;
    return [
      ...profile(`${id}-plan`, plan),
      slab(`${id}-collider`, `${id}-plan`, top, top - base, gallery, true),
      slab(`${id}-skirt`, `${id}-plan`, base + toe, toe, inlay),
      slab(id, `${id}-plan`, top, top - base - toe, gallery),
      `  <box id="hall-${id}-light" position="${v(lightX, lightY, top - 0.025)}" width="0.19" depth="1.52" height="0.025" material="m-lamp" collidable="false" lighting-fixture="baked"/>`,
    ];
  });
}

function lowerWall(source: Box, id: number, yaw: number, finish = "warm-white-painterly") {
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
      lines.push(item(`wall-${id}-bay-${bay}`, `${family}/factory-wall.geometry.json`,
        face.at(along, depth - 0.214), direction, { width, height, finish }));
      lines.push(item(`wall-${id}-outer-${bay}`, `${family}/ribbed-profile.geometry.json`,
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
    ] as const) {
      lines.push(item(`wall-${id}-${side}`, `${family}/ribbed-profile.geometry.json`, face.at(along, inward, sheetBase),
        [0, 0, bearing], { width: span, height: sheetHeight, appearance: finish }));
    }
    const trimBase = sheetBase > 0 ? 0 : sheetHeight;
    lines.push(wallBox(`wall-${id}-flashing`, face, yaw, { base: trimBase, depth, height: trim }, steel));
  }
  return lines;
}

function iSection(width: number, height: number, web: number, flange: number) {
  const w = width / 2;
  const h = height / 2;
  const waist = web / 2;
  const lip = h - flange;
  return [[-w, -h], [w, -h], [w, -lip], [waist, -lip], [waist, lip], [w, lip],
    [w, h], [-w, h], [-w, lip], [-waist, lip], [-waist, -lip], [-w, -lip]]
    .map(point => point.map(n));
}

function steelMember(id: string, at: number[], yaw: number, length: number, section: ReturnType<typeof iSection>) {
  return item(id, `${family}/steel-member.geometry.json`, at, [90, 0, yaw], { length: n(length), section });
}

function hallFrame(brush: Lookup) {
  const deck = brush(63);
  const beamHeight = 0.27;
  const beamWidth = 0.18;
  const beamSeat = deck.z - beamHeight;
  const primary = iSection(beamWidth, beamHeight, 0.018, 0.018);
  const secondary = iSection(0.12, 0.16, 0.012, 0.014);
  const rows = [-4.885, 4.885];
  const columns = [-4, 4];
  const innerWalls = [-6.5, 6.5];
  const beamRuns = [innerWalls[0], ...columns, innerWalls[1]];
  const inset = beamWidth / 2;
  return [
    ...lowerPosts.flatMap(id => {
      const source = brush(id);
      const { x, y, z, width, depth } = source;
      const plate = 0.035;
      return [
        box(`post-${id}-base`, { ...source, height: plate }, steel),
        item(`post-${id}`, `${family}/steel-member.geometry.json`,
          [x + width / 2, y + depth / 2, z + plate], [0, 0, 0],
          { length: n(beamSeat - z - 2 * plate), section: iSection(width, depth, 0.045, 0.045) }),
        box(`post-${id}-head`, { ...source, z: beamSeat - plate, height: plate }, steel),
      ];
    }),
    ...rows.flatMap((y, row) => beamRuns.slice(0, -1).map((x, bay) =>
      steelMember(`crossbeam-${row}-${bay}`, [x, y, deck.z - beamHeight / 2], 90, beamRuns[bay + 1] - x, primary))),
    ...columns.flatMap((x, column) => [
      [deck.y + 0.5, rows[0] - inset], [rows[0] + inset, rows[1] - inset], [rows[1] + inset, deck.y + deck.depth - 0.5],
    ].map(([start, end], bay) =>
      steelMember(`stringer-${column}-${bay}`, [x, end, deck.z - 0.08], 0, end - start, secondary))),
  ];
}

function steelBridge(deck: Box, guards: Box[]) {
  const surface = deck.z + deck.height;
  const plate = 0.04;
  const length = deck.width / 2;
  const stringer = iSection(0.12, deck.height - plate, 0.012, 0.016);
  return [
    box("bridge-tread", { ...deck, z: surface - plate, height: plate }, tread),
    ...guards.flatMap((guard, side) => {
      const { x, y, z, width, depth, height } = guard;
      const inner = side === 0 ? 0 : depth;
      const web = 0.018;
      const flange = 0.045;
      const direction = side === 0 ? 1 : -1;
      // The plate girders double as the solid guards. Their webs keep the
      // surveyed clear width and their flanges fit within the guarded deck.
      const section = [[0, 0], [depth, 0], [depth, flange], [web, flange],
        [web, height - flange], [depth, height - flange], [depth, height], [0, height]]
        .map(([u, v]) => [n(direction * u), n(v)]);
      if (direction < 0) section.reverse();
      return [
        ...[0, 1].flatMap(bay => [
          steelMember(`bridge-girder-${side}-${bay}`, [x + bay * length, y + inner, z], 90, length, section),
          steelMember(`bridge-stringer-${side}-${bay}`,
            [x + bay * length, y + depth / 2, deck.z + (deck.height - plate) / 2], 90, length, stringer),
        ]),
        ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map(station => box(`bridge-girder-stiffener-${side}-${station}`, {
          x: x + Math.min(width - 0.08, Math.max(0, station * width / 8 - 0.04)),
          y: y + (side === 0 ? web : 0), z: z + flange,
          width: 0.08, depth: depth - web, height: height - 2 * flange,
        }, steel)),
      ];
    }),
  ];
}

function lightwell(roofWest: Box, roofEast: Box, roofSouth: Box, roofNorth: Box) {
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

function courtyardWindows(id: string, face: Pick<Face, "at" | "span">, yaw: number, { start, span, inset, base, height, bays = Math.ceil(span / 0.98) }: {start: number; span: number; inset: number; base: number; height: number; bays?: number}) {
  const width = span / bays;
  const groups = Math.ceil(bays / 12);
  return Array.from({ length: groups }, (_, index) => {
    const first = Math.floor(index * bays / groups);
    const end = Math.floor((index + 1) * bays / groups);
    return item(`${id}-${index + 1}`, "@standard/window/courtyard-window.geometry.json",
      face.at(start + first * width, inset, base), [0, 0, yaw], { width, height, bayCount: end - first });
  });
}

const shellDepth = 0.26;
const facadeSetback = 0.064;
const powerHalfWidth = 1.62;
const innerOverhang = 0.25;

function curtainFace(from: number[], to: number[], base: number) {
  const [x, y] = from;
  const dx = to[0] - x;
  const dy = to[1] - y;
  const span = Math.hypot(dx, dy);
  return {
    span,
    yaw: Math.atan2(dy, dx) * 180 / Math.PI,
    at: (u: number, d = 0, z = 0) => [x + (u * dx - d * dy) / span, y + (u * dy + d * dx) / span, base + z],
  };
}

function continuousCurtain(id: string, halfX: number, halfY: number, base: number, height: number, { inner, service }: {inner: boolean; service: boolean}) {
  const perimeter = rectangle(-halfX, -halfY, halfX, halfY);
  const wallEdge = inner
    ? rectangle(-halfX - shellDepth, -halfY - shellDepth, halfX + shellDepth, halfY + shellDepth)
    : rectangle(-halfX + shellDepth, -halfY + shellDepth, halfX - shellDepth, halfY - shellDepth);
  const sill = 0.26;
  const lintel = 0.18;
  const windowHeight = n(height - sill - lintel);
  const corner = inner ? 0.28 : 0.44;
  const sides = inner ? ["west", "north", "east", "south"] : ["south", "east", "north", "west"];
  const contour = inner ? [perimeter[0], perimeter[3], perimeter[2], perimeter[1]] : perimeter;
  return [
    ...profile(`${id}-wall-section`, inner ? wallEdge : perimeter, inner ? perimeter : wallEdge),
    slab(`${id}-sill`, `${id}-wall-section`, base + sill, sill, gallery),
    slab(`${id}-lintel`, `${id}-wall-section`, base + height, lintel, gallery),
    ...(inner ? ([
      ["southwest", -halfX - shellDepth, -halfY - shellDepth],
      ["southeast", halfX, -halfY - shellDepth],
      ["northeast", halfX, halfY],
      ["northwest", -halfX - shellDepth, halfY],
    ] as const).map(([name, x, y]) => box(`${id}-${name}-return`, {
      x, y, z: base + sill, width: shellDepth, depth: shellDepth, height: windowHeight,
    }, gallery)) : []),
    ...sides.flatMap((side, index) => {
      const face = curtainFace(contour[index], contour[(index + 1) % contour.length], base);
      const { span, yaw } = face;
      // Outer corners use one square pier per vertex. Inside corners use
      // pairs of returns, so the straight gasket lands on the same face.
      const supports = inner
        ? [[0, corner], [span - corner, corner]]
        : [[0, corner], [span - corner, corner - shellDepth]];
      const hasPower = service && (side === "north" || side === "south");
      const bayStart = span / 2 - powerHalfWidth;
      const bayEnd = span / 2 + powerHalfWidth;
      const glazing = hasPower
        ? [[corner, bayStart - corner], [bayEnd, span - corner - bayEnd]]
        : [[corner, span - 2 * corner]];
      const finishedWall = (name: string, start: number, width: number, material = gallery) =>
        wallBox(`${id}-${side}-${name}`, face, yaw, { start, width, depth: shellDepth, base: sill, height: windowHeight }, material);
      return [
        ...supports.map(([start, width], support) => finishedWall(`jamb-${support + 1}`, start, width)),
        ...(hasPower ? [finishedWall("power-wall", bayStart, 2 * powerHalfWidth, powerWall)] : []),
        ...glazing.flatMap(([start, width], opening) => courtyardWindows(
          `${id}-${side}-glazing-${opening + 1}`, face, yaw, {
            start, span: width, inset: facadeSetback, base: sill, height: windowHeight, bays: Math.round(width / 0.98),
          },
        )),
      ];
    }),
  ];
}

function glazedGallery(base: number) {
  const outerX = 7;
  const outerY = 9;
  const outline = rectangle(-outerX, -outerY, outerX, outerY);
  const levels = [
    { id: "glass-gallery", innerX: 3.3, innerY: 4.6, height: 3.09, service: true },
    { id: "upper-gallery", innerX: 4.0, innerY: 5.55, height: 2.60, service: false },
    { id: "roof-gallery", innerX: 4.65, innerY: 6.45, height: 2.60, service: false },
  ];
  const deckThickness = 0.27;
  let floor = base;
  return levels.flatMap(({ id, innerX, innerY, height, service }) => {
    const roof = n(floor + height + deckThickness);
    const aperture = rectangle(-innerX + innerOverhang, -innerY + innerOverhang, innerX - innerOverhang, innerY - innerOverhang);
    const geometry = [
      ...continuousCurtain(id, outerX, outerY, floor, height, { inner: false, service }),
      ...continuousCurtain(`${id}-lightwell`, innerX, innerY, floor, height, { inner: true, service }),
      ...profile(`${id}-roof-plan`, outline, aperture),
      slab(`${id}-roof`, `${id}-roof-plan`, roof, deckThickness, gallery),
    ];
    floor = roof;
    return geometry;
  });
}



export function industrialHall(brushes: SurveyBrush[]) {
  const brush = (id: number) => dimensions(brushes[id]);
  return [
    "  <!-- Concrete factory hall, rounded courtyard and stacked open gallery rings. -->",
    `  <material id="${gallery}" role="gallery-concrete"/>`,
    `  <material id="${coping}" role="gallery-edge-concrete"/>`,
    `  <material id="${powerWall}" role="power-wall-concrete"/>`,
    `  <material id="${steel}" recipe="@standard/metal/brushed.material.ts" recipe-mapping="metric" recipe-parameters='{"tint":[0.022,0.024,0.026],"brushed":false,"roughness":0.64,"metalness":0.66,"edgeWidth":0.0056,"edgeRoughness":0.29,"edgeReflectance":1.35,"glint":1.65,"reflection":0.35}'/>`,
    `  <material id="${tread}" recipe="@standard/metal/tread-plate.material.ts" recipe-mapping="metric"/>`,
    `  <material id="${inlay}" role="gallery-edge-concrete" color="#50595b" roughness="0.71" recipe-mapping="metric" recipe-parameters='{"tint":[0.23,0.27,0.28],"baseContrastReduction":0.63}'/>`,
    ...courtyardDeck(brush),
    ...balconyFences(brush),
    ...galleryDeck(brush),
    ...lowerWalls.flatMap(({ ids }) => ids.map(id => box(`wall-${id}-concrete`, brush(id), gallery))),
    ...lowerWindowBays.map(bay => factoryWindow(brush, bay)),
    ...lowerDividers.flatMap(([id, yaw]) => {
      const source = brush(id);
      const face = wallFace(source, yaw);
      return [
        ...lowerWall(source, id, yaw, "charcoal-painterly"),
        wallBox(`divider-${id}-caution`, face, yaw, { inset: -0.006, base: 0.47, depth: 0.006, height: 0.1 }, "m-yellow"),
      ];
    }),
    ...hallFrame(brush),
    ...steelBridge(brush(bridgeDeck), bridgeGuards.map(brush)),
    ...middleWalls.flatMap(id => courtyardMiddleWall(id, brush(id))),
    ...courtyardWindowBays.map(bay => factoryWindow(brush, bay)),
    ...raisedLawn(brush(courtyardPlanter)),
    ...courtyardCorners(brush(63).z + brush(63).height, brush(72).z),
    ...lightwell(brush(74), brush(75), brush(73), brush(72)),
    ...glazedGallery(brush(72).z + brush(72).height),
  ];
}
