import { distance } from "./geometry.ts";
import { truckSymbolId } from "./truck-symbols.mjs";

const n = (v) => Number(v.toFixed(4));
const polar = (angle, r) => [n(Math.cos(angle) * r), n(Math.sin(angle) * r)].join(" ");

function canopy(prop, variant) {
  const count = 29 + (variant % 7);
  const radius = (a) => 0.45 + 0.021 * Math.cos(3 * a + variant) + 0.014 * Math.sin(7 * a);
  const step = (Math.PI * 2) / count;
  let contour = "M" + polar(0, radius(0));
  for (let j = 0; j < count; j++) {
    const a = j * step;
    contour += "Q" + polar(a + step / 2, radius(a) + 0.05) + " " + polar(a + step, radius(a + step));
  }
  const ticks = Array.from({ length: 15 }, (_, i) => {
    const a = i * 2.4 + variant;
    const r = 0.16 + 0.25 * (((i * 7) % 15) / 15);
    return "M" + polar(a, r) + "q.009 -.015 .022 -.009";
  }).join("");
  const branches = prop.crownForm === "radial" ? Array.from({length:8}, (_,i) => {
    const a=i*Math.PI/4 + Math.sin(i*2.4+variant)*.16;
    return "M"+polar(a,.025)+"Q"+polar(a+.08,.25)+" "+polar(a,radius(a)*.98);
  }).join("") : "";
  const tone = (
    prop.canopy === "light" ? ["#ccd882", "#adcb74", "#c7d880"] : ["#739f67", "#8db66b", "#63966c"]
  )[variant % 3];
  return `<path d="${contour}Z" transform="translate(.055 .075)" fill="#263e2c" stroke="none" opacity=".21"/>
    <path d="${contour}Z" fill="${tone}" stroke="#3b5033" stroke-width=".014"/>
    <path d="${branches}" stroke="#69794c" stroke-width=".009" fill="none"/>
    <path d="${ticks}" fill="none" stroke="#778259" stroke-width=".006"/>
    <circle r=".016" fill="#586c48" stroke="none"/>`;
}

function grasses(variant) {
  const blades = [],
    ribs = [];
  const count = 21 + (variant % 5);
  for (let i = 0; i < count; i++) {
    const a = i * 2.399963 + variant;
    const r = 0.32 + (0.17 * ((i * 9 + variant) % count)) / (count - 1);
    const leaf = `M${polar(a - 0.42, 0.045)} Q${polar(a + 0.13, r * 0.66)} ${polar(a, r)} Q${polar(a + 0.34, r * 0.47)} 0 0Z`;
    blades.push(`<path d="${leaf}" fill="${i % 3 === 0 ? "#a7b06b" : "#c3c789"}"/>`);
    ribs.push("M" + polar(a, 0.055) + "Q" + polar(a + 0.23, r * 0.47) + " " + polar(a, r * 0.93));
  }
  return `<g stroke="#53683f" stroke-width=".011">${blades.join("")}</g><path d="${ribs.join("")}" fill="none" stroke="#76834d" stroke-width=".007"/><circle r=".028" fill="#75804b" stroke="none"/>`;
}

function shrub(variant) {
  const leaves = Array.from({ length: 16 }, (_, i) => {
    const a = i * 2.4 + variant;
    const r = 0.32 * Math.sqrt(i / 15);
    const radius = 0.123 + (i % 4) * 0.014;
    const x = n(Math.cos(a) * r),
      y = n(Math.sin(a) * r);
    const fill = ["#95a568", "#aab57a", "#b7bf84"][(i + variant) % 3];
    return `<circle cx="${x}" cy="${y}" r="${n(radius)}" fill="${fill}" stroke="#53683e" stroke-width=".017"/>`;
  });
  return leaves.join("");
}

// Equipment uses isotropic drawing units. The short side is 100, so round fans,
// valve wheels and handwheels stay round on both compact and elongated skids.
function plate(x, y, w, h, fill, radius = 0) {
  return `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${radius}" fill="${fill}"/>`;
}
function disc(x, y, r, fill) {
  return `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${fill}"/>`;
}
function linework(d, stroke = "#485449", weight = 0.65) {
  return `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${weight}"/>`;
}
function fasteners(xs, ys, r = 1.45) {
  return `<g stroke="none">${xs.flatMap((x) => ys.map((y) => disc(x, y, r, "#48534a"))).join("")}</g>`;
}

function fan(x, radius) {
  const blades = Array.from(
    { length: 7 },
    (_, i) =>
      `<path transform="rotate(${n((i * 360) / 7)})" d="M-.13 -.09Q-.54 -.21 -.76 -.54Q-.59 -.79 -.35 -.85Q-.43 -.41 .08 -.14Z" fill="#929e98" stroke="none"/>`,
  ).join("");
  const spokes = Array.from(
    { length: 4 },
    (_, i) =>
      `<path transform="rotate(${i * 45})" d="M-.95 0H.95 M-.94 .033H.94" stroke="#aeb5ab" stroke-width=".55"/>`,
  ).join("");
  return `<g transform="translate(${n(x)} 0) scale(${n(radius)})">
    ${disc(0, 0, 1, "#a0a99c")}${disc(0, 0, 0.94, "#43514f")}${blades}
    <g stroke="#a3ada3" stroke-width=".45">${[0.49, 0.72, 0.85].map((r) => disc(0, 0, r, "none")).join("")}</g>
    ${spokes}${disc(0, 0, 0.165, "#c4c4af")}${disc(0, 0, 0.055, "#75817b")}</g>`;
}

function coolingUnit(l) {
  const side = l / 2,
    twins = l >= 142;
  const r = Math.min(32, l * (twins ? 0.205 : 0.36));
  const fins = Array.from({ length: Math.floor(l / 5) }, (_, i) => {
    const x = -(l - 15) / 2 + (i * (l - 15)) / (Math.floor(l / 5) - 1);
    return `M${n(x)} -42v6M${n(x)} 36v6`;
  }).join("");
  return (
    plate(-side + 2, -48, l - 4, 96, "#6d7a76", 2) +
    plate(-side + 4, -44, l - 8, 88, "#8ca1a6", 2) +
    plate(-side + 6, -43, l - 12, 8, "#465452") +
    plate(-side + 6, 35, l - 12, 8, "#465452") +
    linework(fins, "#c1c6b8", 0.55) +
    linework(
      `M0 -34V-27 M0 27V34 M${n(-side + 7)} -32H${n(side - 7)} M${n(-side + 7)} 32H${n(side - 7)}`,
      "#667b7e",
      0.45,
    ) +
    (twins ? fan(-l * 0.235, r) + fan(l * 0.235, r) : fan(0, r)) +
    fasteners([-side + 8, side - 8], [-29, 29])
  );
}

function pumpSkid(l) {
  const side = l / 2;
  let art = plate(-side + 2, -47, l - 4, 94, "#aeb0a2", 2);
  for (const y of [-39, 31]) art += plate(-side + 5, y, l - 10, 8, "#747b6e");
  const header = (x) =>
    plate(x - 3, -37, 6, 74, "#ac7154", 2) +
    [-33, -12, 12, 31].map((y) => plate(x - 4.5, y, 9, 3, "#a29c85")).join("");
  art += header(-l * 0.423) + header(l * 0.423);
  for (const y of [-20, 20]) {
    const motor = l * 0.081,
      bodyW = l * 0.27,
      casing = -l * 0.19;
    const ribs = Array.from(
      { length: 5 },
      (_, i) => `M${n(motor - bodyW * 0.38)} ${y - 6 + i * 3}h${n(bodyW * 0.76)}`,
    ).join("");
    art +=
      plate(-l * 0.423, y - 3.2, l * 0.846, 6.4, "#ae7357") +
      [-0.354, -0.289, 0.286, 0.35].map((t) => plate(l * t - 1.35, y - 5.2, 2.7, 10.4, "#aa9a78")).join("") +
      plate(casing - 9, y - 12, 18, 25, "#788e86", 2) +
      disc(casing, y, 10, "#6a9994") +
      disc(casing, y, 5.8, "#8fafa2") +
      disc(casing, y, 1.65, "#4f6a64") +
      plate(-l * 0.103, y - 4, l * 0.08, 8, "#98a69b", 1) +
      plate(motor - bodyW / 2, y - 10, bodyW, 20, "#6c9c99", 4) +
      linework(ribs, "#425e59", 0.6) +
      plate(motor + bodyW / 2 - 1.1, y - 8, l * 0.035, 16, "#97aaa3", 2) +
      disc(l * 0.311, y - 5.7, 4.7, "#b18766") +
      linework(`M${n(l * 0.311 - 3.2)} ${n(y - 7.3)}l6.4 3.4m-1.6 -5.1l-3.2 6.8`);
  }
  return art + fasteners([-side + 6, side - 6], [-42, 42]);
}

function lathe(l) {
  const left = -l / 2;
  const carriage = l * 0.058,
    guard = left + l * 0.055,
    tail = l * 0.3;
  return (
    plate(left + 2, -40, l - 4, 81, "#a1a596", 2) +
    plate(left + l * 0.03, -31, l * 0.94, 66, "#7b907c", 3) +
    plate(left + l * 0.24, -20, l * 0.54, 39, "#4f5c56") +
    plate(left + l * 0.24, -17, l * 0.53, 5, "#c3c7b4") +
    plate(left + l * 0.24, 9, l * 0.53, 5, "#c3c7b4") +
    plate(left + l * 0.24, 20, l * 0.55, 3.6, "#bcb197") +
    plate(guard, -32, l * 0.2, 64, "#a7b799", 3) +
    plate(guard + 2, -27, l * 0.18, 32, "#bac6a8", 2) +
    plate(guard + l * 0.2, -11, l * 0.067, 22, "#92968b", 1) +
    plate(guard + l * 0.252, -13.4, l * 0.027, 27, "#c0bca9") +
    linework(
      `M${n(guard + l * 0.282)} -7H${n(tail + 1)} M${n(guard + l * 0.282)} -5H${n(tail + 1)}`,
      "#888776",
      0.8,
    ) +
    disc(guard + l * 0.066, 19, 5.5, "#728772") +
    disc(guard + l * 0.154, 16, 3.8, "#d4c5a2") +
    plate(carriage - l * 0.077, -20, l * 0.154, 44, "#afaf95", 2) +
    plate(carriage - l * 0.058, -13, l * 0.105, 20, "#c3bca3") +
    plate(carriage - l * 0.036, -11, l * 0.056, 13, "#707a68") +
    disc(carriage + 3, 1, 2.3, "#c6c6af") +
    disc(carriage + 2, 26, 7, "#788973") +
    disc(carriage + 2, 26, 4, "#bebfa6") +
    plate(tail, -20, l * 0.134, 43, "#a4b799", 2) +
    plate(tail + 1, -15, l * 0.12, 19, "#bcc8a9", 2) +
    plate(tail - l * 0.07, -9, l * 0.074, 7, "#b6b7a6") +
    linework(`M${n(tail + l * 0.134)} -5h${n(l * 0.035)}m0 -8v16`) +
    fasteners([left + 5, l / 2 - 5], [-36, 36])
  );
}

function toolBench(l) {
  const left = -l / 2;
  const holes = Array.from({ length: Math.floor(l / 10) }, (_, i) => left + 8 + i * 9.6);
  const pegStrip = fasteners(holes, [-37, -31], 1.05);
  const sheet = `<g transform="translate(${n(l * 0.26)} -6) rotate(-6)">${plate(-l * 0.12, -11, l * 0.24, 22, "#efe9d0")} ${linework(`M${n(-l * 0.09)} -7h${n(l * 0.15)}m${n(-l * 0.15)} 3h${n(l * 0.11)}m${n(-l * 0.11)} 3h${n(l * 0.14)}`, "#9b9d86", 0.4)}</g>`;
  return (
    plate(left + 2, -45, l - 4, 90, "#777f70", 2) +
    plate(left + 4, -42, l - 8, 60, "#baa384", 1.5) +
    plate(left + 5, -40, l - 10, 12, "#919883") +
    pegStrip +
    sheet +
    `<g transform="translate(${n(-l * 0.13)} -7) rotate(20)">
      <path d="M-4 -13L-1.7 -8H1.7L4 -13Q7 -7 2 -4L2 11Q0 15 -2 11L-2 -4Q-7 -7 -4 -13Z" fill="#ccd0bc" stroke-width=".7"/></g>` +
    plate(left + l * 0.07, -11, l * 0.085, 21, "#7f9190", 1) +
    plate(left + l * 0.05, -13, l * 0.13, 5, "#b4bab0") +
    linework(`M${n(left + l * 0.04)} 2h${n(l * 0.14)} M0 14h${n(l * 0.34)}`, "#5d665b", 0.6) +
    [0, 1]
      .map((i) => {
        const x = left + 5 + (i * (l - 10)) / 2,
          w = (l - 12) / 2;
        return (
          plate(x, 20, w, 22, "#809383", 1) +
          linework(
            `M${n(x)} 31h${n(w)} M${n(x + w * 0.33)} 25h${n(w * 0.34)} M${n(x + w * 0.33)} 36h${n(w * 0.34)}`,
            "#d8d6bc",
            0.75,
          )
        );
      })
      .join("")
  );
}

// A rectangular roof panel with transverse pressed ribs, raised top rails and
// four ISO corner castings. Colors identify finishes without fictitious logos.
function freightContainer(l, prop) {
  const palette = {
    slate: ["#758f9d", "#a8bcc3", "#55717d"],
    oxide: ["#ad7968", "#d1ab96", "#885d53"],
    teal: ["#68948e", "#a3b9a9", "#4d7771"],
  };
  const [enamel, light, dark] = Object.hasOwn(palette, prop.finish) ? palette[prop.finish] : palette.slate;
  const side = l / 2;
  const count = Math.max(6, Math.round((l - 16) / 11));
  let ribs = "",
    highlights = "";
  for (let i = 0; i < count; i++) {
    const x = -side + 11 + (i * (l - 22)) / (count - 1);
    ribs += `M${n(x - 1.2)} -36l1.2 -3h1.5v78H${n(x)}l-1.2 -3Z`;
    highlights += `M${n(x + 1.5)} -37v74`;
  }
  const castings = [-side + 5, side - 5]
    .flatMap((x) =>
      [-44, 44].map(
        (y) => plate(x - 3.3, y - 3, 6.6, 6, "#c2c3b4") + plate(x - 1.4, y - 0.85, 2.8, 1.7, "#465651", 0.5),
      ),
    )
    .join("");
  return (
    plate(-side + 0.8, -49, l - 1.6, 98, dark, 0.7) +
    plate(-side + 4, -43, l - 8, 86, enamel) +
    `<path d="${ribs}" stroke="none" fill="${dark}"/>` +
    linework(highlights, light, 0.5) +
    linework(`M${n(-side + 10)} -45H${n(side - 10)} M${n(-side + 10)} 45H${n(side - 10)}`, light, 0.65) +
    castings
  );
}

function reachStacker(l) {
  const yellow = "#c4aa69",
    dark = "#556267",
    wheel = "#414c4f",
    light = "#c5cec7";
  const left = -l / 2;
  const tires = [];
  for (const [x, axleWidth, tireWidth] of [
    [-0.319, 26, 9],
    [0.055, 29, 14],
  ]) {
    tires.push(plate(l * x - l * 0.027, -axleWidth - 1, l * 0.054, 2 * axleWidth + 2, "#697471", 1));
    for (const side of [-1, 1]) {
      const tireY = side * (axleWidth + tireWidth / 2);
      tires.push(plate(l * x - l * 0.058, tireY - tireWidth / 2, l * 0.116, tireWidth, wheel, 2));
      if (tireWidth > 10)
        tires.push(linework(`M${n(l * x - l * 0.052)} ${n(tireY)}h${n(l * 0.104)}`, "#9ba09a", 0.6));
    }
  }
  const rearHatch = Array.from({ length: 6 }, (_, i) => `M${n(left + l * 0.061 + i * l * 0.016)} -12v24`).join(
    "",
  );
  const spread = l * 0.418;
  const twistlocks = [-42, 42]
    .map((y) => plate(spread - 5, y - 4, 10, 8, "#929c98") + disc(spread, y, 1.6, "#4b595b"))
    .join("");
  return (
    tires.join("") +
    `<path d="M${n(left + l * 0.015)} -17l${n(l * 0.03)} -8H${n(l * 0.105)}l${n(l * 0.055)} 8v34l${n(-l * 0.055)} 8H${n(left + l * 0.045)}l${n(-l * 0.03)} -8Z" fill="${yellow}"/>` +
    plate(left + l * 0.038, -15, l * 0.143, 30, dark, 1.3) +
    linework(rearHatch, light, 0.65) +
    // The offset cab stays visible beside the boom pivot.
    plate(-l * 0.184, 6, l * 0.153, 24, "#5b7780", 2.5) +
    plate(-l * 0.174, 8, l * 0.108, 12, "#b9c4bd", 1.4) +
    linework(`M${n(-l * 0.047)} 9v15 M${n(-l * 0.17)} 26h${n(l * 0.1)}`, light, 0.65) +
    plate(-l * 0.18, -22, l * 0.114, 13, "#b8a46e", 1.5) +
    linework(
      `M${n(-l * 0.168)} -18h${n(l * 0.087)}M${n(-l * 0.168)} -15h${n(l * 0.087)}M${n(l * 0.004)} 14h${n(l * 0.1)} M${n(l * 0.004)} 17h${n(l * 0.1)}`,
      "#7b806a",
      0.65,
    ) +
    plate(-l * 0.195, -8.7, l * 0.4, 17.4, dark, 2) +
    plate(-l * 0.169, -6.2, l * 0.355, 12.4, yellow, 1) +
    plate(l * 0.142, -5, l * 0.2, 10, "#8c9c9a") +
    plate(l * 0.294, -3.4, l * 0.127, 6.8, "#bac3bd") +
    linework(`M${n(-l * 0.09)} -9.5h${n(l * 0.23)} M${n(-l * 0.09)} 9.5h${n(l * 0.23)}`, "#65716c", 0.85) +
    disc(-l * 0.14, 0, 4, "#969c88") +
    plate(spread - 2.8, -47, 5.6, 94, "#5d6d6d", 0.6) +
    plate(spread - 4.3, -21, 8.6, 42, "#8a9993") +
    plate(spread - 5.7, -9, 11.4, 18, yellow, 1) +
    twistlocks
  );
}

const equipmentDrawings = new Map([
  ["cooling-unit", coolingUnit],
  ["pump-skid", pumpSkid],
  ["lathe", lathe],
  ["tool-bench", toolBench],
  ["freight-container", freightContainer],
  ["reach-stacker", reachStacker],
]);

function furniture(role) {
  if (role === "bike-rack") {
    const hoops = [-.38,-.13,.13,.38].map(x => `M${x-.045} .36V-.25Q${x-.045} -.40 ${x} -.40Q${x+.045} -.40 ${x+.045} -.25V.36`).join("");
    return `<path d="M-.49 .37H.49" fill="none"/><path d="${hoops}" fill="#d4d7c5"/>`;
  }
  if (role === "bench")
    return `<rect x="-.49" y="-.46" width=".98" height=".92" fill="#dfd9ba"/>
    <path d="M-.44 -.25H.44M-.44 0H.44M-.44 .25H.44 M-.40 -.43V.43M.40 -.43V.43" fill="none"/>`;
  if (role === "cafe-table")
    return `<circle r=".295" fill="#f7f2dc"/>
    ${[45, 135, 225, 315].map((a) => `<rect x="-.108" y=".315" width=".215" height=".145" rx=".012" fill="#dfd9bb" transform="rotate(${a})"/>`).join("")}`;
  if (role === "forklift")
    return `<path d="M-.32 -.44H-.16V-.32H-.32ZM.08 -.47H.22V-.32H.08ZM-.32 .44H-.16V.32H-.32ZM.08 .47H.22V.32H.08Z" fill="#586454"/>
    <rect x="-.47" y="-.34" width=".68" height=".68" rx=".09" fill="#c7ac72"/>
    <rect x="-.23" y="-.29" width=".29" height=".58" fill="#7a8873"/><rect x="-.18" y="-.21" width=".19" height=".42" fill="#aeb49a"/>
    <path d="M.21 -.36V.36M.23 -.22H.48V-.17H.26M.23 .22H.48V.17H.26" fill="#a7ac94"/>`;
  if (role === "pallets") {
    const boards = [-.36,-.18,0,.18,.36].map(y =>
      plate(-.48,y-.07,.96,.14,"#cbbc97")).join("");
    return plate(-.35,-.475,.11,.95,"#96886e") + plate(.24,-.475,.11,.95,"#96886e") +
      `<g stroke-width=".55">${boards}</g>` + fasteners([-.293,.293],[-.36,0,.36],.018);
  }
  if (role === "cable-reel") {
    const coils = Array.from({ length: 11 }, (_, i) => {
      const x = -.29 + .058 * i;
      return `M${n(x)} -.27l.04 .54`;
    }).join("");
    return plate(-.485,-.42,.97,.84,"#a4b4b3") + plate(-.45,-.365,.90,.73,"#d9deda") +
      plate(-.33,-.29,.66,.58,"#657574") + linework(coils,"#394f51",.58) +
      plate(-.385,-.38,.07,.76,"#8a9f9d") + plate(.315,-.38,.07,.76,"#8a9f9d") +
      fasteners([-.438,.438],[-.32,.32],.018);
  }
  if (role === "utility-cabinet") {
    const vents = [-.23,-.13,-.03].map(y=>`M-.39 ${y}h.24M.15 ${y}h.24`).join("");
    return plate(-.49,-.47,.98,.94,"#7d8e8c",.018) + plate(-.46,-.42,.92,.83,"#aeb8b0",.014) +
      linework("M0 -.405V.395") + linework(vents,"#6d817f",.62) +
      plate(-.09,.10,.035,.1,"#697775") + plate(.06,.10,.035,.1,"#697775") +
      linework("M-.40 -.36h.075M.32 -.36h.075","#ecdfb9",.8);
  }
  const fill = role === "path-light" ? "#efe0ab" : role === "yard-bollard" ? "#d3b976" : "#a9b197";
  return `<circle r=".46" fill="${fill}"/><circle r=".19" fill="#78836e"/>`;
}

export function drawProp(prop) {
  const {
    center: [x, y],
    rotationRadians: angle,
    footprint,
    role,
  } = prop;
  const width = prop.crownDiameter ?? distance(footprint[0], footprint[1]),
    depth = prop.crownDiameter ?? distance(footprint[1], footprint[2]);
  const truck = truckSymbolId(role);
  if (truck) {
    return `<use data-prop="" data-role="${role}" href="#${truck}" x="${n(-width / 2)}" y="${n(-depth / 2)}"
      width="${n(width)}" height="${n(depth)}" transform="translate(${n(x)} ${n(-y)}) rotate(${n(-angle * 180 / Math.PI)})"/>`;
  }
  const equipment = equipmentDrawings.get(role);
  if (equipment) {
    const short = Math.min(width, depth),
      long = Math.max(width, depth);
    const rotation = (-angle * 180) / Math.PI + (width >= depth ? 0 : 90);
    const art = equipment((100 * long) / short, prop).replaceAll(
      /<(rect|circle|path) /g,
      '<$1 vector-effect="non-scaling-stroke" ',
    );
    return `<g data-prop="" data-role="${role}" transform="translate(${n(x)} ${n(-y)}) rotate(${n(rotation)}) scale(${n(short / 100)})" stroke="#46524a" stroke-width=".9" stroke-linejoin="round" stroke-linecap="round">${art}</g>`;
  }
  const variant = Math.abs(Math.round(width * 799 + depth * 463)) % 997;
  const plant =
    role === "tree"
      ? canopy(prop, variant)
      : role === "shrub"
        ? shrub(variant)
        : role === "ornamental-grass"
          ? grasses(variant)
          : null;
  // Keep the furniture's ink weight in drawing units, including under a nonuniform symbol scale.
  const art =
    plant ?? furniture(role).replaceAll(/<(rect|circle|path) /g, '<$1 vector-effect="non-scaling-stroke" ');
  return `<g data-prop="" data-role="${role}" transform="translate(${n(x)} ${n(-y)}) rotate(${n((-angle * 180) / Math.PI)}) scale(${n(width)} ${n(depth)})" stroke="#364938" stroke-width="1.05" stroke-linejoin="round">${art}</g>`;
}
