// Dimensions are metres. Macro panels contain whole repeats even after the
// site course solver shifts or rotates the paving frame.
import type { Point } from "./geometry.ts";
type Finish = { panel: Point; repeat: number; repeatHeight?: number; palette: string[]; joint: {color: string; width: number} };
export const floorFinishes: Record<string, Finish> = {
  "quay-stripe": {
    panel: [6, 2], repeat: 12, repeatHeight: 4,
    palette: ["#dfdcd5", "#a3a6a5", "#bdbab5"], joint: { color: "#a5a39c", width: .018 },
  },
  asphalt: {
    panel: [6, 3], repeat: 1,
    palette: ["#656a6b", "#606567", "#696e6e"], joint: { color: "#444a4c", width: .035 },
  },
  clay: {
    panel: [2, 1], repeat: .5,
    palette: ["#bc9180", "#ac7f6e", "#c39c87"], joint: { color: "#987868", width: .012 },
  },
  granite: {
    panel: [2, 1], repeat: .5,
    palette: ["#9ba19e", "#909797", "#a9aba1"], joint: { color: "#77817f", width: .014 },
  },
};

// Separate aggregate flecks and binder pinholes share one repeat. The
// placement's longer paving passes supply the colour shifts and cold joints.
function asphalt() {
  return '<path d="m.07 .15 .028 -.008 .014 .014 -.032 .012z m.24 .57 .018 -.015 .029 .012 -.021 .016z m.44 -.36 .022 -.008 .009 .019 -.026 .003z m.08 .44 .018 -.009 .017 .009 -.02 .012z m-.71 .08 .025 -.007 .008 .013 -.024 .012z" fill="#deded2" fill-opacity=".53"/>' +
    '<path d="m.19 .46 .038 .009 m.23 -.36 .025 .013 m.17 .55 .031 -.014 m.27 -.45 .023 .009 m-.58 .65 .024 -.009" fill="none" stroke="#343f41" stroke-opacity=".6" stroke-width=".016" stroke-linecap="round"/>';
}

const tints = ['fill="none"', 'fill="#faf1da" fill-opacity=".18"', 'fill="#73594f" fill-opacity=".18"'];
const rounded = (n: number) => Number(n.toFixed(4));

// At lattice phase 0 a brick extends to the right, and at phase 2 it extends
// down. The two dominoes cover all four phases, including across tile edges.
function herringbone() {
  const courses: string[][] = [[], [], []];
  for (let y = -1; y < 4; y++) {
    for (let x = -1; x < 4; x++) {
      const phase = (x + y + 4) % 4;
      if (phase === 1 || phase === 3) continue;
      const length = phase === 0 ? .25 : .125;
      const width = phase === 0 ? .125 : .25;
      const tone = ((x + 4) % 4 + 2 * ((y + 4) % 4)) % 3;
      courses[tone].push(`M${x * .125} ${y * .125}h${length}v${width}h-${length}z`);
    }
  }
  return courses.map((paths, tone) => `<path d="${paths.join(" ")}" ${tints[tone]} stroke="#84695b" stroke-width=".008" stroke-linejoin="round"/>`).join("");
}

// Four staggered courses of split-faced, slightly bevelled granite setts.
// Subpath corners are deliberately softened at their actual millimetre scale.
function graniteSetts() {
  const courses: string[][] = [[], [], []];
  for (let row = 0; row < 4; row++) {
    for (let col = -1; col < 2; col++) {
      const x = col * .25 + (row % 2) * .125;
      const y = row * .125;
      const tone = ((col + 2) % 2 + row) % 3;
      courses[tone].push(`M${rounded(x + .013)} ${rounded(y + .003)}h.224l.010 .009v.099l-.012 .011h-.224l-.008 -.011v-.098z`);
    }
  }
  return courses.map((paths, tone) => `<path d="${paths.join(" ")}" ${tints[tone]} stroke="#677271" stroke-width=".009" stroke-linejoin="round"/>`).join("");
}

function quayStripes() {
  // Each course is twelve metres long. The light and dark runs advance by
  // one paver each row while the head joints stay staggered and orthogonal.
  const lengths = [
    [1.6, 1.2, 1.8, 1.4, 2, 1.2, 1.6, 1.2], [1.2, 2.4, 1, 1.6, 1.4, 1.8, 1, 1.6],
    [2, 1.2, 1.6, 2, 1.4, 1.2, 1.4, 1.2], [1.4, 1.2, 2, 1.2, 1.6, 1.6, 1.8, 1.2],
  ];
  const shades = ["#dfdcd7", "#d7d3cf", "#cac8c5", "#bcbbba", "#b0b1b1", "#a5a6a7"];
  const slabs: string[][] = shades.map(() => []);
  const faceGlaze: string[][] = [[], []], bevel: string[] = [];
  for (let row = 0; row < 8; row++) {
    let start = -[0, .8, .4, 1.2, .8, .4, 1.2, 0][row];
    const course = lengths[row % lengths.length];
    for (let i = 0; start < 12 - .001; i++) {
      const width = course[i % course.length];
      const period = rounded((12 + start + width / 2 + row * 1.5) % 6) * Math.PI / 3;
      const shade = Math.round((1 + Math.cos(period)) * 2.5);
      const face = `M${rounded(start)} ${row * .5}h${width}v.5h-${width}z`;
      slabs[shade].push(face);
      const variation = (row * 7 + (i % course.length) * 11) % 5;
      if (variation < 2) faceGlaze[variation].push(face);
      bevel.push(`M${rounded(start+.018)} ${rounded(row*.5+.032)}h${rounded(width-.036)}`);
      start += width;
    }
  }
  return '<rect width="12" height="4" fill="#bcbcb8"/>' + slabs.map((group,i) =>
    `<path d="${group.join("")}" fill="${shades[i]}" stroke="#949390" stroke-width=".019"/>`).join("") +
    `<path d="${faceGlaze[0].join("")}" fill="white" opacity=".057"/><path d="${faceGlaze[1].join("")}" fill="#514846" opacity=".035"/><path d="${bevel.join("")}" fill="none" stroke="#efebe4" stroke-opacity=".55" stroke-width=".014"/>`;
}

const motif: Record<string,string> = { asphalt: asphalt(), clay: herringbone(), granite: graniteSetts(), "quay-stripe": quayStripes() };

export function floorFinishDefinitions(materials: Iterable<string>) {
  return [...new Set(materials)].filter(id => Object.hasOwn(motif, id)).map(id => {
    const { repeat, repeatHeight = repeat } = floorFinishes[id];
    return `<pattern id="finish-${id}" patternUnits="userSpaceOnUse" width="${repeat}" height="${repeatHeight}">${motif[id]}</pattern>`;
  }).join("");
}

export function floorFinishOverlay(pattern: {surfaceMaterial?: string}, width: number, height: number) {
  const id = pattern.surfaceMaterial;
  return id && Object.hasOwn(motif, id) ? `<rect width="${width}" height="${height}" fill="url(#finish-${id})"/>` : "";
}
