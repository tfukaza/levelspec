import { regionCurb } from "./edging.ts";
import { entranceLabel } from "./plan-types.ts";
import { blueprintPaving } from "./paving.ts";
import { decalDefinitions, drawDecal, safetyYellow } from "./decal-drawing.mjs";
import { floorInsetDrawing } from "./floor-insets.ts";
import { floorFinishDefinitions, floorFinishOverlay } from "./floor-finish.ts";
import { drawProp } from "./symbols.mjs";
import { truckDefinitions } from "./truck-symbols.mjs";
import { area, bounds, edges, offset, polyline } from "./geometry.ts";

const colors = {
  ink: "#183c36", paper: "#fbf8f0", grid: "#ebe9df", boundary: "#20483e",
  lightConcrete: "#e8e4d9", lane: "#484c4d", lanePaint: "#dfad48",
  walk: "#f6f1e3", walkBand: "#e5e0d4", walkEdge: "#67756a", court: "#e4ccb0",
  bed: "#aec48c", bay: "#eee8db", paint: "#c5923b", entrance: "#b65339",
};
const num = (value) => String(Number(value.toFixed(5)));
const escapeText = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const point = ([x, y]) => `${num(x)},${num(-y)}`;
const points = (ring) => ring.map(point).join(" ");
const polygon = (ring, attributes) => `<polygon points="${points(ring)}" ${attributes}/>`;
// The sheet's intrinsic size is shared by the editor, exported SVGs and map studies.
export const pixelsPerMeter = 12;
const line = (path, attributes) => `<polyline fill="none" points="${points(path)}" ${attributes}/>`;

const keyByTheme = {
  "stoa-plaza": [
    ["Main walk", colors.walk], ["Stone slabs", "#e8e5db"], ["Planting", colors.bed],
  ],
  "industrial-yard": [
    ["Travel lane", colors.lane], ["Concrete slabs", colors.lightConcrete],
    ["Service bay", colors.bay], ["Service strip", "#abb2b1"],
  ],
};

function pavingPattern(pattern, id = "paving") {
  const [x, y] = pattern.panel;
  const angle = -(pattern.rotationRadians ?? 0) * 180 / Math.PI;
  const [originX, originY] = pattern.origin ?? [0, 0];
  const transform = `patternTransform="translate(${num(originX)} ${num(-originY)}) rotate(${num(angle)})"`;
  const { tile: [columns, rows], palette, tones, joint } = pattern;
  const staggerFor = (row) => (row % 2 ? pattern.stagger ?? 0 : 0);
  const panels = Array.from({ length: rows }, (_, row) => Array.from({ length: columns + 1 }, (_, col) => {
    const stagger = staggerFor(row);
    const left = (col - stagger) * x;
    const shade = palette[tones[row * columns + col % columns]];
    return `<rect x="${num(left)}" y="${num(row * y)}" width="${num(x)}" height="${num(y)}" fill="${shade}"/>`;
  }).join("")).join("");
  // Draw each joint once at full opacity. SVG crops the half stroke on a pattern boundary.
  const joints = [];
  for (let row = 0; row < rows; row++) {
    const stagger = staggerFor(row);
    joints.push(`M0 ${num(row * y)}h${num(columns * x)}`);
    for (let col = 0; col <= columns; col++) joints.push(`M${num((col - stagger) * x)} ${num(row * y)}v${num(y)}`);
  }
  joints.push(`M0 ${num(rows * y)}h${num(columns * x)}`);
  const overlay = floorFinishOverlay(pattern, columns * x, rows * y);
  const faces = pattern.surfaceMaterial === "quay-stripe"
    ? overlay + `<g opacity=".10">${panels}</g>`
    : panels + overlay;
  return `<pattern id="${id}" data-floor-pattern="${pattern.kind}" width="${num(columns * x)}" height="${num(rows * y)}" patternUnits="userSpaceOnUse" ${transform}>
    ${faces}<path d="${joints.join(" ")}" stroke="${joint.color}" stroke-width="${num(joint.width)}" fill="none"/></pattern>`;
}

function inlay(path, color, width, extra = "") {
  return line(path, `stroke="${color}" stroke-width="${num(width)}" stroke-linecap="butt" stroke-linejoin="round" ${extra}`);
}

function splitRun(path, width, spacing, color) {
  const run = polyline(path);
  let joints = "";
  for (let along = spacing; along < run.length - 1e-7; along += spacing) {
    const station = run.at(along);
    const ends = [-1, 1].map(side => offset(station.point, station.angle, 0, side * width / 2));
    joints += `M${point(ends[0])}L${point(ends[1])}`;
  }
  return `<path d="${joints}" stroke="${color}" stroke-width="${num(Math.min(.055, spacing * .12))}" fill="none"/>`;
}

function drawRoute(route, workingApron) {
  const { width, treatment } = route;
  const centerline = route.surveyCenterline ?? route.centerline;
  const finish = treatment.decoratedWidth ?? width;
  const interior = Math.max(.05, finish - treatment.edgeWidth * 2);
  let drawing;
  if (treatment.bandLayout === "bridge-landing") {
    const { bridge, landing, bridgeWidth, landingWidth } = treatment;
    const landingRun = polyline(landing);
    const threshold = [landing[0], landingRun.at(treatment.thresholdLength).point];
    const band = num(treatment.thresholdLength / treatment.stripeCount);
    const landingInside = landingWidth - 2 * treatment.edgeWidth;
    const bridgeInside = bridgeWidth - 2 * treatment.edgeWidth;
    drawing = inlay(bridge, colors.walkEdge, bridgeWidth) + inlay(bridge, colors.court, bridgeInside)
      + splitRun(bridge, bridgeInside, treatment.bridgeJointSpacing ?? polyline(bridge).length / treatment.bridgePanels, "#aba99f")
      + inlay(landing, colors.walkEdge, landingWidth) + inlay(landing, "#e6e2d8", landingInside)
      + splitRun(landing, landingInside, treatment.landingJointSpacing ?? landingRun.length / treatment.landingPanels, "#bcb8ab")
      + inlay(threshold, colors.walk, landingInside)
      + inlay(threshold, colors.walkBand, landingInside, `stroke-dasharray="${band} ${band}"`);
  } else if (treatment.kind !== "promenade") {
    const lane = inlay(centerline, colors.lane, interior) + inlay(centerline, "url(#finish-asphalt)", interior);
    const rims = inlay(centerline, colors.walkEdge, width + treatment.edgeWidth * 2)
      + inlay(centerline, workingApron ? safetyYellow : colors.lanePaint, width);
    if (treatment.apronOpenings?.length) {
      const all = width + treatment.edgeWidth*2;
      const openings = treatment.apronOpenings.map(points=>inlay(points,"black",treatment.edgeWidth*4.2)).join("");
      drawing = `<defs><mask id="service-road-edge">${inlay(centerline,"white",all+0.1)}${openings}</mask></defs>`
        + inlay(centerline,colors.lane,all) + inlay(centerline,"url(#finish-asphalt)",all)
        + `<g mask="url(#service-road-edge)">${rims}</g>` + lane;
    } else drawing = rims + lane;
  } else if (treatment.bandLayout === "longitudinal") {
    // Nested strokes generate true parallel offsets through tangent turns.
    drawing = inlay(centerline, colors.walkEdge, finish) + inlay(centerline, colors.walk, interior)
      + inlay(centerline, colors.walkEdge, interior * .76) + inlay(centerline, colors.walkBand, interior * .75)
      + inlay(centerline, colors.walkEdge, interior * .45) + inlay(centerline, colors.walk, interior * .44)
      + inlay(centerline, "#c2bdaf", .035);
  } else {
    const run = polyline(route.centerline);
    const threshold = treatment.thresholdLength ?? 0;
    const inset = [run.at(threshold).point, run.at(run.length - threshold).point];
    const pitch = treatment.jointSpacing;
    const shoulder = finish < width - .05 ? inlay(centerline, "#adae9f", width) + inlay(centerline, colors.court, width - .07) : "";
    drawing = shoulder + inlay(centerline, colors.walkEdge, finish) + inlay(centerline, colors.court, interior)
      + inlay(inset, colors.walk, interior)
      + inlay(inset, colors.walkBand, interior, `stroke-dasharray="${num(pitch)} ${num(pitch)}"`);
    for (const station of [threshold, run.length - threshold]) {
      const { point, angle } = run.at(station);
      drawing += inlay([-1, 1].map(side => offset(point, angle, 0, side * interior / 2)), colors.walkEdge, treatment.jointWidth);
    }
  }
  return `<g data-role="${route.role}">${drawing}</g>`;
}

function drawRegion(region, perimeter, workingApron, quayPavers) {
  if (region.role === "offloading-apron" || region.role === "truck-parking") {
    // The court overlaps the lane edge. Only its solid frontage receives
    // paint, leaving the turnout mouth or the two through portals open.
    return `<g data-role="${region.role}">
      ${polygon(region.polygon, 'fill="url(#truck-court-slabs)"')}
      ${region.outerEdges.map(run => line(run, `stroke="${safetyYellow}" stroke-width=".13" stroke-linejoin="round"`)).join("")}
    </g>`;
  }
  if (region.role === "paved-plot") {
    const { id, polygon: ring } = region;
    return `<g data-role="paved-plot"><clipPath id="${id}-edge">${polygon(ring, "")}</clipPath>
      ${polygon(ring, `fill="url(#${id}-inlay)"`)}
      <g clip-path="url(#${id}-edge)" fill="none" stroke-linejoin="round">
        ${polygon(ring, 'stroke="#67736c" stroke-width=".32"')}${polygon(ring, 'stroke="#dddccf" stroke-width=".23"')}
        ${polygon(ring, 'stroke="#6c7670" stroke-width=".06"')}</g></g>`;
  }
  if (region.role === "planting") {
    const { width, runs } = region.curb ?? regionCurb(region, perimeter);
    const ink = Math.min(.032, width * .17);
    const face = runs.map(indices => {
      const closed = indices[0] === indices.at(-1);
      const path = indices.map(i => region.polygon[i]);
      return "M" + points(closed ? path.slice(0,-1) : path) + (closed ? "Z" : "");
    }).join(" ");
    return `<g data-role="planting">
      <clipPath id="clip-${region.id}">${polygon(region.polygon, "")}</clipPath>
      ${polygon(region.polygon, 'fill="url(#plant)"')}
      <g clip-path="url(#clip-${region.id})" fill="none" stroke-linejoin="miter" stroke-miterlimit="4">
        <path d="${face}" stroke="#546248" stroke-width="${num(2 * width)}"/>
        <path d="${face}" stroke="#f3edd8" stroke-width="${num(2 * (width - ink))}"/>
        <path d="${face}" stroke="#546248" stroke-width="${num(2 * ink)}"/>
      </g></g>`;
  }
  const appearance = {
    "loading-position": 'fill="#d8d5ca"',
    "service-strip": 'fill="#abb2b1" stroke="#737e7c" stroke-width=".07"',
    "service-bay": region.surface?.asset === "cast-concrete" ? `fill="url(#${region.id}-concrete)"` : region.workPad ? 'fill="url(#cast-concrete)"' :
      quayPavers ? 'fill="url(#quay-concrete)"' : workingApron ? 'fill="#ece7d5" fill-opacity=".24"' : `fill="${colors.bay}" stroke="#788e82" stroke-width=".075"`,
    "cargo-staging": quayPavers ? 'fill="url(#quay-concrete)"' : 'fill="none"',
    "service-clearance": quayPavers ? 'fill="url(#quay-concrete)"' : 'fill="none"',
    "gathering-court": region.pattern?.kind === "court-joints" ? `fill="url(#${region.id}-joints)"` : 'fill="#e7d9c3"',
    "seating-terrace": region.pattern?.kind === "walk-pavers" ? `fill="url(#${region.id}-pavers)"` : 'fill="#d8c8ae"',
    "staff-walk": region.pattern ? `fill="url(#${region.id}-pavers)" stroke="#a39e8d" stroke-width=".05"` : 'fill="#e2ded3"',
    "garden-path": 'fill="#ede0ca" stroke="#bdaf97" stroke-width=".07"',
    "lawn": 'fill="url(#lawn)" stroke="#769d57" stroke-width=".065"',
    "timber-deck": `fill="url(#${region.id}-timber)" stroke="#986744" stroke-width=".065"`,
  };
  const floor = polygon(region.polygon, `data-role="${region.role}" ${appearance[region.role]}`);
  if (!region.drainLine) return floor;
  const drain = line(region.drainLine, 'stroke="#687570" stroke-width=".18" stroke-linejoin="round"') +
    line(region.drainLine, 'stroke="#c8c9ba" stroke-width=".12" stroke-dasharray=".045 .14" stroke-linejoin="round"');
  return floor + `<g data-role="channel-drain">${drain}</g>`;
}

function plotPatterns(plots) {
  const surfaces = new Set(plots.map(region => region.pattern.surface));
  const tiles = [...surfaces].map(surface => {
    const stone = surface === "stone-inlay";
    return `<pattern id="plot-${surface}" patternUnits="userSpaceOnUse" viewBox="0 0 2 2">
      <rect width="2" height="2" fill="${stone ? "#c4bdae" : "#cecec4"}"/>
      <path d="M0 0h2v1H0Z" fill="${stone ? "#dad3be" : "#dddbd1"}"/>
      <path d="M0 0h2M0 1h2M0 2h2M1 0v1M0 1v1M2 1v1" stroke="${stone ? "#968c77" : "#828c83"}" stroke-width=".043" fill="none"/>
    </pattern>`;
  }).join("");
  return tiles + plots.map(({id,pattern}) => {
    const [x,y] = pattern.origin, [w,h] = pattern.panel;
    return `<pattern id="${id}-inlay" href="#plot-${pattern.surface}" width="${num(w)}" height="${num(2*h)}" patternTransform="translate(${num(x)} ${num(-y)}) rotate(${num(-pattern.rotationRadians*180/Math.PI)})"/>`;
  }).join("");
}

function programPatterns(regions) {
  const wood = regions.filter(r => r.role === "timber-deck").map(r => pavingPattern(r.pattern, r.id + "-timber")).join("");
  const footways = regions.filter(r => r.pattern?.kind === "walk-pavers").map(({id, pattern}) => {
    const [w,h] = pattern.panel;
    const [ox,oy] = pattern.origin;
    return `<pattern id="${id}-pavers" patternUnits="userSpaceOnUse" width="${w}" height="${2*h}"
      patternTransform="translate(${ox} ${-oy}) rotate(${-pattern.rotationRadians*180/Math.PI})">
      <rect width="${w}" height="${2*h}" fill="#e4e0d6"/>
      <rect x="0" y="0" width="${w}" height="${h}" fill="#d6d4c9"/>
      <path d="M0 0H${w} M0 ${h}H${w} M0 ${2*h}H${w} M0 0V${h} M${w} 0V${h} M${w/2} ${h}V${2*h}" fill="none" stroke="#adae9e" stroke-width=".032"/>
    </pattern>`;
  }).join("");
  return wood + footways + plotPatterns(regions.filter(r => r.pattern?.kind === "plot-paving")) + regions.filter((region) => region.pattern?.kind === "court-joints")
    .map(({ id, pattern: { panel: [x, y], rotationRadians } }) =>
      `<pattern id="${id}-joints" width="${x}" height="${y}" patternUnits="userSpaceOnUse" patternTransform="rotate(${num(-rotationRadians * 180 / Math.PI)})">
        <rect width="${x}" height="${y}" fill="${colors.court}"/>
        <path d="M${x} 0H0V${y}" fill="none" stroke="#c1b298" stroke-width=".065"/>
      </pattern>`).join("");
}

function drawMarks(marking, workingApron) {
  if (marking.polygon) return polygon(marking.polygon, `data-role="${marking.role}" fill="#fffdf4"`);
  const safetyPaint = marking.role === "apron-hatch" || workingApron && marking.role === "bay-edge";
  const ink = safetyPaint ? safetyYellow : marking.role === "entry-bar" ? "#fffdf4" : colors.paint;
  const style = `data-role="${marking.role}" stroke="${ink}" stroke-width="${marking.width}" stroke-linejoin="round"`;
  return (marking.runs ?? [marking.points]).map(run => line(run,style)).join("");
}

function drawScale(x, y, length, font) {
  return `<g transform="translate(${num(x)} ${num(y)})" stroke="${colors.ink}">
    <path d="M0 0H${length} M0 ${-font * 0.3}V${font * 0.3} M${length} ${-font * 0.3}V${font * 0.3}" fill="none" stroke-width="${font * 0.1}"/>
    <path d="M0 0H${length / 2}" stroke-width="${font * 0.25}"/>
    <text x="0" y="${font * 1.45}" font-size="${font}" stroke="none">0</text>
    <text x="${length}" y="${font * 1.45}" font-size="${font}" stroke="none" text-anchor="end">${length} m</text>
  </g>`;
}

function drawLegend(layout, pattern, x, y, span, font) {
  if (!layout) return "";
  const items = keyByTheme[layout.theme].filter(([label]) => {
    if (label === "Travel lane" || label === "Main walk") return Boolean(layout.route || layout.walks);
    if (label === "Planting") return layout.regions.some(r => r.role === "planting");
    if (label === "Service strip") return layout.regions.some(r => r.role === "service-strip");
    if (label === "Service bay") return layout.route?.court || layout.regions.some(r => r.role === "service-bay");
    return true;
  }).map(([label, color]) => {
    if (label === "Service bay" && layout.route?.court)
      return [layout.parameters.courtMode === "offloading" ? "Unloading apron" : "Truck parking", "#d6d4ca"];
    if (label !== "Stone slabs" && label !== "Concrete slabs") return [label, color];
    if (pattern.baseMaterial === "cast-concrete") return ["Concrete slabs", colors.lightConcrete];
    const finishLabel = {asphalt:"Asphalt", clay:"Clay herringbone", granite:"Granite setts", "quay-stripe":"Quay pavers"}[pattern.surfaceMaterial] ?? {
      "staggered-saw-cut": "Staggered paving",
      "concrete-bands": "Concrete bands",
    }[pattern.kind] ?? label;
    return [finishLabel, pattern.palette[0]];
  });
  if (pattern.fields?.length) items.push(["Quay pavers", pattern.palette[0]]);
  if (layout.regions.some(r => r.role === "lawn")) items.push(["Lawn", "#8eb965"]);
  if (layout.regions.some(r => r.role === "timber-deck")) items.push(["Timber", "#dab285"]);
  if (pattern.insets.length) items.push(["Flush drain", pattern.insets[0].fill]);
  const cell = span / items.length;
  font = Math.min(font, cell / 11.5);
  const samples = {
    "Quay pavers": '<g transform="scale(.15)"><rect width="6.67" height="6.67" fill="url(#finish-quay-stripe)"/></g>',
    "Main walk": `<path d="M.22 0V1M.71 0V1" stroke="${colors.walkBand}" stroke-width=".20"/>`,
    "Stone slabs": '<path d="M.43 0V1M0 .55H1" stroke="#bcb9ae" stroke-width=".045"/>',
    "Concrete slabs": '<path d="M.46 0V1M0 .5H1" stroke="#bcb9ae" stroke-width=".045"/>',
    "Staggered paving": `<rect width=".7" height=".5" x=".3" fill="${pattern.palette[1]}"/><path d="M0 .5H1 M.3 0V.5 M.65 .5V1" stroke="${pattern.joint.color}" stroke-width=".04"/>`,
    "Concrete bands": `<rect width="1" height=".38" y=".34" fill="${pattern.palette[1]}"/><path d="M.4 0V1" stroke="${pattern.joint.color}" stroke-width=".04"/>`,
    "Flush drain": `<path d="M.28 .22l.12 .56M.49 .22l.12 .56M.7 .22l.12 .56" stroke="${pattern.insets[0]?.bars.color}" stroke-width=".085"/>`,
    "Travel lane": `<path d="M0 .15H1M0 .85H1" stroke="${colors.lanePaint}" stroke-width=".085"/>`,
    "Service bay": `<path d="M.13 .18V.85H.86V.18" fill="none" stroke="${colors.paint}" stroke-width=".08"/>`,
    "Planting": '<circle cx=".34" cy=".4" r=".19" fill="#abb983"/><path d="M.72 .6l-.05 -.16m.05 .16l.12 -.1m-.12 .1l-.14 -.04" stroke="#788755" stroke-width=".05"/>',
  };
  return items.map(([label, color], i) =>
    `<g transform="translate(${num(x + cell * i)} ${num(y)})">
      <g transform="translate(0 ${num(-font * .85)}) scale(${num(font * .94)})">
        <rect width="1" height="1" fill="${color}"/>${samples[label] ?? ""}
        <rect width="1" height="1" fill="none" stroke="${colors.ink}" stroke-width=".055"/>
      </g>
      <text x="${font * 1.38}" y="0" font-size="${font}">${label}</text>
    </g>`).join("");
}

export function renderBlueprint({ name, boundary, entrances, layout }) {
  const { min: [minX], max: [, maxY], width, height } = bounds(boundary);
  const longest = Math.max(width, height);
  const margin = longest * 0.09;
  const font = longest * 0.021;
  const siteWidth = Math.max(width, longest * 0.87);
  const siteHeight = Math.max(height, longest * 0.52);
  const left = minX - (siteWidth - width) / 2 - margin;
  const top = -maxY - (siteHeight - height) / 2 - margin;
  const spanX = siteWidth + 2 * margin;
  const spanY = siteHeight + 2.3 * margin;
  const floor = top + spanY;
  const legendY = floor - font * 1.75;
  const scale = [1, 2, 5, 10, 20, 25, 50].filter((n) => n <= longest / 6).at(-1) ?? 1;
  const major = 4;
  const paving = layout && blueprintPaving(layout.regions[0].pattern);
  const insets = floorInsetDrawing(paving);
  const decals = layout?.decals ?? [];
  const treatment = layout?.route?.treatment;
  const workingApron = treatment?.workingApron ?? ["apron-concrete","terminal-concrete"].includes(treatment?.surface);
  const quayPavers = paving?.surfaceMaterial === "quay-stripe";
  const castConcrete = paving?.baseMaterial === "cast-concrete";
  const ground = castConcrete ? 'url(#cast-concrete)' : layout ? 'url(#paving)' : "#e9ede0";
  const anchor = (position, i) => {
    if (!position) return "";
    const [x, y] = position;
    const r = longest * 0.0165;
    return `<g data-entrance="${entranceLabel(i)}" transform="translate(${num(x)} ${num(-y)})">
      <circle r="${r * 1.21}" fill="${colors.paper}"/><circle r="${r}" fill="${colors.entrance}"/>
      <text y=".035em" text-anchor="middle" dominant-baseline="central" fill="#fffaf0" font-weight="700" font-size="${1.12 * r}">${entranceLabel(i)}</text>
    </g>`;
  };
  const perimeter = edges(boundary);
  const perimeterLines = layout?.perimeter?.runs.map(run => line(run, "")).join("");
  const forms = layout?.regions.slice(1) ?? [];
  const court = forms.find(r => r.id === layout?.route?.court);
  const raised = new Set(["service-bay", "planting", "truck-parking", "offloading-apron"]);
  const groundRooms = forms.filter((region) => !raised.has(region.role));
  const raisedRooms = forms.filter((region) => raised.has(region.role));
  return `<svg id="blueprint" data-theme="${layout?.theme ?? ""}" xmlns="http://www.w3.org/2000/svg" width="${num(spanX * pixelsPerMeter)}" height="${num(spanY * pixelsPerMeter)}" viewBox="${[left, top, spanX, spanY].map(num).join(" ")}" role="img" aria-labelledby="drawing-title drawing-description" font-family="Arial, sans-serif" fill="${colors.ink}">
    <title id="drawing-title">${escapeText(name)} · Site blueprint</title>
    <desc id="drawing-description">Site outline and layout in plan view.</desc>
    <defs>
      <clipPath id="site-clip">${polygon(boundary, "")}</clipPath>
      <clipPath id="outside-site"><path clip-rule="evenodd" d="M${left} ${top}h${spanX}v${spanY}h${-spanX}Z M${points(boundary)}Z"/></clipPath>
      <pattern id="sheet-grid" width="${major}" height="${major}" patternUnits="userSpaceOnUse">
        <path d="M${major} 0H0V${major}" fill="none" stroke="${colors.grid}" stroke-width=".07"/>
      </pattern>
      <pattern id="lawn" width="3.6" height="1.8" patternUnits="userSpaceOnUse">
        <rect width="3.6" height="1.8" fill="#98bf70"/><rect width="1.8" height="1.8" fill="#92b969"/>
        <path d="M.4 .5l.04 -.15m-.04 .15l-.09 -.12M1.4 1.5l.03 -.12M2.6 .94l.1 -.13m-.1 .13l-.04 -.12" stroke="#789e57" stroke-width=".04"/>
      </pattern>
      <pattern id="plant" width="1.16" height="1.16" patternUnits="userSpaceOnUse">
        <rect width="1.16" height="1.16" fill="${colors.bed}"/>
        <path d="M.14 .31l.045 .025m.31 .66l.025 -.06m.33 -.32l.05 -.025m-.58 -.35l.03 -.04m.58 .09l.015 .015" stroke="#85956a" stroke-width=".068" stroke-linecap="round"/>
        <path d="M.36 .53l.03 -.02m.57 .46l.045 -.025m-.15 -.83l.02 .03" stroke="#687a51" stroke-width=".038" stroke-linecap="round"/>
      </pattern>
      ${floorFinishDefinitions([paving?.surfaceMaterial, layout?.theme === "industrial-yard" && "asphalt"])}${paving ? pavingPattern(paving) : ""}
      ${castConcrete || forms.some(r => r.workPad) ? `<pattern id="cast-concrete" width="6" height="4" patternUnits="userSpaceOnUse"
        patternTransform="translate(${point(paving.origin)}) rotate(${num(-paving.rotationRadians * 180 / Math.PI)})">
        <rect width="6" height="4" fill="${colors.lightConcrete}"/><path d="M0 4V0H6M6 0V4H0" fill="none" stroke="#b8b6aa" stroke-width=".035"/></pattern>` : ""}
      ${forms.filter(r=>r.surface?.asset==="cast-concrete").map(({id,surface}) => `<pattern id="${id}-concrete" href="#cast-concrete" patternTransform="translate(${point(surface.origin)}) rotate(${num(-surface.rotationRadians*180/Math.PI)})"/>`).join("")}
      ${quayPavers ? `<pattern id="quay-concrete" width="4" height="3" patternUnits="userSpaceOnUse"><rect width="4" height="3" fill="#ccc9c0"/><path d="M0 3V0H4" fill="none" stroke="#a7a69f" stroke-width=".035"/></pattern>` : ""}
      ${insets.definitions}${decalDefinitions(decals)}${truckDefinitions(layout?.props ?? [])}
      ${court ? `<pattern id="truck-court-slabs" patternUnits="userSpaceOnUse" width="${court.surface.panel[0]}" height="${court.surface.panel[1]}" viewBox="0 0 4 4"
        patternTransform="translate(${point(court.surface.origin)}) rotate(${num(-court.surface.rotationRadians*180/Math.PI)})">
        <rect width="4" height="4" fill="#d6d4ca"/><path d="M0 4V0H4M4 0V4H0" stroke="#969993" stroke-width=".04" fill="none"/>
      </pattern>` : ""}
      ${programPatterns(forms)}
    </defs>
    <rect x="${left}" y="${top}" width="${spanX}" height="${spanY}" fill="${colors.paper}"/>
    <rect x="${left}" y="${top}" width="${spanX}" height="${spanY}" fill="url(#sheet-grid)" opacity=".29"/>
    ${polygon(boundary, `data-role="paving" fill="${ground}"`)}
    <g clip-path="url(#site-clip)">${(paving?.fields ?? []).map(f => polygon(f.polygon, 'data-role="pedestrian-forecourt" fill="url(#paving)"')).join("")}${insets.placements}${groundRooms.map(r => drawRegion(r, perimeter, workingApron, quayPavers)).join("")}${layout?.route ? drawRoute(layout.route, workingApron) : ""}${raisedRooms.map(r => drawRegion(r, perimeter, workingApron, quayPavers)).join("")}
      ${decals.map(drawDecal).join("")}${layout?.markings.map(m => drawMarks(m, workingApron)).join("") ?? ""}${layout?.props.map(drawProp).join("") ?? ""}
    </g>
    ${layout?.perimeter ? `<g data-role="boundary" stroke-linejoin="miter">
      <g clip-path="url(#site-clip)" stroke="#879480" stroke-width="${num(layout.perimeter.width * 2)}">${perimeterLines}</g>
      <g clip-path="url(#outside-site)" stroke="${colors.boundary}" stroke-width="${num(longest * .010)}">${perimeterLines}</g>
    </g>` : polygon(boundary, `data-role="boundary" fill="none" stroke="${colors.boundary}" stroke-width=".22" stroke-linejoin="round"`)}
    ${entrances.map(anchor).join("")}
    <g data-sheet-key="">${drawScale(left + margin * 0.46, top + margin * 0.5, scale, font * 0.85)}
    <g transform="translate(${num(left + spanX - margin * 0.59)} ${num(top + margin * 0.58)})">
      <path d="M0 ${-font * 0.63}L${font * 0.39} ${font * 0.57} 0 ${font * 0.31} ${-font * 0.39} ${font * 0.57}Z"/>
      <text y="${font * 1.65}" font-size="${font * 0.8}" text-anchor="middle">+Y</text>
    </g>
    ${drawLegend(layout, paving, left + margin * 0.59, legendY, spanX - margin * 1.18, font)}</g>
  </svg>`;
}

export function blueprintMetrics({ boundary, layout }) {
  const { width, height } = bounds(boundary);
  return {
    width, height, area: area(boundary),
    route: layout?.route ? polyline(layout.route.centerline).length :
      layout?.walks?.reduce((sum, walk) => sum + polyline(walk).length, 0) ?? null,
    props: layout?.props.length ?? null,
  };
}
