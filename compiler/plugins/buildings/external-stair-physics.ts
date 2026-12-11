import type { ObjectDefinition, Vector3 } from "../../studiospec/src/prefab.ts";

type Point = [number, number];
type Box = { center: Vector3; size: Vector3 };
const podium = 3.02,
  pitch = 4.25,
  bankSpacing = 9.53;
const mm = (v: number) =>
  (Math.sign(v) * Math.floor(Math.abs(v) * 1000 + 0.5 + Number.EPSILON * Math.max(1, Math.abs(v) * 1000))) /
    1000 || 0;

function flightSection(rise: number, risers: number): Point[] {
  const points: Point[] = [
    [0, -0.15],
    [2.75, rise - 0.17],
  ];
  for (let tread = risers - 1; tread >= 0; tread--) {
    const z = mm((rise * (tread + 1)) / risers);
    points.push([mm((2.75 * (tread + 1)) / risers), z], [mm((2.75 * tread) / risers), z]);
  }
  return points;
}

export function externalStairPhysics(floors: number, upper: boolean, vents: boolean): ObjectDefinition[] {
  const children: ObjectDefinition[] = [],
    boxes: Box[] = [];
  const deck = mm(floors * pitch + 4.95);
  const standard = flightSection(2.125, 11),
    roofSection = flightSection(2.255, 12);
  function box(a: Vector3, b: Vector3) {
    const size = b.map((v, i) => mm(v - a[i])) as Vector3;
    boxes.push({ size, center: a.map((v, i) => mm(v) + size[i] / 2) as Vector3 });
  }
  function prism(id: string, position: Vector3, rotation: Vector3, points: Point[], depth: number) {
    children.push({
      id,
      transform: { position, rotation },
      components: [{ id: "solid", type: "collision.prism", config: { points, depth } }],
    });
  }
  function guard(id: string, path: Vector3[], r: number) {
    for (let i = 1; i < path.length; i++) {
      const [x, y, z] = path[i - 1],
        [dx, dy, dz] = path[i].map((v, j) => v - path[i - 1][j]);
      const plan = Math.hypot(dx, dy),
        yaw = Math.atan2(dy, dx),
        incline = Math.atan2(dz, plan);
      const a = Math.sin(yaw),
        b = Math.cos(yaw),
        c = Math.sin(incline),
        d = Math.cos(incline);
      const position: Vector3 = [mm(x + r * (a + c * b)), mm(y + r * (c * a - b)), mm(z - r * d)];
      const size: Vector3 = [mm(Math.hypot(plan, dz)), mm(r * 2), mm(r * 2)];
      children.push({
        id: id + "-" + i,
        transform: { position, rotation: [0, (-incline * 180) / Math.PI || 0, (yaw * 180) / Math.PI || 0] },
        components: [
          { id: "rail", type: "collision.boxes", config: { boxes: [{ size, center: size.map((v) => v / 2) }] } },
        ],
      });
    }
  }
  box([-7.57, -4.83, podium], [7.57, 6.16, deck - 0.27]);
  box([-7.85, -6.27, deck - 0.27], [7.85, 6.4, deck]);
  box([-7.82, -6.23, deck], [-7.58, 6.27, deck + 0.52]);
  box([7.58, -6.23, deck], [7.82, 6.27, deck + 0.52]);
  box([-7.58, 6.09, deck], [7.58, 6.34, deck + 0.52]);
  box([3, 1.58, deck], [6.44, 4.89, deck + 2.42]);
  box([2.9, 1.52, deck + 2.4], [6.54, 4.95, deck + 2.58]);
  box([-2.35, -6.26, upper ? podium : 3.43], [2.35, -5.99, podium + floors * pitch + 1.48]);
  if (!upper) {
    groundBoxes(box);
    prism(
      "ground-core",
      [0, 0, 0.22],
      [0, 0, 0],
      [
        [-7.57, -4.83],
        [7.57, -4.83],
        [7.57, 6.16],
        [-3.64, 6.16],
        [-3.64, 5.1],
        [-5.85, 5.1],
        [-5.85, 6.16],
        [-7.57, 6.16],
        [-7.57, 0.86],
        [-4.41, 0.86],
        [-4.41, -4.18],
        [-7.57, -4.18],
      ],
      podium - 0.22,
    );
  }
  const roofGuards: Point[][] = [
    [
      [-6.09, -6.1],
      [-2.73, -6.1],
      [-2.73, -3.02],
      [2.25, -3.02],
      [2.25, -6.1],
      [2.39, -6.34],
    ],
    [
      [3.44, -6.1],
      [7.49, -6.1],
      [7.49, -4.93],
    ],
    [
      [-7.58, -6.1],
      [-7.14, -6.1],
      [-7.14, -6.34],
    ],
  ];
  roofGuards.forEach((line, i) =>
    [0.53, 1.06].forEach((z, j) =>
      guard(
        "roof-guard-" + i + "-" + j,
        line.map(([x, y]) => [x, y, deck + z]),
        0.038,
      ),
    ),
  );
  for (let bank = 0; bank < 2; bank++) {
    const x = bank * bankSpacing;
    if (upper) {
      box([x - 7.195, -8.22, 4.47], [x - 6.15, -6.06, 4.69]);
      box([x - 7.085, -6.06, 4.54], [x - 6.175, -4.83, 4.69]);
    }
    for (let storey = upper ? 1 : 0; storey <= floors; storey++) {
      const roof = storey === floors,
        rise = roof ? 2.255 : 2.125,
        base = mm(0.44 + storey * pitch),
        mid = mm(base + rise),
        top = mm(mid + rise);
      const prefix = "stair-" + bank + "-" + storey + "-",
        shape = roof ? roofSection : standard;
      prism(prefix + "outbound", [x - 6.15, -7.19, base], [90, 0, 0], shape, 0.96);
      prism(prefix + "return", [x - 3.4, -7.13, mid], [90, 0, 180], shape, 0.96);
      box([x - 3.4, -8.22, mid - 0.16], [x - 2.345, -6.06, mid]);
      box([x - 7.195, -8.22, top - (roof ? 0.24 : 0.22)], [x - 6.15, roof ? -6.27 : -6.06, top]);
      if (!roof) box([x - 7.085, -6.06, top - 0.15], [x - 6.175, -4.83, top]);
      guard(
        prefix + "outbound-guard",
        [
          [x - 6.15, -8.11, base + 0.96],
          [x - 3.4, -8.11, mid + 0.96],
          [x - 2.51, -8.11, mid + 0.94],
        ],
        0.027,
      );
      guard(
        prefix + "outside-return-guard",
        [
          [x - 2.41, -8.05, mid + 0.94],
          [x - 2.41, -6.21, mid + 0.96],
          [x - 3.4, -6.21, mid + 0.96],
          [x - 6.15, -6.21, top + 0.96],
        ],
        0.027,
      );
      const inside = storey === 0 ? -7.23 : -7.211;
      guard(
        prefix + "inner-outbound-guard",
        [
          [x - 6.02, inside, base + 1.06],
          [x + (storey === 0 ? -3.35 : -3.53), inside, mid + 0.96],
        ],
        0.024,
      );
      guard(
        prefix + "inner-return-guard",
        [
          [x - 3.53, -7.109, mid + 1.06],
          [x - 6.02, -7.109, top + 0.96],
        ],
        0.024,
      );
      if (storey === 0) box([x - 3.377, -7.257, mid - 0.01], [x - 3.323, -7.203, mid + 0.96]);
      const z = top + (roof ? 1.07 : 1.09);
      if (roof)
        guard(
          prefix + "roof-arrival-guard",
          [
            [x - 7.15, -6.34, z],
            [x - 7.15, -8.16, z],
            [x - 6.2, -8.16, z],
            [x - 6.2, -7.22, z],
          ],
          0.033,
        );
      else {
        guard(
          prefix + "arrival-side-guard",
          [
            [x - 7.15, -6.12, z],
            [x - 7.112, -8.05, z],
          ],
          0.023,
        );
        guard(
          prefix + "arrival-front-guard",
          [
            [x - 7, -8.16, z],
            [x - 6.2, -8.16, z],
          ],
          0.023,
        );
      }
    }
    for (const [px, py, w, d, cap] of [
      [-7.14, -8.2, 0.14, 0.15, deck - 0.07],
      [-2.51, -8.2, 0.14, 0.15, deck - 1.19],
      [-7.88 + 5.66 * bank, -6.51, 0.57, 0.51, deck - 0.14],
    ]) {
      box([x + px, py, upper ? podium - 0.001 : 0.22], [x + px + w, py + d, cap]);
    }
    const jamb = upper ? podium : 0.22,
      cap = podium + floors * pitch + 1.9;
    for (const [left, right] of [
      [-7.205, -7.085],
      [-6.175, -2.335],
    ])
      box([x + left, -6.06, jamb], [x + right, -5.75, cap]);
    let sill = jamb;
    for (let level = 1; level <= floors; level++) {
      const z = level * pitch + 0.44;
      box([x - 7.086, -6.06, sill], [x - 6.174, -5.75, z]);
      box([x - 7.085, -6.028, z], [x - 6.175, -5.972, z + 2.14]);
      sill = z + 2.16;
    }
    box([x - 7.085, -6.06, sill], [x - 6.175, -5.75, cap]);
  }
  for (const y of [-3.97, -0.53]) {
    if (vents && y === -3.97)
      for (const dx of [0, 1.66]) box([-6.46 + dx, y, deck], [-6.46 + dx + 0.442, y + 0.44, deck + 0.58]);
    else box([-6.46, y, deck], [-3.5, y + 2.67, deck + 1.525]);
  }
  return [
    { id: "structure", components: [{ id: "solid", type: "collision.boxes", config: { boxes } }] },
    ...children,
  ];
}

function groundBoxes(box: (a: Vector3, b: Vector3) => void) {
  box([-7.88, -6.64, 0], [7.88, 6.64, 0.22]); // plinth
  box([-7.81, -3.99, 1.35], [-7.77, 0.65, 2.62]); // west-office-vision
  box([-7.85, -3.99, 0.22], [-7.58, 0.65, 1.35]); // west-sill
  box([-7.85, -3.99, 2.62], [-7.58, 0.65, podium]); // west-head
  box([7.58, -6.27, 0.22], [7.85, 6.13, podium]); // east-wall
  box([-0.47, -6.24, 0.22], [2.59, -5.97, 3.43]); // equipment-panel
  box([-2.7, -6.43, 0.22], [-2.265, -6.18, 3.43]); // service-west-jamb
  box([-0.703, -6.43, 0.22], [-0.46, -6.18, 3.43]); // service-east-jamb
  box([-2.265, -6.43, 2.891], [-0.703, -6.18, 3.43]); // service-head
  box([-2.265, -6.323, 0.384], [-0.703, -6.239, 2.891]); // service-entry-leaf
  box([-2.72, -7.13, 0], [-0.54, -6.91, 0.083]); // service-entry-tread
  box([-2.7, -6.91, 0], [-0.54, -6.22, 0.22]); // service-entry-landing
  box([-2.315, -6.47, 0.22], [-0.655, -6.31, 0.384]); // service-entry-sill
  box([-2.365, -6.31, 0.22], [-0.595, -4.99, 0.355]); // service-room-floor
  box([-5.8, 6.296, 0.456], [-3.693, 6.357, 2.818]); // rear-service-leaf
  box([-7.85, 6.13, 0.22], [-5.8, 6.4, podium]); // rear-west-jamb
  box([-3.693, 6.13, 0.22], [7.85, 6.4, podium]); // rear-east-jamb
  box([-5.8, 6.13, 2.818], [-3.693, 6.4, podium]); // rear-head
  for (const [a, b] of [
    [-6.27, -3.99],
    [0.65, 6.13],
  ])
    box([-7.85, a, 0.22], [-7.58, b, podium]);
  for (const [front, back, top] of [
    [5.1, 6.75, 0.456],
    [6.75, 7.12, 0.304],
    [7.12, 7.48, 0.152],
  ])
    box([-5.89, front, 0], [-3.6, back, top]);
  for (const x of [0, bankSpacing]) {
    box([x - 7.195, -8.86, 0], [x - 6, -8.54, 0.147]);
    box([x - 7.195, -8.54, 0], [x - 6, -8.22, 0.294]);
    box([x - 7.195, -8.22, 0], [x - 6, -8.15, 0.44]);
    box([x - 7.195, -8.15, 0], [x - 6.15, -6.06, 0.44]);
    box([x - 2.63, -8.274, 0], [x - 2.32, -7.974, 0.235]);
  }
}
