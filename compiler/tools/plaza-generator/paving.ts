import type { PlazaRoute, Region, FloorPattern, PavingFrame, PlazaProp } from "./plan-types.ts";
import { type Point, type Edge,
  clearsRoute, distance, edges, fitsInside, lerp, offset, overlaps, polyline, raySpan, rectangle, signedArea,
} from "./geometry.ts";
import { stoaMetricKit } from "./metric-kit.ts";
import { floorFinishes } from "./floor-finish.ts";
import { quaySurfaceFields } from "./quay-fields.ts";

const angleOf = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
const delta = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];

function gateMeasure(start: Point, next: Point, perimeter: Edge[], width: number) {
  const angle = angleOf(start, next);
  const probe = offset(start, angle, Math.min(width * 0.25, distance(start, next) * 0.5), 0);
  const throat = raySpan(probe, angle + Math.PI / 2, perimeter) + raySpan(probe, angle - Math.PI / 2, perimeter);
  return { start, angle, throat };
}

function bridgeTreatment(gate: ReturnType<typeof gateMeasure>, landing: ReturnType<typeof gateMeasure>, perimeter: Edge[], width: number) {
  if (gate.throat > width * 1.6 || landing.throat < width * 2.3 ||
      Math.abs(Math.cos(landing.angle - gate.angle)) > 0.025) return null;
  // A narrow neck entering the side of a deeper terrace has a rectangular landing.
  const u: Point = [Math.cos(gate.angle), Math.sin(gate.angle)];
  const v: Point = [Math.cos(landing.angle), Math.sin(landing.angle)];
  const gap = delta(landing.start, gate.start);
  const denominator = cross(u, v);
  const bridgeLength = cross(gap, v) / denominator;
  const toCrossing = cross(gap, u) / denominator;
  if (bridgeLength < width * 2 || toCrossing < width * 2) return null;
  const crossing = offset(gate.start, gate.angle, bridgeLength, 0);
  const afterCrossing = raySpan(crossing, landing.angle, perimeter);
  if (!Number.isFinite(afterCrossing) || afterCrossing < width * 2 ||
      raySpan(offset(gate.start, gate.angle, 0.02, 0), gate.angle, perimeter) < bridgeLength) return null;
  return {
    bridge: [gate.start, offset(crossing, gate.angle, -width * .5, 0)] as Edge,
    bridgeWidth: gate.throat,
    landing: [landing.start, offset(crossing, landing.angle, afterCrossing - width * .72, 0)] as Edge,
    landingWidth: width,
  };
}

function matchingBands(length: number, pitch: number) {
  const count = Math.floor(length / pitch + 1e-8);
  return Math.max(1, count % 2 === 0 ? count - 1 : count);
}

export function promenadeTreatment(boundary: Point[], centerline: Point[], width: number, dimensions?: typeof stoaMetricKit) {
  const perimeter = edges(boundary);
  const line = polyline(centerline);
  const first = gateMeasure(centerline[0], centerline[1], perimeter, width);
  const last = gateMeasure(centerline.at(-1)!, centerline.at(-2)!, perimeter, width);
  const throat = Math.min(first.throat, last.throat);
  const bridge = bridgeTreatment(first, last, perimeter, width) ?? bridgeTreatment(last, first, perimeter, width);
  if (bridge) {
    const bridgeLength = distance(...bridge.bridge);
    const landingLength = distance(...bridge.landing);
    const nominalThreshold = Math.min(landingLength / 5, bridge.landingWidth * 1.45);
    const thresholdPitch = dimensions?.promenadePitch ?? nominalThreshold / 9;
    const stripeCount = dimensions ? matchingBands(nominalThreshold, thresholdPitch) : 9;
    return {
      kind: "promenade", bandLayout: "bridge-landing", ...bridge,
      bridgeJointSpacing: dimensions?.bridgePitch ?? bridgeLength / Math.max(1, Math.round(bridgeLength / (bridge.bridgeWidth * .76))),
      landingJointSpacing: dimensions?.landingPitch ?? landingLength / Math.max(1, Math.round(landingLength / (bridge.landingWidth * .095))),
      thresholdLength: thresholdPitch * stripeCount, stripeCount, edgeWidth: .04,
    };
  }
  const bent = centerline.length > 2;
  let tightestRadius = Infinity;
  for (let i = 1; i < centerline.length - 1; i++) {
    const a = centerline[i - 1], b = centerline[i], c = centerline[i + 1];
    const twiceArea = Math.abs(cross(delta(a, b), delta(c, b)));
    if (twiceArea > 1e-8) {
      tightestRadius = Math.min(tightestRadius, distance(a, b) * distance(b, c) * distance(a, c) / (2 * twiceArea));
    }
  }
  // A surveyed path carries its specified width across interior necks as well as at its gates.
  const maxBandWidth = dimensions ? width : width * 2.5;
  const decoratingWidth = bent ? Math.min(maxBandWidth, throat * 0.65, tightestRadius * 1.72) :
    Math.min(width, throat > width * 1.6 ? width : throat * 0.38);
  if (bent) return { kind: "promenade", bandLayout: "longitudinal", decoratedWidth: decoratingWidth, edgeWidth: .065 };
  const nominalThreshold = Math.min(line.length * .08, decoratingWidth * (throat > width * 1.6 ? .62 : .20));
  const bandLength = line.length - nominalThreshold * 2;
  const targetPitch = dimensions?.promenadePitch ?? Math.min(width * .52, line.length / 47);
  const panels = dimensions ? matchingBands(bandLength, targetPitch)
    : 2 * Math.max(2, Math.round(bandLength / targetPitch / 2)) + 1;
  const jointSpacing = dimensions ? targetPitch : bandLength / panels;
  const thresholdLength = (line.length - jointSpacing * panels) / 2;
  return {
    kind: "promenade", bandLayout: "transverse",
    decoratedWidth: decoratingWidth, thresholdLength, stripeCount: panels,
    jointSpacing, jointWidth: 0.035,
    edgeWidth: 0.065,
  };
}

// Search the allowable pitch and phase for long parallel edges. Narrow cut strips at
// abutments cost more than half panels. Exact whole panels need no edge cut.
function fitCourses(perimeter: Edge[], normal: Point, target: number, anchors: {value: number; weight: number}[], fixed: boolean) {
  const offsets = perimeter.flatMap(([a, b]) => {
    const span = distance(a, b);
    return Math.abs(dot(delta(b, a), normal)) < span * 0.012 ? [{ value: dot(a, normal), weight: span }] : [];
  }).concat(anchors);
  if (!offsets.length) return { step: target, origin: 0 };
  let best;
  const weightSum = offsets.reduce((sum, edge) => sum + edge.weight, 0);
  const pitches = new Set([target]);
  if (!fixed) {
    const datums = offsets.slice().sort((a, b) => b.weight - a.weight).slice(0, 8);
    for (let i = 0; i < datums.length; i++) {
      for (let j = 0; j < i; j++) {
        const gap = Math.abs(datums[i].value - datums[j].value);
        const count = Math.round(gap / target);
        if (count > 0 && Math.abs(gap / count / target - 1) < .2) pitches.add(gap / count);
      }
    }
  }
  for (const step of pitches) {
    for (const anchor of offsets) {
      const origin = anchor.value;
      let cost = Math.abs(1 - step / target) * .035;
      for (const edge of offsets) {
        const phase = (edge.value - origin) / step;
        const cut = Math.abs(phase - Math.round(phase));
        const penalty = cut < .008 ? 0 : cut < .17 ? .45 - cut : .055;
        cost += penalty * edge.weight / weightSum;
      }
      if (!best || cost < best.cost - 1e-8) best = { cost, origin, step };
    }
  }
  return best!;
}

function grate(center: Point, rotationRadians: number, size: Point, barsPitch: number, frameWidth: number) {
  return { kind: "flush-drain", asset: `flush-drain-${Math.round(size[0] * 1000)}`, center, rotationRadians, size, fill: "#737975",
    frame: { width: frameWidth, color: "#484e4b" }, bars: {
      pitch: barsPitch, length: size[1] - 2 * frameWidth, skew: barsPitch / 2,
      width: barsPitch * 0.29, color: "#dce0d9",
    } };
}

function seamRows(boundary: Point[], origin: Point, u: Point, v: Point, spacing: number) {
  const stations = boundary.map(point => dot(point, u));
  const transverse = boundary.map(point => dot(point, v));
  const phase = dot(origin, u);
  const start = Math.ceil((Math.min(...stations) + 2 * spacing - phase) / spacing - 1e-8);
  const end = Math.floor((Math.max(...stations) - spacing - phase) / spacing + 1e-8);
  const pitch = 2 * Math.max(1, Math.ceil((end - start + 1) / 12));
  return { phase, start, end, pitch, low: Math.min(...transverse), high: Math.max(...transverse) };
}

function seamGrates(boundary: Point[], origin: Point, u: Point, v: Point, spacing: number, allowed: (center: Point, angle: number, size: Point) => boolean) {
  const { phase, start, end, pitch, low, high } = seamRows(boundary, origin, u, v, spacing);
  const across = (low + high) / 2;
  const axis = Math.atan2(v[1], v[0]);
  const insets = [];
  for (let i = start; i <= end; i += pitch) {
    const station = phase + i * spacing;
    const center: Point = [station * u[0] + across * v[0], station * u[1] + across * v[1]];
    const size: Point = [0.84, 0.24];
    if (allowed(center, axis, size)) insets.push(grate(center, axis, size, 0.075, 0.035));
  }
  return insets;
}

// Alternate the access rows with the drainage sumps. The two transverse
// service runs snap independently to full slab intersections on a rotated site.
function jointPlates(boundary: Point[], perimeter: Edge[], origin: Point, u: Point, v: Point, panel: Point, reserved: Point[][]) {
  const { phase, start, end, pitch, low, high } = seamRows(boundary, origin, u, v, panel[0]);
  const transverseOrigin = dot(origin, v);
  const columns = new Set([1 / 3, 2 / 3].map(fraction =>
    Math.round((low + (high - low) * fraction - transverseOrigin) / panel[1])));
  const centers = [];
  const angle = Math.atan2(u[1], u[0]);
  const size: Point = [0.4, 0.4];
  for (let row = start - 1; row <= end; row += pitch) {
    for (const column of columns) {
      const across = transverseOrigin + column * panel[1];
      const along = phase + row * panel[0];
      const center: Point = [along * u[0] + across * v[0], along * u[1] + across * v[1]];
      const footprint = rectangle(center, angle, size);
      if (fitsInside(footprint, perimeter, 0.17) && reserved.every(ring => !overlaps(ring, footprint))) centers.push(center);
    }
  }
  return { asset: "access-plate-400", size, centers };
}

function floorDrains(boundary: Point[], perimeter: Edge[], origin: Point, u: Point, v: Point, panel: Point, route: PlazaRoute | null, reserved: Point[][]) {
  const inward = Math.sign(signedArea(boundary));
  const line = route && polyline(route.centerline);
  const laneClearance = route ? route.width / 2 + route.treatment.edgeWidth + 0.1 : 0;
  function allowed(center: Point, angle: number, size: Point) {
    const outline = rectangle(center, angle, size);
    return fitsInside(outline, perimeter, 0.17) && (!line || clearsRoute(outline, line, laneClearance)) &&
      reserved.every(region => !overlaps(outline, region));
  }
  if (!route) {
    const insets = seamGrates(boundary, origin, u, v, panel[0], allowed);
    if (insets.length) return insets;
  }
  const size: Point = route ? [3.2, 0.42] : [0.84, 0.24];
  const spans = perimeter.filter(([a, b]) => distance(a, b) >= size[0] + 1)
    .sort((edge, other) => distance(...other) - distance(...edge));
  for (const [a, b] of spans) {
    const angle = angleOf(a, b);
    const along: Point = [Math.cos(angle), Math.sin(angle)];
    const normal: Point = [-along[1] * inward, along[0] * inward];
    const axis = Math.abs(dot(v, normal)) >= Math.abs(dot(u, normal)) ? 1 : 0;
    const pitch = panel[axis];
    const base = dot(delta(a, origin), normal);
    for (const target of [2, 3.8, 5.6]) {
      const phase = Math.round((base + target) / pitch) * pitch - base;
      const setback = phase >= 1.85 ? phase : target;
      for (const fraction of [0.33, 0.67, 0.5, 0.16, 0.84]) {
        const center = offset(lerp(a, b, fraction), angle, 0, setback * inward);
        if (allowed(center, angle, size))
          return [grate(center, angle, size, route ? 0.13 : 0.075, route ? 0.06 : 0.035)];
      }
    }
  }
  return [];
}

const staggeredRows = [
  "010002000110",
  "001000201000",
  "100100000020",
  "000021001000",
  "200001000100",
  "010200100001",
  "000000210020",
  "101000001000",
];

// Consume the existing plaza samples before furnishing the site, regardless
// of which paving finish will use them.
export function pavingToneVariation(plaza: boolean, random: () => number) {
  return plaza ? Array.from({ length: 24 }, () => Math.floor(random() * 3)) : [0];
}

type Finish = Required<Pick<FloorPattern,"kind" | "tile" | "tones" | "palette" | "joint">> & Pick<FloorPattern,"stagger" | "surfaceMaterial" | "baseMaterial" | "fields"> & {finishRepeat?: Point};

function pavingFinish(mode: string, plaza: boolean, panel: Point, tones: number[]): Finish {
  const joint = { color: "#bcb9ae", width: Math.min(...panel) * 0.014 };
  if (mode === "staggered") {
    const tile: Point = [staggeredRows[0].length, staggeredRows.length];
    return { kind: "staggered-saw-cut", tile, tones: Array.from(staggeredRows.join(""), Number), stagger: 0.5,
      palette: plaza ? ["#e8e4db", "#e1ded4", "#d5d3c8"] : ["#deddd6", "#c9c8c1", "#afb1ab"], joint };
  }
  if (mode === "bands") {
    // The first pattern axis follows the long dimension. Full-length courses
    // of alternating tone cross that axis at every ordinary slab joint.
    return { kind: "concrete-bands", tile: [2, 1], tones: [0, 1],
      palette: ["#deded7", "#afb4b5"], joint };
  }
  if (mode === "legacy" && plaza) return { kind: "coursed-slab", tile: [6, 4], tones,
    palette: ["#e8e4db", "#e9e5dc", "#e7e3db"], joint };
  return { kind: "slab-grid", tile: [1, 1], tones: [0], palette: ["#e8e4d9"], joint };
}

// Early v1 plans stored the grid geometry and used the renderer's default finishes.
export function blueprintPaving(pattern: FloorPattern & {panel: Point}) {
  if (pattern.palette) return pattern;
  const plaza = Boolean(pattern.tones);
  return { ...pavingFinish("legacy", plaza, pattern.panel, pattern.tones ?? [0]),
    insets: [], stagger: pattern.kind === "staggered-saw-cut" ? 0.5 : 0, ...pattern };
}

export function sitePaving(boundary: Point[], route: PlazaRoute | null, { plaza, tones, dimensions, floorPattern, surfaceMaterial = "site", yardProgram, regions, props, pavingFrame }: {
  plaza: boolean; tones: number[]; dimensions?: typeof stoaMetricKit; floorPattern: string; surfaceMaterial?: string; yardProgram?: string;
  regions: Region[]; props: PlazaProp[]; pavingFrame?: PavingFrame;
}) {
  const material = Object.hasOwn(floorFinishes, surfaceMaterial) && floorFinishes[surfaceMaterial];
  const port = yardProgram === "port";
  const perimeter = edges(boundary);
  const [a, b] = perimeter.reduce((longest, edge) => distance(...edge) > distance(...longest) + 1e-7 ? edge : longest);
  let angle = angleOf(a, b);
  const edgeAxis: Point = [Math.cos(angle), Math.sin(angle)];
  function extent(axis: Point) {
    const projected = boundary.map(point => dot(point, axis));
    return Math.max(...projected) - Math.min(...projected);
  }
  const along = extent(edgeAxis);
  const across = extent([-edgeAxis[1], edgeAxis[0]]);
  // A long wing can make the parcel wider than its longest individual facade.
  if (across > along + 1e-7) angle += Math.PI / 2;
  if (pavingFrame) {
    if (!Number.isFinite(pavingFrame.rotationRadians) || !Array.isArray(pavingFrame.origin) ||
        pavingFrame.origin.length !== 2 || !pavingFrame.origin.every(Number.isFinite)) throw Error("Choose a finite paving origin and rotation.");
    angle = pavingFrame.rotationRadians;
  }
  const u: Point = [Math.cos(angle), Math.sin(angle)];
  const v: Point = [-u[1], u[0]];
  const span = Math.max(along, across);
  const pitch = plaza ? Math.max(1.4, Math.min(7.2, span / 9.25)) : Math.max(2, Math.min(5, span / 8));
  const serviceFloor = route && !plaza && (yardProgram === "utilities" || yardProgram === "workshop");
  let mode = floorPattern;
  if (mode === "auto") {
    if (serviceFloor) mode = "staggered";
    else if (route && !port) mode = "legacy";
    else mode = plaza ? "staggered" : "bands";
  }
  const standard = dimensions ?? (mode === "legacy" ? undefined : stoaMetricKit);
  const slab = material ? material.panel : (plaza ? standard?.plazaSlabs : standard?.yardSlabs) ?? [pitch, plaza ? pitch * 0.64 : pitch];
  const stroke = route?.treatment.decoratedWidth ?? route?.width;
  const straight = route && polyline(route.centerline).segments.reduce((longest, next) => next.span > longest.span ? next : longest);
  function courses(axis: Point, target: number) {
    if (pavingFrame) return { origin: dot(pavingFrame.origin, axis), step: target };
    const parallel = straight && Math.abs(dot(delta(straight.a, straight.b), axis)) < straight.span * .012;
    const anchors = parallel && stroke !== undefined ? [-1, 1].map(side => ({ value: dot(straight.a, axis) + side * stroke / 2, weight: straight.span })) : [];
    return fitCourses(perimeter, axis, target, anchors, Boolean(material) || standard !== undefined);
  }
  const x = courses(u, slab[0]);
  const y = courses(v, slab[1]);
  const origin: Point = pavingFrame ? [...pavingFrame.origin] : offset([0, 0], angle, x.origin, y.origin);
  const panel: Point = [x.step, y.step];
  const finish = pavingFinish(mode, plaza, panel, tones);
  if (material) {
    finish.surfaceMaterial = surfaceMaterial;
    finish.finishRepeat = [material.repeat, material.repeatHeight ?? material.repeat];
    finish.palette = material.palette.slice(0, finish.palette.length);
    finish.joint = { ...material.joint };
    if (surfaceMaterial === "quay-stripe") {
      finish.baseMaterial = "cast-concrete";
      finish.fields = quaySurfaceFields(boundary, route, regions);
      // A colour repeat spans two casting panels on each axis. Preserve the
      // selected panel layout while keeping complete paver courses at seams.
      const [cols, rows] = finish.tile;
      const width = cols % 2 ? 2 * cols : cols, height = rows % 2 ? 2 * rows : rows;
      const originalTones = finish.tones;
      finish.tones = Array.from({length: width * height}, (_, i) =>
        originalTones[(Math.floor(i / width) % rows) * cols + (i % width) % cols]);
      finish.tile = [width, height];
    }
  } else if (floorPattern === "auto" && route && port) {
    finish.palette = ["#dedcd2", "#c9ccc6"];
  } else if (floorPattern === "auto" && serviceFloor) {
    finish.palette = ["#deddd6", "#cfd0c9", "#bfc2ba"];
  }
  const wantsInset = !plaza && (!route || port) && mode === "bands";
  const wantsPlates = !plaza && !route && (mode === "bands" || mode === "concrete");
  const reserved = wantsInset || wantsPlates ? [...regions.map(region => region.polygon), ...props.map(prop => prop.footprint)] : [];
  const insets = wantsInset ? floorDrains(boundary, perimeter, origin, u, v, panel, route, reserved) : [];
  const accessPlates = wantsPlates && jointPlates(boundary, perimeter, origin, u, v, panel,
    reserved.concat(insets.map(({ center, rotationRadians, size }) => rectangle(center, rotationRadians, size))));
  return { ...finish, origin, rotationRadians: angle, panel, insets, ...(accessPlates && { accessPlates }) };
}
