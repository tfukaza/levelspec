import { officeSource, upperOffice } from "./offices.ts";
import { meetingDisplayMount, meetingDownlight, meetingLook, meetingMaterials, meetingOuterWallFinish, meetingRooms } from "./court-office-meeting-look.ts";

// The west office occupies the surveyed court. Two enclosed grade lobbies
// connect to its basement stairs. The east flight stays inside.
export const courtOfficeWallBreak = [-9, 9];
export const courtOfficeReplacedBrushes = new Set([55, 56, 57, 58, 59, 60, 61, 62, 128, 129, 130, 131, 132, 133, 134]);
export const courtOfficeStairs = [
  { side: "north", minX: -25.25, maxX: -22.95, minY: 9, maxY: 13 },
  { side: "south", minX: -27.70, maxX: -25.40, minY: -13, maxY: -9 },
] as const;

const prefix = (name: string) => `court-office-${name}`;
const ground = -2;
const furniture = "@standard/tokyo-y2k/furniture/";

function item(name: string, asset: string, x: number, y: number, angle: number, parameters = {}, elevation = ground) {
  return `    <visual-item id="${prefix(name)}" src="${asset}" position="${x} ${y} ${elevation}" rotation="0 0 ${angle}" parameters='${JSON.stringify(parameters)}'/>`;
}

function blocker(name: string, [x, y]: (number | string)[], [width, depth, height]: number[], elevation = ground) {
  return `    <box id="${prefix(name)}" position="${x} ${y} ${elevation}" width="${width}" depth="${depth}" height="${height}" material="court-office-steel" visible="false"/>`;
}

function glazedOpening(name: string, host: string, center: number[], width: number, height: number) {
  const id = prefix(name);
  return [
    `    <opening id="${id}" host="${prefix(host)}" center="${center.join(" ")}" width="${width}" height="${height}"/>`,
    `    <frame id="${id}-frame" opening="${id}" depth="0.08" border="0.045" material="court-office-steel"/>`,
    `    <glazing id="${id}-glass" opening="${id}" offset="0.035" depth="0.019" material="court-office-glass"/>`,
  ];
}

function doorway(name: string, host: string, along: number, width: number, height: number, sill = 0) {
  return `    <opening id="${prefix(name)}" host="${prefix(host)}" center="${along} ${sill + height / 2}" width="${width}" height="${height}" mode="notch"/>`;
}

function partition(name: string, low: number, high: number, y: number, doorAt: number, windowAt: number) {
  const id = prefix(name);
  const inward = Math.sign(y);
  const jambX = mm(low + doorAt - 0.71);
  return [
    `    <path id="${id}-axis" points="${low} ${y} ${ground}; ${high} ${y} ${ground}"/>`,
    `    <wall id="${id}-partition" path="${id}-axis" thickness="0.16" height="4.72" material="court-office-plaster"/>`,
    doorway(`${name}-door`, `${name}-partition`, doorAt, 1.42, 2.30),
    ...glazedOpening(`${name}-light`, `${name}-partition`, [windowAt, 1.52], 1.52, 1.22),
    item(`${name}-door-frame`, "@standard/tokyo-y2k/blue-glass/door.geometry.json", jambX, mm(y - 0.08), 0,
      {width: 1.42, height: 2.30, depth: 0.16, openAngle: inward * 90}),
    blocker(`${name}-door-leaf-collision`, [mm(jambX + 0.035), inward > 0 ? y : mm(y - 1.23)], [0.065, 1.23, 2.23]),
  ];
}

function lamp(name: string, x: number, y: number, elevation: number) {
  return `    <box id="${prefix(name)}" position="${x} ${y} ${elevation}" width="0.62" depth="1.18" height="0.035" material="court-office-opal" collidable="false" lighting-fixture="baked"/>`;
}

const chairLook = {shellTint: "#8291a4", linerTint: "#3a4d74", armrests: true};
function chair(name: string, x: number, y: number, angle: number, elevation = ground) {
  return [
    item(name, `${furniture}opal-swivel-chair.geometry.json`, x, y, angle, chairLook, elevation),
    blocker(`${name}-collision`, [(x - 0.31).toFixed(2), (y - 0.31).toFixed(2)], [0.62, 0.62, 0.92], elevation),
  ];
}

const gradeWings = {
  north: { entranceX: -21.35, westOfficeX: -28.55, eastOfficeX: -21.05 },
  south: { entranceX: -29.00, westOfficeX: -29.34, eastOfficeX: -22.25 },
};
const gradeFront = 14.42;
const gradeWall = 0.20;
const gradeInner = 14.22;
const gradeSoffit = 3.24;
const gradeRoof = 3.52;
const gradeFloor = 0;
const mm = (value: number) => Number(value.toFixed(3));

function gradeBox(name: string, x: number, y: number, z: number, width: number, depth: number, height: number, material: string) {
  return `    <box id="${prefix(name)}" position="${mm(x)} ${mm(y)} ${z}" width="${mm(width)}" depth="${mm(depth)}" height="${height}" material="court-office-${material}"/>`;
}

function openGradeLeaf(name: string, x: number, faceY: number, sign: number) {
  const id = prefix(name);
  return [
    `    <path id="${id}-axis" points="${x} ${faceY} 0; ${x} ${mm(faceY + sign * 1.075)} 0"/>`,
    `    <wall id="${id}" path="${id}-axis" thickness="0.044" height="3.16" material="court-office-steel"/>`,
    `    <opening id="${id}-pane" host="${id}" center="0.5375 1.58" width="0.983" height="2.99"/>`,
    `    <glazing id="${id}-glass" opening="${id}-pane" offset="0.013" depth="0.012" material="court-office-glass"/>`,
  ];
}

function gradeStorefront(side: string, sign: number, doorX: number) {
  const name = `${side}-grade-frontage`;
  const id = prefix(name);
  const y = sign * gradeFront;
  const [start, end] = sign > 0 ? [-19, -31] : [-31, -19];
  const station = (x: number) => mm((x - start) * (sign > 0 ? -1 : 1));
  const windows = [[-30.56, doorX - 1.36], [doorX + 1.36, -19.44]];
  return [
    `    <path id="${id}-axis" points="${start} ${y} 0; ${end} ${y} 0"/>`,
    `    <wall id="${id}" path="${id}-axis" thickness="${gradeWall}" height="${gradeRoof}" alignment="left" material="court-office-stone"/>`,
    doorway(`${side}-grade-entry`, name, station(doorX), 2.34, gradeSoffit),
    `    <face-material id="${id}-inward" host="${id}" face="back" material="court-office-plaster"/>`,
    `    <face-material id="${id}-reveals" host="${id}" face="reveal" material="court-office-steel"/>`,
    // The fixed-open leaves swing toward the apron to keep the cross-lobby clear.
    ...openGradeLeaf(`${side}-grade-west-open-leaf`, mm(doorX - 1.138), y, sign),
    ...openGradeLeaf(`${side}-grade-east-open-leaf`, mm(doorX + 1.138), y, sign),
    ...windows.flatMap(([low, high], edge) => {
      if (high - low < 0.58) return [];
      const divisions = Math.ceil((high - low) / 2.58);
      const pitch = (high - low) / divisions;
      return Array.from({ length: divisions }, (_, index) => glazedOpening(
        `${side}-grade-storefront-${edge + 1}-${index + 1}`, name,
        [station(low + (index + 0.5) * pitch), 1.86], mm(pitch - 0.075), 2.64,
      )).flat();
    }),
  ];
}

function gradeOffice(side: string, direction: string, sign: number, low: number, high: number, deskX: number) {
  const room = `${side}-grade-${direction}-office`;
  const id = prefix(room);
  const wallY = sign * 12.92;
  const deskY = sign * 10.65;
  const chairY = sign * 11.45;
  const vestibuleDoor = mm(deskX - low);
  return [
    `    <group id="${id}-fitout">`,
    `    <path id="${id}-axis" points="${mm(low)} ${wallY} 0; ${mm(high)} ${wallY} 0"/>`,
    `    <wall id="${id}-partition" path="${id}-axis" thickness="0.16" height="${gradeSoffit}" material="court-office-plaster"/>`,
    doorway(`${room}-portal`, `${room}-partition`, vestibuleDoor, 1.34, 2.50),
    `    <face-material id="${id}-floor-finish" host="${prefix(`${side}-${direction}-grade`)}" face="top" material="court-office-resin"/>`,
    item(`${room}-desk`, `${furniture}arc-desk.geometry.json`, deskX, deskY, sign > 0 ? 180 : 0, {detail: 1, pedestal: "Left"}, gradeFloor),
    blocker(`${room}-desk-collision`, [mm(deskX - 0.83), mm(deskY - 0.38)], [1.66, 0.76, 0.74], gradeFloor),
    ...chair(`${room}-chair`, deskX, chairY, sign > 0 ? 0 : 180, gradeFloor),
    lamp(`${room}-luminaire`, mm(deskX - 0.31), mm(deskY - 0.59), 3.205),
    '    </group>',
  ];
}

function gradeWing({ side, minX, maxX, minY }: typeof courtOfficeStairs[number]) {
  const sign = side === "north" ? 1 : -1;
  const outer = gradeWings[side];
  const westCheek = mm(minX - 0.26);
  const eastCheek = mm(maxX + 0.26);
  const roofY = sign > 0 ? 9 : -gradeInner;
  const sectionId = prefix(`${side}-grade-roof-plan`);
  const lampX = mm((minX + maxX - 0.62) / 2);
  return [
    `    <group id="${prefix(`${side}-grade`)}">`,
    `    <profile id="${sectionId}" points="-30.76 ${roofY}; -19.24 ${roofY}; -19.24 ${mm(roofY + 5.22)}; -30.76 ${mm(roofY + 5.22)}"/>`,
    `    <slab id="${prefix(`${side}-grade-roof`)}" profile="${sectionId}" elevation="${gradeRoof}" thickness="0.28" material="court-office-stone" playable="false"/>`,
    gradeBox(`${side}-grade-west-return`, -31, roofY, 0, 0.24, 5.22, gradeRoof, "stone"),
    gradeBox(`${side}-grade-east-return`, -19.24, roofY, 0, 0.24, 5.22, gradeRoof, "stone"),
    gradeBox(`${side}-grade-east-fascia-return`, -19.24, sign > 0 ? 8.7 : -11.37, gradeRoof, 0.24, 2.67, 0.95, "stone"),
    ...gradeStorefront(side, sign, outer.entranceX),
    gradeBox(`${side}-stair-west-cheek`, westCheek, minY, 0, 0.26, 4, gradeSoffit, "cobalt"),
    gradeBox(`${side}-stair-east-cheek`, maxX, minY, 0, 0.26, 4, gradeSoffit, "cobalt"),
    ...gradeOffice(side, "west", sign, -30.76, westCheek, outer.westOfficeX),
    ...gradeOffice(side, "east", sign, eastCheek, -19.24, outer.eastOfficeX),
    lamp(`${side}-stair-approach-luminaire`, lampX, mm(sign * 12.14 - 0.59), 3.205),
    lamp(`${side}-stair-landing-luminaire`, lampX, mm(sign * 9.85 - 0.59), 3.205),
    ...[-28.55, -24.80, -21.15].map((x, i) =>
      lamp(`${side}-grade-vestibule-luminaire-${i + 1}`, mm(x - 0.31), mm(sign * 13.61 - 0.59), 3.205)),
    '    </group>',
  ];
}

function meetingFurniture(room: typeof meetingRooms[number]) {
  const { side, table: [x, y] } = room;
  const { x: screenX, angle } = meetingDisplayMount(room);
  const name = `${side}-meeting`;
  const table = `${name}-table`;
  const seats = [-0.82, 0.82].flatMap((offset, i): [string, number, number, number][] => [
    [`${name}-chair-west-${i + 1}`, mm(x - 0.91), mm(y + offset), 90],
    [`${name}-chair-east-${i + 1}`, mm(x + 0.91), mm(y + offset), 270],
  ]);
  const covers = [table, ...seats.map(([id]) => id)].map(prefix).join(" ");
  const nodes = [
    item(table, `${furniture}conference-table.geometry.json`, x, y, 90,
      {width: 2.85, depth: 0.94, detail: 1, surfaceTint: "#b7d2dd", inlayTint: "#536f87"}),
    blocker(`${name}-table-collision`, [mm(x - 0.47), mm(y - 1.425)], [0.94, 2.85, 0.74]),
    ...seats.flatMap(([id, seatX, seatY, yaw]) => chair(id, seatX, seatY, yaw)),
    item(`${name}-display`, "@standard/tokyo-y2k/blue-glass/meeting-screen.geometry.json", screenX, y, angle, {width: 1.90}, -0.85),
  ];
  const lod = [
    `  <assembly-lod id="${prefix(name)}-set-lod" host="court-office-podium" covers="${covers}">`,
    '    <lod distance="18" member-level="1"/>',
    '  </assembly-lod>',
  ];
  return {nodes, lod};
}

const markers = {
  "north-approach": [gradeWings.north.entranceX, 16.15, 0],
  "south-approach": [gradeWings.south.entranceX, -16.15, 0],
  "east-approach": [-18.15, 0, 0],
  "central-hall": [-5, 0, 0],
  lobby: [-25.80, 1.75, ground],
  "north-meeting": [-24.10, 5.05, ground],
  "south-meeting": [-26.55, -5.25, ground],
  ...Object.fromEntries(courtOfficeStairs.flatMap(({side, minX, maxX}) => {
    const sign = side === "north" ? 1 : -1;
    const {westOfficeX, eastOfficeX} = gradeWings[side];
    return [
      [`${side}-grade-lobby`, [mm((minX + maxX) / 2), sign * 13.67, 0]],
      [`${side}-grade-west-office`, [westOfficeX, sign * 12.1, 0]],
      [`${side}-grade-east-office`, [eastOfficeX, sign * 12.1, 0]],
    ];
  })),
};

export function courtOffice() {
  const meetings = [
    ...meetingRooms.map(meetingFurniture),
  ];
  const lines = [
    '  <!-- Framed Window offices above the covered basement entrances. -->',
    '  <building-membership id="court-office" members="court-office-upper court-office-podium"/>',
    `  <object id="court-office-upper" label="Sunken Court Offices" ${officeSource(upperOffice)}`,
    '            position="-24.35 -4.17 -0.09" rotation="0 0 90"/>',
    '  <box id="court-office-west-backfill" position="-32 -9 -4.3" width="1" depth="18" height="4"',
    '       material="m-backdrop" collidable="false"/>',
    '  <material id="court-office-stone" role="wall-concrete" color="#a4a7a6" roughness="0.77" recipe-mapping="metric"',
    '            recipe-parameters=\'{"tint":[0.39,0.41,0.41],"baseContrastReduction":0.58}\'/>',
    '  <material id="court-office-resin" recipe="@standard/tokyo-y2k/polished-resin-floor.material.ts" recipe-mapping="metric"',
    '            color="#a1adb3" roughness="0.26" recipe-parameters=\'{"tint":[0.36,0.41,0.45],"roughness":0.26}\'/>',
    '  <material id="court-office-plaster" recipe="@standard/tokyo-y2k/sculpted-white/chalk-plaster.material.ts" recipe-mapping="metric"',
    '            color="#dadbd6" roughness="0.73" recipe-parameters=\'{"tint":[0.69,0.70,0.66]}\'/>',
    '  <material id="court-office-cobalt" recipe="@standard/tokyo-y2k/blue-glass/enamel.material.ts" recipe-mapping="metric"',
    '            color="#345077" roughness="0.42" recipe-parameters=\'{"tint":[0.045,0.105,0.23],"roughness":0.42}\'/>',
    '  <material id="court-office-glass" recipe="@standard/tokyo-y2k/blue-glass/vision-glass.material.ts" recipe-mapping="metric"',
    '            color="#929fa9" opacity="0.17" roughness="0.18"/>',
    '  <material id="court-office-steel" role="service-metal" color="#444b52" metalness="0.55" roughness="0.45"/>',
    '  <material id="court-office-opal" color="#e3ebee" roughness="0.46" emissive="#cfe1ee" emissive-strength="0.43"/>',
    ...meetingMaterials,
    ...meetingDownlight,
    '',
    '  <group id="court-office-podium">',
    ...courtOfficeStairs.flatMap(gradeWing),
    '    <profile id="court-office-plan" points="-31 -9; -19 -9; -19 9; -31 9"/>',
    '    <profile id="court-office-ceiling-plan" points="-30.70 -8.70; -19.30 -8.70; -19.30 8.70; -30.70 8.70"/>',
    '    <slab id="court-office-floor" profile="court-office-plan" elevation="-2" thickness="0.05" material="court-office-resin" collidable="false"/>',
    '    <slab id="court-office-ceiling" profile="court-office-ceiling-plan" elevation="2.96" thickness="0.24" material="court-office-plaster" playable="false"/>',
    '    <path id="court-office-south-axis" points="-31 -9 -2; -19 -9 -2"/>',
    '    <path id="court-office-east-axis" points="-19 -8.7 -2; -19 8.7 -2"/>',
    '    <path id="court-office-north-axis" points="-19 9 -2; -31 9 -2"/>',
    '    <path id="court-office-west-axis" points="-31 8.7 -2; -31 -8.7 -2"/>',
    '    <wall id="court-office-south-facade" path="court-office-south-axis" thickness="0.30" height="5.52" alignment="left" material="court-office-stone"/>',
    '    <wall id="court-office-east-facade" path="court-office-east-axis" thickness="0.30" height="6.47" alignment="left" material="court-office-stone"/>',
    '    <wall id="court-office-north-facade" path="court-office-north-axis" thickness="0.30" height="5.52" alignment="left" material="court-office-stone"/>',
    '    <wall id="court-office-west-facade" path="court-office-west-axis" thickness="0.30" height="5.52" alignment="left" material="court-office-stone"/>',
    ...meetingOuterWallFinish(),
    ...["south", "east", "north"].map(side =>
      `    <face-material id="${prefix(`${side}-reveals`)}" host="${prefix(`${side}-facade`)}" face="reveal" material="court-office-steel"/>`),
    doorway("south-entry", "south-facade", 4.45, 2, 2.50),
    doorway("east-entry", "east-facade", 8.7, 3.60, 4.50),
    doorway("north-entry", "north-facade", 5.10, 1.90, 2.50),
    ...glazedOpening("south-meeting-west-clerestory", "south-facade", [1.85, 2.90], 2.25, 0.62),
    ...glazedOpening("south-meeting-east-clerestory", "south-facade", [9.9, 2.90], 2.8, 0.62),
    ...glazedOpening("north-meeting-east-clerestory", "north-facade", [2.1, 2.90], 2.8, 0.62),
    ...glazedOpening("north-meeting-west-clerestory", "north-facade", [10.1, 2.90], 2.25, 0.62),
    '',
    '    <path id="court-office-stair-north-axis" points="-23.05 2.14 -2; -19.30 2.14 -2"/>',
    '    <path id="court-office-stair-south-axis" points="-19.30 -2.14 -2; -23.05 -2.14 -2"/>',
    '    <wall id="court-office-stair-north" path="court-office-stair-north-axis" height="4.72" thickness="0.16" material="court-office-cobalt"/>',
    '    <wall id="court-office-stair-south" path="court-office-stair-south-axis" height="4.72" thickness="0.16" material="court-office-cobalt"/>',
    ...partition("north-meeting", -30.70, -19.30, 3.00, 6.60, 2.75),
    ...partition("south-meeting", -30.70, -19.30, -3.45, 4.15, 7.90),
    '    <wall id="court-office-reception-screen" path="court-office-screen-axis" height="2.55" thickness="0.14" material="court-office-cobalt"/>',
    '    <path id="court-office-screen-axis" points="-30.70 -0.55 -2; -28.20 -0.55 -2"/>',
    '',
    ...meetingRooms.flatMap(meetingLook),
    '    <profile id="court-office-reception-acoustic-plan" points="-30.70 -2.56; -28.65 -2.56; -28.65 2.62; -30.70 2.62"/>',
    '    <slab id="court-office-reception-acoustic-ceiling" profile="court-office-reception-acoustic-plan" elevation="1.53" thickness="0.12" material="court-office-plaster" playable="false"/>',
    ...[[-1.90, -29.98], [0.9, -29.98]]
      .map(([y, x], i) => lamp(`room-luminaire-${i + 9}`, x, y, 1.375)),
    ...[[-1.6, -25.35], [1.6, -25.35]]
      .map(([y, x], i) => lamp(`gallery-luminaire-${i + 1}`, x, y, 2.685)),
    lamp("stair-low-luminaire", -22.53, -0.59, 2.685),
    lamp("stair-high-luminaire", -20.49, -0.59, 2.685),
    '',
    item("reception-desk", `${furniture}reception-desk.geometry.json`, -29.40, 1.28, 90, {width: 2.25, fasciaFinish: "opal", detail: 1}),
    blocker("reception-desk-collision", [-29.74, 0.20], [0.79, 2.16, 1.07]),
    ...chair("reception-desk-chair", -30.26, 1.28, 90),
    ...meetings.flatMap(set => set.nodes),
    item("reception-waiting-sofa", `${furniture}serpentine-sofa.geometry.json`, -30.03, -1.86, 270, {shellTint: "#293a55", upholsteryTint: "#445f87"}),
    blocker("reception-waiting-sofa-collision", [-30.60, -3.00], [1.10, 2.30, 0.78]),
    item("reception-waiting-table", `${furniture}retro-squircle-table.geometry.json`, -28.90, -1.82, 90, {layout: "Lounge", detail: 1}),
    blocker("reception-waiting-table-collision", [-29.24, -2.44], [0.68, 1.24, 0.36]),
    '  </group>',
    ...meetings.flatMap(set => set.lod),
    '',
    ...Object.entries(markers).map(([name, position]) =>
      `  <marker id="${prefix(name)}" kind="waypoint" position="${position.join(" ")}"/>`),
    ...[
      ["north-entry-into-office", "north-approach", "north-meeting"],
      ["south-entry-into-office", "south-approach", "south-meeting"],
      ["east-hallway-into-office", "east-approach", "lobby"],
      ["office-to-central-hall", "lobby", "central-hall"],
      ["office-to-north-meeting", "lobby", "north-meeting"],
      ["office-to-south-meeting", "lobby", "south-meeting"],
      ...courtOfficeStairs.flatMap(({side}) => [
        [`${side}-grade-entry-to-lobby`, `${side}-approach`, `${side}-grade-lobby`],
        [`${side}-grade-lobby-to-west-office`, `${side}-grade-lobby`, `${side}-grade-west-office`],
        [`${side}-grade-lobby-to-east-office`, `${side}-grade-lobby`, `${side}-grade-east-office`],
      ]),
    ].map(([name, from, to]) =>
      `  <route id="${prefix(name)}" from="${prefix(from)}" to="${prefix(to)}" min-routes="1"/>`),
  ];
  const isDatum = (line: string) => line.startsWith("    <path ") || line.startsWith("    <profile ");
  return [
    ...lines.filter(isDatum).map(line => line.slice(2)),
    ...lines.filter(line => !isDatum(line)),
  ];
}
