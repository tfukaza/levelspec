import type {Point,Edge} from "./geometry.ts";
import { distance, offset } from "./geometry.ts";

// Budget the chord error at the outer curb, where the curve is widest.
export function arcSegments(turn: number, radius: number, width: number) {
  const maxStep = Math.min(Math.PI / 90, 2 * Math.acos(Math.max(-1, 1 - .002 / (radius + width / 2))));
  return Math.ceil(Math.abs(turn) / maxStep);
}

// Two equal and opposite circular turns make a tangent lane change. On the
// service jog a transverse straight separates two quarter circles.
function sideStep(run: number, rise: number, angle: number, radius: number, width: number) {
  const arcX = radius * Math.sin(angle);
  const arcY = radius * (1 - Math.cos(angle));
  const steps = arcSegments(angle, radius, width);
  const arc = Array.from({ length: steps + 1 }, (_, i) => {
    const t = angle * i / steps;
    return [radius * Math.sin(t), radius * (1 - Math.cos(t))];
  });
  const second = arc.toReversed().map(([x, y]) => [run - x, rise - y]);
  if (Math.hypot(run - 2 * arcX, rise - 2 * arcY) < 1e-7) second.shift();
  return [...arc, ...second];
}

function excursion(span: number, width: number, style: string, depthScale: number, compact: boolean) {
  let run, rise, turn, radius;
  if (style === "sweep") {
    run = span * .43;
    rise = Math.min(width * 2.3, run * .44) * depthScale;
    radius = (run * run + rise * rise) / (4 * rise);
    if (rise < width * .32 || radius < width * .8) return;
    turn = 2 * Math.atan2(rise, run);
  } else {
    // A clipped 45-degree return preserves an inside radius on tight quay
    // frontages that cannot fit two square returns before a bridge throat.
    turn = compact ? Math.PI / 4 : Math.PI / 2;
    const leg = Math.max(width * (compact ? .27 : .2), Math.min(width * 1.5, span * .13) * depthScale);
    const frontage = width * (compact ? .39 : .65);
    radius = Math.min(width * (.74 + .38 * depthScale),
      (span - frontage - 2 * leg * Math.cos(turn)) / (4 * Math.sin(turn)));
    if (radius < width * .69) return;
    run = 2 * radius * Math.sin(turn) + leg * Math.cos(turn);
    rise = 2 * radius * (1 - Math.cos(turn)) + leg * Math.sin(turn);
  }
  const step = sideStep(run, rise, turn, radius, width);
  return [...step, ...step.toReversed().map(([x, y]) => [span - x, y])];
}

// A setback keeps new arcs tangent to the original straight leads. Try the
// whole leg first, then shorter windows so a wide court can still bend beside
// an entrance that narrows into a bridge or a connector.
export function* roadExcursions(direct: Point[], width: number, style: string, compact: boolean = false) {
  const legs = direct.slice(1).map((p, i) => ({ i, length: distance(direct[i], p) }))
    .filter(({ length }) => length > width * 2.5).sort((a, b) => b.length - a.length);
  for (const { i, length } of legs) {
    const a = direct[i], b = direct[i + 1];
    const heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const lead = i === 0 ? width * .55 : .25;
    const tail = i + 2 === direct.length ? width * .55 : .25;
    const available = length - lead - tail;
    for (const fraction of [1, .72, .62, .55, .5, .47, .4]) {
      const span = available * fraction;
      for (const scale of style === "sweep" ? [1, .72] : [1, .55, 0]) {
        const profile = excursion(span, width, style, scale, compact);
        if (!profile) continue;
        for (const position of fraction === 1 ? [0] : [0, 1, .5]) {
          const start = lead + (available - span) * position;
          for (const side of [1, -1]) {
            const curve = profile.map(([x, y]) => offset(a, heading, start + x, side * y));
            yield { centerline: [...direct.slice(0, i + 1), ...curve, ...direct.slice(i + 1)], curve };
          }
        }
      }
    }
  }
}

// When two parallel gate leads already form a U, move the working frontage
// as a whole. An additional switchback in that straight would interrupt it.
export function* shiftedFrontages(path: Point[], width: number) {
  if (path.length !== 4) return;
  const [a, first, last, b] = path;
  const heading = Math.atan2(first[1] - a[1], first[0] - a[0]);
  const along = [Math.cos(heading), Math.sin(heading)];
  const dot = (p: Point, q: Point) => (q[0] - p[0]) * along[0] + (q[1] - p[1]) * along[1];
  if (Math.abs(dot(first, last)) > 1e-6 || dot(b, last) < distance(b, last) - 1e-6) return;
  for (const depth of [1.25, .95, .75]) {
    for (const direction of [-1, 1]) {
      const shift = direction * depth * width;
      if (Math.min(distance(a, first), distance(b, last)) + shift < width * 2) continue;
      yield [a, offset(first, heading, shift, 0), offset(last, heading, shift, 0), b];
    }
  }
}
