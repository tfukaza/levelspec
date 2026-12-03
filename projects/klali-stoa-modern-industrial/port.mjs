import { readFileSync, writeFileSync } from "node:fs";
import { floorBrushes, floorThickness, plazaFloors } from "./floor-aml.mjs";
import { hallBrushIds, industrialHall } from "./hall-industrial.mjs";

// This frozen survey is the original Klali map, before the Kowloon adaptations.
const survey = new URL("./layout.json", import.meta.url);
const { brushes, tSpawns, ctSpawns } = JSON.parse(readFileSync(survey, "utf8"));
const scene = new URL("scene.aml", import.meta.url);

const lines = [
  '<architecture version="1" id="klali-stoa-modern-industrial" name="Stoa · Modern Industrial"',
  '              units="meters" validation="premap" theme="modern-industrial"',
  '              lighting-profile="stoa-painterly.lighting.ts">',
  '  <!-- Klali Stoa brush survey. The original index is retained in each brush ID. -->',
  `  <material id="m-white" role="wall-concrete" color="#bbbdbf" roughness="0.81" recipe-mapping="metric"
            recipe-parameters='{"tint":[0.47,0.45,0.403],"baseContrastReduction":0.54}'/>`,
  `  <material id="m-floor" role="wall-concrete" color="#8e939a" roughness="0.82"
            recipe-mapping="metric" recipe-preview-resolution="512"
            recipe-parameters='{"tint":[0.38,0.37,0.35],"mottleScale":0.8,"roughness":0.77,"baseContrastReduction":0.35,"detailSize":0.6}'/>`,
  `  <material id="m-pave" role="paving-tile" color="#969998" roughness="0.79"
            recipe-mapping="metric" recipe-parameters='{"tint":[0.33,0.36,0.37],"roughness":0.79}'/>`,
  '  <material id="m-dark" role="service-metal" color="#353a3f" roughness="0.49" metalness="0.65"/>',
  '  <material id="m-wood" role="bench-wood" color="#925f42" roughness="0.62" recipe-mapping="metric"/>',
  '  <material id="m-lamp" color="#e5dcc5" roughness="0.47" emissive="#ffe9ba" emissive-strength="0.35"/>',
  '  <material id="m-roof" color="#777c80" roughness="0.86"/>',
  '  <material id="m-orange" color="#b8794c" roughness="0.71"/>',
  '  <material id="m-blue" color="#4d6680" roughness="0.71"/>',
  '  <material id="m-teal" color="#5c8380" roughness="0.71"/>',
  '  <material id="m-yellow" color="#be9a55" roughness="0.71"/>',
  '  <material id="m-soil" color="#51503c" roughness="0.98"/>',
  '  <material id="m-backdrop" color="#a5a7a5" roughness="0.90"/>',
];

const n = value => Number(value.toFixed(4));
const v = (...coords) => coords.map(n).join(" ");
// The game uses Y-up. Reflect its horizontal Z into AML Y to retain handedness.
const plan = ({ minX, minZ, maxX, maxZ }) => [minX, -maxZ, maxX, -minZ];

/** Writes the corner and extent attributes shared by boxes and massing placements. */
function dimensions([x, y, maxX, maxY], base, top) {
  return `position="${v(x, y, base)}" width="${n(maxX - x)}" depth="${n(maxY - y)}" height="${n(top - base)}"`;
}

/** Preserves the independence of the source brush's drawing and collision flags. */
function box(id, rect, base, top, material, { visible = true, collidable = true } = {}) {
  const fixture = material === "lamp" ? ` lighting-fixture="${liveHallLights.has(id) ? "runtime" : "baked"}"` : "";
  lines.push(`  <box id="${id}" ${dimensions(rect, base, top)} material="m-${material}"${visible ? "" : ' visible="false"'}${collidable ? "" : ' collidable="false"'}${fixture}/>`);
}

// The two fixtures over the central hall give Studio live spotlights to inspect.
const liveHallLights = new Set(["brush-88", "brush-89"]);

// The survey's fill order sliced matching blocks differently on each side.
// Keep its hidden collision boxes but partition the *visible* blocks on the
// same grid, at the stair landing and the two ends of each recessed side lane.
const quarters = [
  { name: "Northwest", sx: -1, sy: 1, court: 763, lane: 765, courtStyle: "glass", laneStyle: "glass" },
  { name: "Northeast", sx: 1, sy: 1, court: 764, lane: 767, courtStyle: "metal", laneStyle: "glass" },
  { name: "Southwest", sx: -1, sy: -1, court: 768, lane: 771, courtStyle: "ribbon", laneStyle: "glass" },
  { name: "Southeast", sx: 1, sy: -1, court: 769, lane: 772, courtStyle: "metal", laneStyle: "glass" },
];

function quarter({ name, sx, sy, court, lane, courtStyle, laneStyle }) {
  const rect = (x, y, right, end) => [
    sx > 0 ? x : -right, sy > 0 ? y : -end,
    sx > 0 ? right : -x, sy > 0 ? end : -y,
  ];
  const { minY: base, maxY: roof } = brushes[court];
  const visual = { collidable: false };
  lines.push(`  <!-- ${name} court, cross lane and recessed side passage. -->`);
  function office(index, bounds, style, label, front) {
    const id = `brush-${index}`;
    box(`${id}-foundation`, bounds, base, 0, "white", visual);
    lines.push(`  <building id="${id}-office" label="${name} ${label}" subtheme="office-${style}" front-edge="${front}" floors="2" seed="${index}" collidable="false" ${dimensions(bounds, 0, roof)}/>`);
  }
  office(court, rect(10, 9, 16, 20), courtStyle, "court offices", sx < 0 ? 1 : 3);
  office(lane, rect(sx > 0 ? 11 : 10, 2, 19, 9), laneStyle, "cross lane offices", sy > 0 ? 0 : 2);
  box(`brush-${court}-return-inner`, rect(16, 9, 19, 14), base, roof, "white", visual);
  box(`brush-${court}-return-outer`, rect(16, 18, 19, 20), base, roof, "white", visual);
}

// The local width follows the wall and the local depth points out of the arena.
// The west court exposes the foundation below grade.
const perimeterOffices = new Map([
  [758, { label: "West graphite ribbon office wall", side: "west", style: "metal", bearing: 90, front: 1, depth: 9.6, seed: 44 }],
  [760, { label: "East glass office wall", side: "east", style: "glass", bearing: 270, front: 0, depth: 10.8, seed: 42 }],
]);

function perimeterOffice(index, brush, rect, { label, side, style, bearing, front, depth, seed }) {
  const id = `perimeter-${side}`;
  const [west, south, east, north] = rect;
  const facingWest = side === "east";
  const [x, y] = facingWest ? [west, north] : [east, south];
  box(`brush-${index}`, rect, brush.minY, brush.maxY, brush.mat, { visible: false });
  box(`${id}-foundation`, rect, brush.minY, 0, "white", { collidable: false });
  const support = facingWest ? [east, south, x + depth, north] : [x - depth, south, west, north];
  const deck = brushes[facingWest ? 797 : 796];
  box(`${id}-plinth`, support, deck.maxY, 0, "white", { collidable: false });
  lines.push(
    `  <building id="${id}" label="${label}" subtheme="office-${style}" front-edge="${front}" floors="2" seed="${seed}" collidable="false" entrance="false"`,
    `            position="${v(x, y, 0)}" rotation="0 0 ${bearing}" width="${n(north - south)}" depth="${depth}" height="${brush.maxY}"/>`,
  );
}

// Match the cover and back-wall datums at both ends. The team color is a
// painted head trim on the ItemSpec. Main cover runs can grow their own pipes.
const spawnYards = [
  { side: "north", first: 415, last: 428, back: 759, cap: 440, trimTint: "#b8794c", pipeSeeds: { 415: 0, 417: 1, 419: 5 } },
  { side: "south", first: 716, last: 729, back: 775, cap: 741, trimTint: "#4d6680", pipeSeeds: { 716: 1, 718: 4, 720: 2 } },
];
const spawnCappings = new Set(spawnYards.flatMap(({ cap }) => Array.from({ length: 5 }, (_, i) => cap + i)));

function factoryWall(id, [west, south, east, north], base, top, facing, options) {
  const across = facing === "north" || facing === "south";
  const [x, y, rotation] = {
    north: [west, south, 0], south: [east, north, 180],
    west: [east, south, 90], east: [west, north, 270],
  }[facing];
  const parameters = {
    length: n(across ? east - west : north - south),
    depth: n(across ? north - south : east - west),
    height: n(top - base),
    ...options,
  };
  lines.push(`  <visual-item id="${id}" src="@standard/industrial/factory-wall-run.item.json" position="${v(x, y, base)}" rotation="0 0 ${rotation}" parameters='${JSON.stringify(parameters)}'/>`);
}

function dressSpawnWall(index, brush, rect, { side, first, back, trimTint, pipeSeeds }) {
  const id = `brush-${index}`;
  box(id, rect, brush.minY, brush.maxY, brush.mat, { visible: false });
  if (index === back) {
    const facing = side === "north" ? "south" : "north";
    const datum = brushes[first].maxY;
    box(`${id}-wall-foundation`, rect, brush.minY, 0, "white", { collidable: false });
    factoryWall(`${id}-lower-wall`, rect, 0, datum, facing, { trimTint, services: "none" });
    factoryWall(`${id}-upper-wall`, rect, datum, brush.maxY, facing, { finish: "charcoal-painterly", services: "none" });
    return;
  }
  const across = index < first + 5;
  const facing = across ? side : (rect[0] < 0 ? "east" : "west");
  // These seeds keep the pipe bays clear of the surveyed perpendicular tees.
  const seed = pipeSeeds[index];
  const services = seed === undefined ? { services: "none" } : { services: "auto", seed };
  factoryWall(`${id}-factory-wall`, rect, brush.minY, brush.maxY, facing, { trimTint, ...services });
}
// Remove obsolete applied window strips and full-height paint plates. Keep
// the corresponding team-colored pavement in the four recesses.
const replacedPlates = new Set([152, 153, 154, 155, 435, 436, 452, 453, 454, 455, 456,
  736, 737, 753, 754, 755, 756, 757]);
// Butt exposed caps and perpendicular runs against the adjoining face.
const buttJoints = new Map([
  [4, [brushes[1].maxX, brushes[4].maxX]],
  [381, [brushes[110].maxX, brushes[381].maxX]],
  [682, [brushes[113].maxX, brushes[682].maxX]],
  [150, [brushes[95].maxX, brushes[146].minX]],
  [151, [brushes[96].maxX, brushes[147].minX]],
]);

const bedsByHost = new Map();
const beds = new Set();
const soilCapHeight = 0.22;
const soilRecess = 0.06;
for (const [index, soil] of brushes.entries()) {
  if (!soil.deco || soil.mat !== "green" || n(soil.maxY - soil.minY) !== soilCapHeight) continue;
  const host = brushes.findIndex(brush => !brush.deco && !brush.clip && !brush.backdrop &&
    brush.maxY === soil.minY && n(soil.minX - brush.minX) === 0.15 && n(brush.maxX - soil.maxX) === 0.15 &&
    n(soil.minZ - brush.minZ) === 0.15 && n(brush.maxZ - soil.maxZ) === 0.15);
  if (host < 0 || bedsByHost.has(host)) throw new Error(`Expected one planter host for brush ${index}.`);
  beds.add(index);
  bedsByHost.set(host, soil);
}

// Original visual placeholders use three contiguous, centered boxes for each tree.
const trees = new Map([[128, "mature"], [131, "young"], [449, "young"], [750, "young"]]);
const treeCrowns = new Set([...trees.keys()].flatMap(index => [index + 1, index + 2]));

for (const [index, brush] of brushes.entries()) {
  const id = `brush-${index}`;
  if (beds.has(index) || treeCrowns.has(index) || replacedPlates.has(index) || spawnCappings.has(index)) continue;
  const rect = plan(brush);
  if (brush.backdrop) {
    // The outer decks provide grade behind the boundary buildings.
    if (brush.maxY < 0) box(id, rect, brush.minY, brush.maxY, "backdrop", { collidable: false });
    continue;
  }
  if (perimeterOffices.has(index)) {
    perimeterOffice(index, brush, rect, perimeterOffices.get(index));
    continue;
  }
  if (hallBrushIds.has(index)) {
    if (!brush.deco) box(id, rect, brush.minY, brush.maxY, brush.mat, { visible: false });
    continue;
  }
  const spawnYard = spawnYards.find(({ first, last, back }) => index === back || (index >= first && index <= last));
  if (spawnYard) {
    dressSpawnWall(index, brush, rect, spawnYard);
    continue;
  }
  if (index >= 139 && index <= 144) {
    // Replace the two three-box seat placeholders on the raised arcade.
    if (index === 139 || index === 142) {
      const center = v((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2, brushes[index + 1].minY);
      lines.push(`  <visual-item id="bench-${index}" src="@standard/wood/bench.item.json" position="${center}" rotation="0 0 90" parameters='{"length":2.4,"finish":"Painterly"}'/>`);
    }
    continue;
  }
  if (floorBrushes.has(id)) {
    box(id, rect, brush.minY, brush.maxY, brush.mat, { visible: false });
    box(`${id}-support`, rect, brush.minY, brush.maxY - floorThickness, brush.mat, { collidable: false });
    continue;
  }
  if (trees.has(index)) {
    const role = trees.get(index);
    const [x, y, maxX, maxY] = rect;
    const z = brush.minY - soilCapHeight - soilRecess;
    const heading = index === 128 ? -170 : -34;
    const scale = index > 131 ? ' scale="0.72 0.72 0.72"' : "";
    lines.push(`  <foliage id="tree-${index}" role="courtyard-${role}-tree" position="${v((x + maxX) / 2, (y + maxY) / 2, z)}" rotation="0 0 ${heading}"${scale}/>`);
    continue;
  }
  if (index >= 761 && index <= 774) {
    box(id, rect, brush.minY, brush.maxY, "white", { visible: false });
    continue;
  }
  if (buttJoints.has(index)) {
    const [left, right] = buttJoints.get(index);
    if (!brush.deco) box(id, rect, brush.minY, brush.maxY, brush.mat, { visible: false });
    box(brush.deco ? id : `${id}-finish`, [left, rect[1], right, rect[3]], brush.minY, brush.maxY, brush.mat, { collidable: false });
    continue;
  }
  if (bedsByHost.has(index)) {
    const [x, y, maxX, maxY] = rect;
    const [innerX, innerY, innerMaxX, innerMaxY] = plan(bedsByHost.get(index));
    const soilTop = brush.maxY - soilRecess;
    const visual = { collidable: false };
    box(id, rect, brush.minY, brush.maxY, "white", { visible: false });
    box(`${id}-body`, rect, brush.minY, soilTop, "white", visual);
    for (const [side, wall] of [
      ["south", [x, y, maxX, innerY]], ["north", [x, innerMaxY, maxX, maxY]],
      ["west", [x, innerY, innerX, innerMaxY]], ["east", [innerMaxX, innerY, maxX, innerMaxY]],
    ]) {
      box(`${id}-kerb-${side}`, wall, soilTop, brush.maxY, "white", visual);
    }
    box(`${id}-soil`, [innerX, innerY, innerMaxX, innerMaxY], soilTop, soilTop + 0.001, "soil", visual);
    const grassPosition = v((x + maxX) / 2, (y + maxY) / 2, soilTop + 0.002);
    lines.push(`  <foliage id="grass-${index}" role="courtyard-grass" position="${grassPosition}" width="${n(innerMaxX - innerX)}" depth="${n(innerMaxY - innerY)}"/>`);
    if (soilTop < 2) {
      // Ground-level beds keep their surveyed cover height and tree clearance.
      const wide = innerMaxX - innerX > innerMaxY - innerY;
      const long = wide ? innerMaxX - innerX : innerMaxY - innerY;
      for (const [i, t] of [-0.32, 0.32].entries()) {
        const px = (innerX + innerMaxX) / 2 + (wide ? t * long : 0);
        const py = (innerY + innerMaxY) / 2 + (wide ? 0 : t * long);
        lines.push(`  <foliage id="tree-shrub-${index}-${i}" src="@standard/trees/painterly/boxwood-mound.tree.json" position="${v(px, py, soilTop)}" rotation="0 0 ${i * 180 + (wide ? 0 : 90)}" scale="0.68 0.5 0.4"/>`);
      }
    }
    continue;
  }
  box(id, rect, brush.minY, brush.maxY, brush.mat, {
    visible: !brush.clip,
    collidable: !brush.deco,
  });
  if (brush.top) {
    lines.push(`  <face-material id="top-${index}" host="${id}" face="top" material="m-${brush.top}"/>`);
  }
}

lines.push("  <!-- Plaza finishes above the surveyed foundations. -->", ...plazaFloors());
lines.push(...industrialHall(brushes));
lines.push("  <!-- Pedestrian frontages at street level. Leave the stair flights and side recesses clear. -->");
for (const { name, sx, sy } of quarters) {
  const x = sx * 8.5;
  lines.push(`  <path id="${name.toLowerCase()}-court-walk" points="${v(x, sy * 9, 0)}; ${v(x, sy * 20, 0)}"/>`);
}
for (const [name, sx] of [["west", -1], ["east", 1]]) {
  lines.push(`  <path id="${name}-cross-walk" points="${v(sx * 7, 0, 0)}; ${v(sx * 19, 0, 0)}"/>`);
}
for (const block of quarters) quarter(block);

for (const [side, points] of [["attacker", tSpawns], ["defender", ctSpawns]]) {
  const team = side === "attacker" ? "attack" : "defend";
  for (const [index, { x, y, z }] of points.entries()) {
    const support = brushes.findIndex(brush => !brush.deco && !brush.backdrop &&
      x >= brush.minX && x <= brush.maxX && z >= brush.minZ && z <= brush.maxZ && y === brush.maxY);
    if (support < 0) throw new Error(`Missing support for ${side} ${index}.`);
    lines.push(`  <marker id="${side}-${index}" kind="${side}_spawn" team="${team}" element="brush-${support}" position="${v(x, -z, y)}"/>`);
  }
}

const aml = [...lines, "</architecture>", ""].join("\n");
if (process.argv.includes("--check")) {
  if (readFileSync(scene, "utf8").replaceAll("\r\n", "\n") !== aml) {
    throw new Error("Stoa AML differs from the brush port. Run port.mjs to regenerate it.");
  }
} else {
  writeFileSync(scene, aml);
}
