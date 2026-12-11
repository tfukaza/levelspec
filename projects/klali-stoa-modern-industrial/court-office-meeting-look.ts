type MeetingRoom = typeof meetingRooms[number];
type Band = [string, number, number, number, number, string];

const name = (suffix: string) => `court-office-${suffix}`;
const millimeters = (value: number) => Number(value.toFixed(3));
const points = (values: number[][]) => values.map(point => point.map(millimeters).join(" ")).join("; ");
const rectangle = (left: number, low: number, right: number, high: number) => [[left, low], [right, low], [right, high], [left, high]];

export const meetingRooms = [
  { side: "north", west: -30.70, east: -19.30, south: 3.08, north: 8.70, floor: -2, lid: 1.53, table: [-28.11, 5.86] },
  { side: "south", west: -30.70, east: -19.30, south: -8.70, north: -3.53, floor: -2, lid: 1.53, table: [-22.16, -6.15] },
];

export const meetingMaterials = [
  '  <material id="court-office-meeting-mineral" color="#bac5ca" roughness="0.37" recipe="@standard/tokyo-y2k/blue-glass/mineral-tile.material.ts" recipe-mapping="metric"',
  '            recipe-parameters=\'{"tint":[0.49102,0.55834,0.59062]}\'/>',
  '  <material id="court-office-meeting-enamel" color="#e6edf0" roughness="0.66" recipe="@standard/tokyo-y2k/blue-glass/enamel.material.ts" recipe-mapping="metric"/>',
  '  <material id="court-office-meeting-ceiling" color="#e2e9eb" roughness="0.84"/>',
  '  <material id="court-office-meeting-opal" color="#e6eef1" roughness="0.53" emissive="#e6f1fa" emissive-strength="0.86"/>',
  '  <material id="court-office-meeting-trim" color="#afbfc8" roughness="0.47" metalness="0.49"/>',
];

function coveLayout(room: MeetingRoom) {
  const { west, east, south, north, lid } = room;
  const inset = Math.min(0.40, (north - south) / 8, (east - west) / 8);
  const radius = Math.min(0.52, (north - south) / 7, (east - west) / 7);
  return {
    left: west + inset + radius, right: east - inset - radius,
    low: south + inset + radius, high: north - inset - radius,
    radius, lip: lid - 0.272, diffuser: lid - 0.253,
  };
}

function roundedPath(id: string, { left, right, low, high }: ReturnType<typeof coveLayout>, radius: number) {
  const xy = (x: number, y: number) => [x, y, 0].map(millimeters).join(" ");
  const r = millimeters(radius);
  const arc = (x: number, y: number, start: number) => `      <arc center="${xy(x, y)}" radii="${r} ${r}" start="${start}" sweep="90"/>`;
  return [
    `    <path id="${id}" points="${xy(left, low - radius)}">`,
    `      <line to="${xy(right, low - radius)}"/>`, arc(right, low, 270),
    `      <line to="${xy(right + radius, high)}"/>`, arc(right, high, 0),
    `      <line to="${xy(left, high + radius)}"/>`, arc(left, high, 90),
    `      <line to="${xy(left - radius, low)}"/>`, arc(left, low, 180),
    '    </path>',
  ].join("\n");
}

export function meetingDisplayMount(room: MeetingRoom) {
  const direction = room.side === "north" ? 1 : -1;
  const face = direction > 0 ? room.west : room.east;
  return { x: millimeters(face + direction * 0.034), angle: direction > 0 ? 90 : 270 };
}

function meetingCladding(room: MeetingRoom, cove: ReturnType<typeof coveLayout>) {
  const direction = room.side === "north" ? 1 : -1;
  const face = direction > 0 ? room.west : room.east;
  const runStart = direction > 0 ? room.south : room.north;
  const run = room.north - room.south - 0.04;
  const bays = Math.ceil(run / 3.2);
  const pitch = run / bays;
  const width = millimeters(pitch - 0.006);
  const height = millimeters(cove.lip - room.floor - 0.015);
  const params = JSON.stringify({width, height, panes: Math.round(width / 0.82),
    raked: false, tint: "#315884", frit: 0.12});
  return Array.from({length: bays}, (_, i) => {
    const position = [face + direction * 0.175, runStart + direction * (0.02 + i * pitch), room.floor];
    const angle = direction > 0 ? 90 : 270;
    const id = name(room.side + "-meeting-blue-glass-wall-" + (i + 1));
    return `    <object id="${id}" src="@standard/tokyo-y2k/blue-glass/wall.prefab.json" position="${position.map(millimeters).join(" ")}" rotation="0 0 ${angle}" overrides='{"model":{"parameters":${params}},"collision":{"enabled":false}}'/>`;
  });
}

// One finished host face per wall segment and one per room floor. Keep the native slabs and walls.
export function meetingLook(room: MeetingRoom) {
  const { west, east, south, north, floor, lid, side } = room;
  const id = name(`${side}-meeting`);
  const bounds = points(rectangle(west, south, east, north));
  const cove = coveLayout(room);
  return [
    `    <profile id="${id}-acoustic-plan" points="${bounds}"/>`,
    `    <slab id="${id}-acoustic-ceiling" profile="${id}-acoustic-plan" elevation="${lid}" thickness="0.12" material="${name("meeting-ceiling")}" playable="false"/>`,
    `    <face-material id="${id}-floor-finish" host="${name("floor")}" face="top" profile="${id}-acoustic-plan" material="${name("meeting-mineral")}"/>`,
    `    <face-material id="${id}-feature-finish" host="${id}-partition" face="${side === "north" ? "back" : "front"}" material="${name("cobalt")}"/>`,
    ...meetingCladding(room, cove),
    roundedPath(`${id}-cove-mouth`, cove, cove.radius),
    roundedPath(`${id}-diffuser-outer`, cove, cove.radius + 0.059),
    roundedPath(`${id}-diffuser-inner`, cove, cove.radius + 0.028),
    [`    <profile id="${id}-soffit-plan" points="${bounds}">`, `      <hole paths="${id}-cove-mouth"/>`, '    </profile>'].join("\n"),
    `    <slab id="${id}-cove-soffit" profile="${id}-soffit-plan" elevation="${millimeters(cove.lip)}" thickness="0.038" material="${name("meeting-ceiling")}" playable="false" collidable="false"/>`,
    [`    <profile id="${id}-diffuser-plan" paths="${id}-diffuser-outer">`, `      <hole paths="${id}-diffuser-inner"/>`, '    </profile>'].join("\n"),
    `    <slab id="${id}-cove-diffuser" profile="${id}-diffuser-plan" elevation="${millimeters(cove.diffuser)}" thickness="0.012" material="${name("meeting-ceiling")}" playable="false" collidable="false"/>`,
    `    <face-material id="${id}-upward-emitter" host="${id}-cove-diffuser" face="top" material="${name("meeting-opal")}"/>`,
    ...fixtureCenters(room).map(([x, y], i) =>
      `    <instance id="${id}-opal-downlight-${i + 1}" ref="${name("meeting-opal-downlight")}" position="${[x, y, lid - 0.141].map(millimeters).join(" ")}"/>`),
  ];
}

export function meetingOuterWallFinish() {
  const [north, south] = meetingRooms;
  const floor = north.floor;
  const lid = north.lid;
  const sideBands: Band[] = [
    ["south-meeting", -10, floor, south.north, lid, "meeting-enamel"],
    ["reception", south.north, floor, north.south, lid, "plaster"],
    ["north-meeting", north.south, floor, 10, lid, "meeting-enamel"],
    ["upper", -10, lid, 10, 5, "plaster"],
  ];
  const endBands: Band[] = [
    ["meeting", -32, floor, -18, lid, "meeting-enamel"],
    ["upper", -32, lid, -18, 5, "plaster"],
  ];
  function finishes(walls: string[], projection: string, bands: Band[]) {
    return bands.flatMap(([region, left, bottom, right, top, finish]) => {
      const profile = name(`${projection}-${region}-wall-plan`);
      return [
        `    <profile id="${profile}" points="${points(rectangle(left, bottom, right, top))}"/>`,
        ...walls.map(wall =>
          `    <face-material id="${name(wall + "-" + region + "-inward")}" host="${name(wall + "-facade")}" face="back" profile="${profile}" projection="${projection}" material="${name(finish)}"/>`),
      ];
    });
  }
  return [...finishes(["east", "west"], "yz", sideBands), ...finishes(["north", "south"], "xz", endBands)];
}

export const meetingDownlight = [
  `  <definition id="${name("meeting-opal-downlight")}">`,
  `    <cylinder id="satin-ring" position="0 0 0.008" radius="0.082" height="0.018" segments="24" collidable="false" material="${name("meeting-trim")}"/>`,
  `    <cylinder id="opal-face" position="0 0 0" radius="0.064" height="0.01" segments="24" collidable="false" material="${name("meeting-opal")}"/>`,
  '  </definition>',
];

function fixtureCenters({ table: [tableX, tableY], west, east }: MeetingRoom) {
  const middleX = (west + east) / 2;
  const direction = Math.sign(middleX - tableX);
  return [[tableX, tableY - 1.24], [tableX + direction * 0.88, tableY + 1.24], [middleX + direction * 2.1, tableY]];
}

export function meetingLighting(room: MeetingRoom) {
  const { side, west, east, south, north, floor, lid } = room;
  const id = name(`${side}-meeting`);
  const { left, right, low, high, radius, diffuser } = coveLayout(room);
  const offset = radius + 0.043;
  const z = diffuser + 0.005;
  const line = (part: string, start: number[], end: number[], aim: number[], intensity: number, samples: number, range: number, color: number[], innerAngle: number, outerAngle: number) => ({
    id: `${id}-${part}`, start: start.map(millimeters), end: end.map(millimeters), aim, intensity, samples,
    range, color, innerAngle, outerAngle, runtime: false, castsShadow: true,
  });
  const cove = (part: string, a: number[], b: number[], aim: number[], samples: number) =>
    line(part, [...a, z], [...b, z], aim, 0.65 * Math.hypot(a[0] - b[0], a[1] - b[1]), samples, 2.25, [0.96, 0.984, 1], 0.52, 1.28);
  const emitters = [
    cove("cove-south", [left, low - offset], [right, low - offset], [0, 0.82, 0.5724], 8),
    cove("cove-east", [right + offset, low], [right + offset, high], [-0.82, 0, 0.5724], 4),
    cove("cove-north", [right, high + offset], [left, high + offset], [0, -0.82, 0.5724], 8),
    cove("cove-west", [left - offset, high], [left - offset, low], [0.82, 0, 0.5724], 4),
    ...[[right, low, 1, -1], [right, high, 1, 1], [left, high, -1, 1], [left, low, -1, -1]].map(([x, y, dx, dy], i) => {
      const diagonal = offset * Math.SQRT1_2;
      const halfLength = Math.PI * offset / 4;
      const center = [x + dx * diagonal, y + dy * diagonal];
      const tangent = [dy * Math.SQRT1_2 * halfLength, -dx * Math.SQRT1_2 * halfLength];
      // One midpoint sample represents the length of a quarter-circle diffuser.
      return cove(`cove-bend-${i + 1}`, center.map((value, axis) => value - tangent[axis]), center.map((value, axis) => value + tangent[axis]),
        [-dx * 0.57983, -dy * 0.57983, 0.5724], 1);
    }),
    ...fixtureCenters(room).map(([x, y], i) => line(`soft-fill-${i + 1}`, [x - 0.36, y, lid - 0.165], [x + 0.36, y, lid - 0.165],
      [0, 0, -1], i === 1 ? 38 : 36, 6, 5.7, [0.98, 0.99, 1], 0.76, 1.29)),
  ];
  return {
    emitters,
    reflection: {
      id: `${id}-reflection`, kind: "reflection",
      bounds: {
        min: [west - 0.3, south - 0.3, floor - 0.3].map(millimeters),
        max: [east + 0.3, north + 0.3, lid + 0.3].map(millimeters),
      },
      capture: [millimeters((west + east) / 2), millimeters((south + north) / 2), floor + 1.4],
      resolution: 128, blend: 0.22,
    },
  };
}

// Port generation keeps the local emitters and probes tied to the same room dimensions as the AML.
export function withMeetingLighting(source: string) {
  const match = /^(.*?defineLighting\()(\{[\s\S]*\})(\);\s*)$/s.exec(source);
  if (!match) throw new Error("Expected a declarative Stoa LightingSpec profile.");
  const [, before, body, after] = match;
  const profile = JSON.parse(body);
  const generated = /^court-office-(north|south)-meeting-/;
  const looks = meetingRooms.map(meetingLighting);
  profile.volumes = [...profile.volumes.filter(({ id }: {id: string}) => !generated.test(id)), ...looks.map(look => look.reflection)];
  profile.lineLights = [...(profile.lineLights ?? []).filter(({ id }: {id: string}) => !generated.test(id)), ...looks.flatMap(look => look.emitters)];
  return before + JSON.stringify(profile, null, 2) + after;
}

