import { officeSource, stairOffice } from "./offices.ts";
import { courtOffice, courtOfficeReplacedBrushes, courtOfficeStairs, courtOfficeWallBreak } from "./court-office.ts";
import { floorBrushes, floorThickness, plazaFloors } from "./floor-aml.ts";
import { readFloorSurvey } from "./floor-survey.ts";
import { hallBrushIds, industrialHall } from "./hall-industrial.ts";

import layout from "./layout.json" with { type: "json" };
import props from "./studio-props.json" with { type: "json" };

/** Rebuild the authored Stoa site in memory from its frozen brush survey and placements. */
export function generateStoaAml() {
  const { brushes, tSpawns, ctSpawns } = layout;
  const stairTints: Record<string, string> = { orange: "#b8794c", blue: "#4d6680", teal: "#5c8380", yellow: "#be9a55" };
  const stairBodyTint = "#bbbdbf";

  const lines = [
    '<architecture version="1" id="klali-stoa-modern-industrial" name="Stoa · Modern Industrial"',
    '              units="meters" validation="premap" theme="modern-industrial"',
    '              lighting-profile="stoa-painterly.lighting.ts">',
    '  <!-- Klali Stoa brush survey. The original index is retained in each brush ID. -->',
    `  <material id="m-white" role="wall-concrete" color="${stairBodyTint}" roughness="0.81" recipe-mapping="metric"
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
    ...Object.entries(stairTints).map(([id, color]) => `  <material id="m-${id}" color="${color}" roughness="0.71"/>`),
    '  <material id="m-soil" color="#51503c" roughness="0.98"/>',
    '  <material id="m-backdrop" color="#a5a7a5" roughness="0.90"/>',
  ];

  const n = (value: number) => Number(value.toFixed(4));
  const v = (...coords: number[]) => coords.map(n).join(" ");
  // The game uses Y-up. Reflect its horizontal Z into AML Y to retain handedness.
  type Brush = typeof brushes[number];
  const plan = ({ minX, minZ, maxX, maxZ }: Brush) => [minX, -maxZ, maxX, -minZ];

  /** Writes the corner and extent attributes shared by boxes and massing placements. */
  function dimensions([x, y, maxX, maxY]: readonly number[], base: number, top: number) {
    return `position="${v(x, y, base)}" width="${n(maxX - x)}" depth="${n(maxY - y)}" height="${n(top - base)}"`;
  }

  /** Preserves the independence of the source brush's drawing and collision flags. */
  function box(id: string, rect: readonly number[], base: number, top: number, material: string, { visible = true, collidable = true } = {}) {
    const fixture = material === "lamp" ? ` lighting-fixture="${liveHallLights.has(id) ? "runtime" : "baked"}"` : "";
    lines.push(`  <box id="${id}" ${dimensions(rect, base, top)} material="m-${material}"${visible ? "" : ' visible="false"'}${collidable ? "" : ' collidable="false"'}${fixture}/>`);
  }

  // The surveyed clips and visible treads share their levels. Trim both layers
  // to the entrances and bring the rest of each old flight up to yard grade.
  function narrowBasementStair(brush: Brush, rect: number[]) {
    const [west, south, east, north] = rect;
    if (west !== -31 || east !== -19 || brush.minY !== -4 || brush.maxY <= -2 || brush.maxY > 0) return undefined;
    if (!brush.clip && !brush.deco) return undefined;
    return courtOfficeStairs.find(stair => stair.minY <= south && north <= stair.maxY);
  }

  const stairs = readFloorSurvey().stairs;
  const replacedStairTreads = new Set(stairs.flatMap(({ treads }) => treads.map(({ index }) => index)));

  function visualStair(flight: typeof stairs[number]) {
    const [first, second] = flight.treads;
    const last = flight.treads.at(-1)!;
    const risingX = flight.high[0] - flight.low[0];
    const risingY = flight.high[1] - flight.low[1];
    const run = n(Math.hypot(risingX, risingY));
    const yaw = (360 + Math.round(Math.atan2(-risingX, risingY) * 180 / Math.PI)) % 360;
    const court = narrowBasementStair(brushes[first.index], plan(brushes[first.index]));
    const x = court ? (court.minX + court.maxX) / 2 : flight.low[0];
    const width = n(court ? court.maxX - court.minX : risingX ? flight.h : flight.w);
    // The decorative treads sit halfway between the paired movement slices.
    const start = n(first.z - (second.z - first.z));
    const parameters = {
      width, run, rise: n(last.z - start), steps: flight.treads.length,
      thickness: n(start - first.base), underside: "filled", treadFinish: "cast",
      bodyTint: stairBodyTint, endAccent: true, endTint: stairTints[first.material],
    };
    if (!parameters.endTint) throw new Error(`Missing stair end tint for ${flight.id}.`);
    return `  <visual-item id="stair-${flight.id}" src="@standard/tokyo-office/stair.geometry.json" position="${v(x, flight.low[1], start)}" rotation="0 0 ${yaw}" parameters='${JSON.stringify(parameters)}'/>`;
  }

  // The two fixtures over the central hall give Studio live spotlights to inspect.
  const liveHallLights = new Set(["brush-88", "brush-89"]);

  // The survey's fill order sliced matching blocks differently on each side.
  // Retain the short cross-lane blocks and the original western courtyards.
  const quarters = [
    { name: "Northwest", sx: -1, sy: 1, court: 763, lane: 765, courtStyle: "glass", laneStyle: "glass" },
    { name: "Northeast", sx: 1, sy: 1, court: 764, lane: 767, laneStyle: "glass" },
    { name: "Southwest", sx: -1, sy: -1, court: 768, lane: 771, courtStyle: "ribbon", laneStyle: "glass" },
    { name: "Southeast", sx: 1, sy: -1, court: 769, lane: 772, laneStyle: "glass" },
  ];

  // The survey volumes along the east frontage supply the grade of the old lots.
  const eastCourtGround = new Set([762, 764, 766, 769, 770, 772, 774]);
  const eastCourtBoundary = 9;

  function eastCourtFoundation(id: string, rect: number[], base: number, roof: number, index: number) {
    const [west, south, east, north] = rect;
    if (index === 766) {
      box(id, [west, south, east, eastCourtBoundary], base, roof, "white", { visible: false });
      rect = [west, eastCourtBoundary, east, north];
    } else if (index === 769) {
      box(id, [west, -eastCourtBoundary, east, north], base, roof, "white", { visible: false });
      rect = [west, south, east, -eastCourtBoundary];
    }
    const grade = index === 766 || index === 769 ? `${id}-court-grade` : id;
    box(grade, rect, base, 0, "floor");
  }

  function eastStairOffice(index: number, side: number) {
    const id = `brush-${index}`;
    const name = `East Service Works ${side > 0 ? "North" : "South"}`;
    // Local negative Y is the stair facade. This placement puts the two north
    // ground treads beside the recess and between its two surveyed spawn points.
    lines.push(
      `  <group id="${id}-office-placement" position="${v(12.05, 14.24 * side, 0)}" rotation="0 0 90" scale="0.6 0.6 0.6">`,
      `    <object id="${id}-office" label="${name}" ${officeSource(stairOffice)} position="0 0 0"/>`,
      "  </group>",
    );
  }

  function quarter({ name, sx, sy, court, lane, courtStyle, laneStyle }: typeof quarters[number]) {
    const rect = (x: number, y: number, right: number, end: number) => [
      sx > 0 ? x : -right, sy > 0 ? y : -end,
      sx > 0 ? right : -x, sy > 0 ? end : -y,
    ];
    const { minY: base, maxY: roof } = brushes[court];
    const visual = { collidable: false };
    lines.push(`  <!-- ${name} court, cross lane and recessed side passage. -->`);
    function office(index: number, bounds: number[], style: string, label: string, front: number) {
      const id = `brush-${index}`;
      box(`${id}-foundation`, bounds, base, 0, "white", visual);
      lines.push(`  <building id="${id}-office" label="${name} ${label}" subtheme="office-${style}" front-edge="${front}" floors="2" seed="${index}" collidable="false" ${dimensions(bounds, 0, roof)}/>`);
    }
    if (courtStyle) {
      office(court, rect(10, 9, 16, 20), courtStyle, "court offices", 1);
      box(`brush-${court}-return-inner`, rect(16, 9, 19, 14), base, roof, "white", visual);
      box(`brush-${court}-return-outer`, rect(16, 18, 19, 20), base, roof, "white", visual);
    } else eastStairOffice(court, sy);
    office(lane, rect(sx > 0 ? 11 : 10, 2, 19, 9), laneStyle, "cross lane offices", sy > 0 ? 0 : 2);
  }

  // The local width follows the wall and the local depth points out of the arena.
  // The west court exposes the foundation below grade.
  const perimeterOffices = new Map([
    [758, { label: "West graphite ribbon office wall", side: "west", style: "metal", bearing: 90, front: 1, depth: 9.6, seed: 44 }],
    [760, { label: "East glass office wall", side: "east", style: "glass", bearing: 270, front: 0, depth: 10.8, seed: 42 }],
  ]);

  type Perimeter = NonNullable<ReturnType<typeof perimeterOffices.get>>;
  function perimeterOffice(index: number, brush: Brush, rect: number[], { label, side, style, bearing, front, depth, seed }: Perimeter, wing = "") {
    const suffix = wing ? `-${wing}` : "";
    const id = `perimeter-${side}${suffix}`;
    const [west, south, east, north] = rect;
    const facingWest = side === "east";
    const [x, y] = facingWest ? [west, north] : [east, south];
    box(`brush-${index}${suffix}`, rect, brush.minY, brush.maxY, brush.mat, { visible: false });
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
  type SpawnYard = {side: "north" | "south"; first: number; last: number; back: number; cap: number; trimTint: string; pipeSeeds: Record<number, number>};
  const spawnYards: SpawnYard[] = [
    { side: "north", first: 415, last: 428, back: 759, cap: 440, trimTint: "#b8794c", pipeSeeds: { 415: 0, 417: 1, 419: 5 } },
    { side: "south", first: 716, last: 729, back: 775, cap: 741, trimTint: "#4d6680", pipeSeeds: { 716: 1, 718: 4, 720: 2 } },
  ];
  const spawnCappings = new Set(spawnYards.flatMap(({ cap }) => Array.from({ length: 5 }, (_, i) => cap + i)));

  function factoryWall(id: string, [west, south, east, north]: number[], base: number, top: number, facing: "north" | "south" | "east" | "west", options: Record<string, unknown>) {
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
    lines.push(`  <visual-item id="${id}" src="@standard/industrial/factory-wall-run.geometry.json" position="${v(x, y, base)}" rotation="0 0 ${rotation}" parameters='${JSON.stringify(parameters)}'/>`);
  }

  function eastSpawnScreens() {
    for (const [side, sign, outer, trimTint] of [
      ["north", 1, 18, "#b8794c"], ["south", -1, 19, "#4d6680"],
    ] as const) {
      for (const [end, station] of [["inner", 14], ["outer", outer]] as const) {
        const id = `east-service-${side}-${end}-screen`;
        const y = station * sign;
        const rect = [17.48, y - 0.12, 18.99, y + 0.12];
        const facing = (end === "inner" ? sign : -sign) > 0 ? "north" : "south";
        box(id, rect, 0, 1.82, "white", { visible: false });
        factoryWall(`${id}-finish`, rect, 0, 1.82, facing, { trimTint, services: "none" });
      }
    }
  }

  function dressSpawnWall(index: number, brush: Brush, rect: number[], { side, first, back, trimTint, pipeSeeds }: SpawnYard) {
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
  ]);

  const bedsByHost = new Map<number, Brush>();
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
    if (replacedStairTreads.has(index)) continue;
    if (beds.has(index) || treeCrowns.has(index) || replacedPlates.has(index) || spawnCappings.has(index) || courtOfficeReplacedBrushes.has(index)) continue;
    const rect = plan(brush);
    const basementStair = narrowBasementStair(brush, rect);
    if (basementStair) {
      box(id, [basementStair.minX, rect[1], basementStair.maxX, rect[3]], brush.minY, brush.maxY, brush.mat,
        { visible: !brush.clip, collidable: !brush.deco });
      continue;
    }
    if (brush.backdrop) {
      // The outer decks provide grade behind the boundary buildings.
      if (brush.maxY < 0) box(id, rect, brush.minY, brush.maxY, "backdrop", { collidable: false });
      continue;
    }
    if (perimeterOffices.has(index)) {
      const style = perimeterOffices.get(index)!;
      if (style.side === "west") {
        const [west, south, east, north] = rect;
        const [openingSouth, openingNorth] = courtOfficeWallBreak;
        perimeterOffice(index, brush, [west, south, east, openingSouth], style, "south");
        perimeterOffice(index, brush, [west, openingNorth, east, north], style, "north");
      } else {
        perimeterOffice(index, brush, rect, style);
      }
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
        lines.push(`  <visual-item id="bench-${index}" src="@standard/wood/bench.geometry.json" position="${center}" rotation="0 0 90" parameters='{"length":2.4,"finish":"Painterly"}'/>`);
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
      if (eastCourtGround.has(index)) eastCourtFoundation(id, rect, brush.minY, brush.maxY, index);
      else box(id, rect, brush.minY, brush.maxY, "white", { visible: false });
      continue;
    }
    if (buttJoints.has(index)) {
      const [left, right] = buttJoints.get(index)!;
      if (!brush.deco) box(id, rect, brush.minY, brush.maxY, brush.mat, { visible: false });
      box(brush.deco ? id : `${id}-finish`, [left, rect[1], right, rect[3]], brush.minY, brush.maxY, brush.mat, { collidable: false });
      continue;
    }
    if (bedsByHost.has(index)) {
      const [x, y, maxX, maxY] = rect;
      const [innerX, innerY, innerMaxX, innerMaxY] = plan(bedsByHost.get(index)!);
      const soilTop = brush.maxY - soilRecess;
      const visual = { collidable: false };
      box(id, rect, brush.minY, brush.maxY, "white", { visible: false });
      box(`${id}-body`, rect, brush.minY, soilTop, "white", visual);
      for (const [side, wall] of [
        ["south", [x, y, maxX, innerY]], ["north", [x, innerMaxY, maxX, maxY]],
        ["west", [x, innerY, innerX, innerMaxY]], ["east", [innerMaxX, innerY, maxX, innerMaxY]],
      ] as const) {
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

  lines.push("  <!-- Visible flights use the catalog stair. Original finer movement slices remain below. -->",
    ...stairs.map(visualStair));
  lines.push("  <!-- Plaza finishes above the surveyed foundations. -->", ...plazaFloors());
  for (const { side, minX, minY, maxX, maxY } of courtOfficeStairs) {
    box(`court-office-${side}-west-grade`, [-31, minY, minX, maxY], -4, 0, "floor");
    box(`court-office-${side}-east-grade`, [maxX, minY, -19, maxY], -4, 0, "floor");
  }
  lines.push(...courtOffice());
  lines.push(...industrialHall(brushes));
  lines.push("  <!-- Pedestrian frontages at street level. Leave the stair flights and side recesses clear. -->");
  for (const { name, sx, sy } of quarters) {
    const points = sx < 0 ? [[-8.5, 9], [-8.5, 20]] : [[7.55, 9], [7.55, 9.45], [7.05, 10.25], [7.05, 20]];
    const path = points.map(([x, y]) => v(x, sy * y, 0)).join("; ");
    lines.push(`  <path id="${name.toLowerCase()}-court-walk" points="${path}"/>`);
  }
  for (const [name, sx] of [["west", -1], ["east", 1]] as const) {
    lines.push(`  <path id="${name}-cross-walk" points="${v(sx * 7, 0, 0)}; ${v(sx * 19, 0, 0)}"/>`);
  }
  for (const block of quarters) quarter(block);
  eastSpawnScreens();

  for (const [side, points] of [["attacker", tSpawns], ["defender", ctSpawns]] as const) {
    const team = side === "attacker" ? "attack" : "defend";
    for (const [index, { x, y, z }] of points.entries()) {
      const support = brushes.findIndex(brush => !brush.deco && !brush.backdrop &&
        x >= brush.minX && x <= brush.maxX && z >= brush.minZ && z <= brush.maxZ && y === brush.maxY);
      if (support < 0) throw new Error(`Missing support for ${side} ${index}.`);
      lines.push(`  <marker id="${side}-${index}" kind="${side}_spawn" team="${team}" element="brush-${support}" position="${v(x, -z, y)}"/>`);
    }
  }

  for (const {id, prefab, transform, overrides} of props) {
    const attrs = Object.entries(transform).map(([key, value]) => key + '="' + value.join(" ") + '"').join(" ");
    lines.push('  <object id="' + id + '" src="' + prefab + '" ' + attrs + " overrides='" + JSON.stringify(overrides) + "'/>");
  }

  return [...lines, "</architecture>", ""].join("\n");
}
