import { add, bounds, distance, left, project, sampleSegment, scale, unit } from "./geometry.mjs";
import { pointOnPath, stations } from "./furniture-fit.mjs";
import { themes } from "./themes.mjs";
const escape = value => String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]);
const n = value => Number(value.toFixed(3));
const xy = point => point.map(n).join(" ");
const line = path => path.map((point, i) => `${i ? "L" : "M"}${xy(point)}`).join("");
const outline = loops => loops.map(loop => `${line(loop)}Z`).join("");
const rounded = loops => loops.map(loop => loop.corners.map(({ a, b, radius, turn }, i) =>
  `${i ? "L" : "M"}${xy(a)}A${n(radius)} ${n(radius)} 0 0 ${turn > 0 ? 1 : 0} ${xy(b)}`).join("") + "Z").join("");

const styles = `
  .paper{fill:#f4f3ee}.sheet-grid{fill:url(#survey-grid);opacity:.72}
  .floor-outside{fill:url(#outdoors);stroke:#bcbdb3;stroke-width:.04}
  .room.selected .perimeter{stroke:#274f56}.perimeter{fill:none;stroke:#465352;stroke-width:.102;stroke-linejoin:round}
  .room:hover .perimeter{stroke:#315f67}.room-fill{cursor:pointer}
  .divider{fill:none;stroke:#434c4a;stroke-width:.14;stroke-linecap:square}
  .source-edge{fill:none;stroke:#517681;stroke-width:.035;stroke-dasharray:.13 .12;opacity:.82}
  .source-edge.closed{stroke:#a45d49;stroke-width:.054}
  .seam-hit{fill:none;stroke:transparent;stroke-width:.36;cursor:pointer}
  .seam-hit:hover,.seam-hit:focus{stroke:#c48656;stroke-opacity:.46;outline:none}
  .gate{fill:none;stroke:#6b807e;stroke-width:.038}
  .window{fill:none;stroke:#52818d;stroke-width:.15}
  .window-glass{fill:none;stroke:#dbeef1;stroke-width:.082}
  .threshold{fill:none;stroke:#416d67;stroke-width:.036;stroke-dasharray:.08 .07;opacity:.82}
  .clear-path{fill:none;stroke:#81a88d;stroke-opacity:.29;stroke-linecap:round;stroke-linejoin:round}
  .clear-axis{fill:none;stroke:#507a60;stroke-width:.028;stroke-dasharray:.10 .12;opacity:.63}
  .couch{fill:none;stroke:#5e9daa;stroke-linecap:round;stroke-linejoin:round}.couch-edge{stroke:#386772}.couch-top{stroke:#93c1c5}
  .stool{fill:#d6a976;stroke:#97724b;stroke-width:.038}
  .table{fill:#f8f6ee;stroke:#658085;stroke-width:.038}.lounge-table{fill:#fbede3;stroke:#976956}
  .chair{fill:#648e98;stroke:#446573;stroke-width:.03}.lounge-chair{fill:#a86756;stroke:#773f37}
  .chair-blue-glass{fill:#4e6a92;stroke:#344f78}
  .seat-line{fill:none;stroke:#fff9ef;stroke-width:.035;opacity:.7}.display{fill:none;stroke:#98594b}
  .display-front{fill:none;stroke:#c48673;stroke-width:.056}
  .display-detail{fill:none;stroke:#e4b7a5;stroke-width:.032}
  .cobalt-panels{fill:none;stroke:#31598b}
  .meeting-top{fill:#f7fbfd;stroke:#53789a;stroke-width:.045}
  .meeting-spine{fill:#708cb1;stroke:#536d90;stroke-width:.024}
  .media-table{fill:#faf8ef;stroke:#60848d;stroke-width:.04}
  .media-banquette{fill:none;stroke:#487683;stroke-linejoin:round}
  .media-seat{fill:none;stroke:#8fb1b8;stroke-linejoin:round}
  .media-console{fill:none;stroke:#6b8893}
  .media-shelves{fill:none;stroke:#adc0c0;stroke-linejoin:round}
  .media-perch{fill:none;stroke:#647b82;stroke-linejoin:round}
  .media-detail{fill:none;stroke:#e0ecea;stroke-width:.032}
  .crt-mark{fill:#314454;stroke:#d9e4e5;stroke-width:.034}
  .orbit{fill:none;stroke:#4a7784;stroke-width:.028;stroke-dasharray:.14 .09;opacity:.56}
  .cove-halo{fill:none;stroke:#dfb161;stroke-width:.32;opacity:.29}
  .cove{fill:none;stroke:#bd7926;stroke-width:.067;stroke-linecap:round}
  .led-shadow{fill:none;stroke:#52716e;stroke-width:.19;stroke-linecap:round}
  .led-line{fill:none;stroke:#e3f6ec;stroke-width:.092;stroke-linecap:round}
  .marker{fill:#f8f4e9;stroke:#527f85;stroke-width:.043}
  .callout{font:600 .24px 'Segoe UI',sans-serif;fill:#485b59;letter-spacing:.025px}
  .metric{font:500 .21px 'Segoe UI',sans-serif;fill:#4b5a55}
  .scale-rule{fill:none;stroke:#4b5a55;stroke-width:.045}
  .room-floor-meta{opacity:.72}
`;

function angles([x, y]) {
  return n(Math.atan2(y, x) * 180 / Math.PI);
}

function mediaRun(f) {
  const d = line(f.path);
  const measures = stations(f.path), length = measures.at(-1);
  const width = f.width;
  const count = f.screens ?? Math.max(1, Math.round(length / .63));
  const pieces = Array.from({ length: count }, (_, i) => {
    const station = length * (i + .5) / count;
    const at = pointOnPath(f.path, measures, station);
    const tangent = unit(pointOnPath(f.path, measures, Math.max(0, station - .06)),
      pointOnPath(f.path, measures, Math.min(length, station + .06)));
    return f.screens
      ? `<rect class="crt-mark" x="-.18" y="-.12" width=".36" height=".24" rx=".04" transform="translate(${xy(at)}) rotate(${angles(tangent)})"/>`
      : `<path class="media-detail" d="${line([-.40, .40].map(offset => add(at, scale(left(tangent), offset * width))))}"/>`;
  }).join("");
  const style = f.kind === "listening-perch" ? "media-perch" : f.kind;
  const seat = f.kind === "media-banquette" ? `<path class="media-seat" d="${d}" stroke-width="${width - .14}"/>` : "";
  return `<path class="${style}" d="${d}" stroke-width="${width}"/>${seat}${pieces}`;
}

function symbol(f, theme) {
  if (f.path) {
    const d = line(f.path);
    if (f.kind === "cobalt-panels") return `<path class="cobalt-panels" d="${d}" stroke-width="${f.width}"/>`;
    if (f.kind.startsWith("media-") || f.kind === "listening-perch") return mediaRun(f);
    if (f.kind === "display") {
      const normal = left(unit(...f.path));
      const front = line(f.path.map(point => add(point, scale(normal, f.width * .44))));
      const bays = sampleSegment(...f.path, .61).slice(1, -1).map(point =>
        line([-.42, .42].map(offset => add(point, scale(normal, offset * f.width))))).join("");
      return `<path class="display" d="${d}" stroke-width="${f.width}"/><path class="display-front" d="${front}"/><path class="display-detail" d="${bays}"/>`;
    }
    return `<path class="couch couch-edge" d="${d}" stroke-width="${f.width}"/><path class="couch" d="${d}" stroke-width="${f.width - .068}"/><path class="couch couch-top" d="${d}" stroke-width="${f.width - .19}"/>`;
  }
  if (f.tangent) {
    const style = f.kind === "media-table" ? "media-table" : "meeting-top";
    const spine = f.kind === "conference-table"
      ? `<rect class="meeting-spine" x="${-f.length * .39}" y="-.085" width="${f.length * .78}" height=".17" rx=".045"/>` : "";
    return `<g transform="translate(${xy(f.at)}) rotate(${angles(f.tangent)})">
      <rect class="${style}" x="${-f.length / 2}" y="${-f.width / 2}" width="${f.length}" height="${f.width}" rx="${f.kind === "media-table" ? .27 : .10}"/>${spine}</g>`;
  }
  const [x, y] = f.at.map(n);
  if (f.kind === "chair") {
    const style = theme === "graphic-pop" ? "lounge-chair" : theme === "blue-glass" ? "chair-blue-glass" : "";
    return `<g transform="translate(${x} ${y}) rotate(${n(f.facing * 180 / Math.PI)})"><rect class="chair ${style}" x="-.28" y="-.28" width=".54" height=".56" rx=".16"/><path class="seat-line" d="M-.15 -.18Q-.23 0 -.15 .18"/></g>`;
  }
  const kind = f.kind === "stool" ? "stool" : `table ${f.kind}`;
  return `<circle class="${kind}" cx="${x}" cy="${y}" r="${f.radius}"/>`;
}

function gateLine(gate) {
  const tangent = left(gate.inward);
  const ends = [-.5, .5].map(fraction => add(gate.at, scale(tangent, gate.width * fraction)));
  if (gate.kind === "threshold") return `<path class="threshold" d="${line(ends)}"/>`;
  if (gate.kind === "window") {
    const d = line(ends);
    return `<g data-opening="window"><path class="window" d="${d}"/><path class="window-glass" d="${d}"/></g>`;
  }
  const tip = add(ends[0], scale(gate.inward, gate.width * .62));
  return `<path class="gate" d="${line([ends[0], tip])}M${xy(tip)}Q${xy(add(ends[1], scale(gate.inward, gate.width * .62)))} ${xy(ends[1])}"/>`;
}

function windowOnLining(gate, lining) {
  if (gate.kind !== "window" || !lining) return gate;
  for (const loop of lining) {
    const at = add(gate.at, scale(gate.inward, loop.inset));
    const tangent = left(gate.inward);
    const ends = [-1, 1].map(side => add(at, scale(tangent, side * gate.width / 2)));
    const fits = loop.corners.some(({ b }, i) => {
      const a = loop.corners[(i + 1) % loop.corners.length].a;
      return ends.every(point => distance(point, project(point, a, b).point) < .008);
    });
    if (fits) return { ...gate, at };
  }
  return gate;
}

function gateMasks(plan, frame) {
  const area = `x="${frame.min[0] - 2}" y="${frame.min[1] - 2}" width="${frame.width + 4}" height="${frame.height + 4}"`;
  return `<mask id="doors" maskUnits="userSpaceOnUse" ${area}><rect ${area} fill="white"/>${plan.rooms.flatMap(room => room.gates.map(gate => {
    const angle = n(Math.atan2(gate.inward[1], gate.inward[0]) * 180 / Math.PI);
    return `<rect transform="translate(${xy(gate.at)}) rotate(${angle})" x="-.57" y="${-gate.width / 2}" width="1.14" height="${gate.width}" fill="black"/>`;
  })).join("")}</mask>`;
}

export function planSvg(plan, { view = "plan", selected, showSeams = false, clearances = false, editable = new Set() } = {}) {
  const frame = bounds(plan.floors.flatMap(f => f.points));
  const space = Math.min(1.5, Math.max(.75, Math.min(frame.width, frame.height) * .095));
  const origin = [frame.min[0] - space, frame.min[1] - space];
  const total = [frame.width + space * 2, frame.height + space * 2];
  const top = frame.max[1] + space;
  const floorArea = `x="${n(origin[0])}" y="${n(origin[1])}" width="${n(total[0])}" height="${n(total[1])}"`;
  const mask = 'mask="url(#doors)"';
  function roomGraphic(room, i) {
    const path = room.lining ? rounded(room.lining) : outline(room.loops);
    const reception = room.theme === "sculpted-white";
    const theme = themes[room.theme];
    const label = `R${String(i + 1).padStart(2, "0")}`;
    const ceiling = view === "ceiling" ? (room.ceiling.mode === "cove"
      ? `<path class="cove-halo" d="${rounded(room.ceiling.loops)}"/><path class="cove" d="${rounded(room.ceiling.loops)}"/>`
      : room.ceiling.pieces.map(piece => `<path class="led-shadow" d="${line(piece)}"/><path class="led-line" d="${line(piece)}"/>`).join("")) : "";
    const furniture = view === "plan" ? room.furniture.map(f =>
      `<g data-furniture="${f.kind}"><title>${f.kind.replaceAll("-", " ")}</title>${symbol(f, room.theme)}</g>`).join("") : "";
    const reserve = clearances && view === "plan" ? room.approaches.concat(room.routes.filter(route => route.clear)).map(route => {
      const d = line(route.path ?? [route.from, route.to]);
      return `<path class="clear-path" d="${d}" stroke-width="${route.width}"/><path class="clear-axis" d="${d}"/>`;
    }).join("") : "";
    const orbit = room.tableCircle?.radius > 0 && clearances && view === "plan" ?
      `<circle class="orbit" cx="${n(room.tableCircle.center[0])}" cy="${n(room.tableCircle.center[1])}" r="${n(room.tableCircle.radius)}"/>` : "";
    const { min, height } = bounds(room.loops[0]);
    const labelAt = room.loops[0].filter(p => p[1] >= min[1] + height - .01).sort((a,b) => a[0] - b[0])[0];
    return `<g class="room${selected === room.id ? " selected" : ""}" data-room="${room.id}" tabindex="0" role="button" aria-label="${label} ${theme.name}">
      <title>${label} · ${theme.name} · ${n(room.area)} m²</title>
      <path class="room-fill" d="${path}" fill="${theme.floor}" fill-rule="evenodd"/>
      <path class="perimeter" d="${path}" ${mask}/>
      ${reserve}${orbit}${ceiling}${furniture}
      ${plan.rooms.length > 1 ? `<text class="callout room-floor-meta" transform="translate(${xy(add(labelAt, [.55, reception ? -.59 : -.83]))}) scale(1 -1)">${label}</text>` : ""}
    </g>`;
  }
  const seams = showSeams ? plan.seams.map(seam => {
    const path = line([seam.a, seam.b]);
    const label = `${seam.floors.join(" / ")} · ${seam.wall ? "partition" : "open seam"}`;
    return `<path class="source-edge${seam.wall ? " closed" : ""}" d="${path}"/>${editable.has(seam.id) ? `<path class="seam-hit" d="${path}" data-seam="${seam.id}" role="button" tabindex="0" aria-label="${escape(label)}"><title>${escape(label)}</title></path>` : ""}`;
  }).join("") : "";
  const wallPaths = plan.walls.map(wall => `<path class="divider" d="${line(wall.points)}" ${mask}/>`).join("");
  const drawGates = new Map();
  for (const room of plan.rooms) for (const gate of room.gates) {
    if (!drawGates.has(gate.id)) drawGates.set(gate.id, windowOnLining(gate, room.lining));
  }
  const scaleLength = frame.width < 11 ? 2 : frame.width < 32 ? 5 : 10;
  return `<svg id="blueprint" xmlns="http://www.w3.org/2000/svg" viewBox="${n(origin[0])} ${n(-top)} ${n(total[0])} ${n(total[1])}" role="img" aria-label="${view === "ceiling" ? "Reflected ceiling plan" : "Furnished interior plan"}">
    <defs><style>${styles}</style>
      <pattern id="survey-grid" patternUnits="userSpaceOnUse" width=".50" height=".50"><path d="M.5 0H0V.5" fill="none" stroke="#cdcfc4" stroke-width=".025"/></pattern>
      <pattern id="outdoors" patternUnits="userSpaceOnUse" width=".31" height=".31" patternTransform="rotate(40)"><rect width=".31" height=".31" fill="#e9e9e0"/><path d="M0 0V.31" stroke="#c9ccc0" stroke-width=".032"/></pattern>
      ${gateMasks(plan, frame)}
    </defs>
    <g transform="scale(1 -1)">
      <rect class="paper" ${floorArea}/><rect class="sheet-grid" ${floorArea}/>
      ${plan.floors.filter(f => !f.indoors).map(f => `<path class="floor-outside" d="${outline([f.points])}"/>`).join("")}
      ${plan.rooms.map(roomGraphic).join("")}${wallPaths}${[...drawGates.values()].map(gateLine).join("")}${seams}
      <g transform="translate(${xy([frame.min[0] + .24, origin[1] + .29])})">
        <path class="scale-rule" d="M0 .03V.17M0 .10H${scaleLength}M${scaleLength} .03V.17"/>
        <text class="metric" transform="scale(1 -1)" y="-.24">${scaleLength} m</text>
      </g>
    </g>
  </svg>`;
}
