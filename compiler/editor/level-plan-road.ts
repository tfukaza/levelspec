import type { Point } from "./level-plan-source.ts";

export type RoadFinish = {
  gates: [Point, Point];
  centerline: Point[];
  keepClear: Point[];
  width: number;
  left: number;
  right: number;
  curb: number;
  walkGates?: Point[];
};
export type SharedStreet = Pick<RoadFinish, "gates" | "width" | "centerline" | "walkGates">;

const dimensions = {
  width: "path-width",
  left: "sidewalk-left",
  right: "sidewalk-right",
  curb: "curb-height",
} as const;
const defaults = { width: 6, left: 1.8, right: 1.8, curb: 0.1 };
const maximumSamples = 2048;
type PointField = "gates" | "centerline" | "keep-clear";
export type RoadDrawing = "outline" | "gates" | "centerline";

function points(value: string): Point[] | undefined {
  if (!value.trim()) return [];
  const pairs = value.split(/[;\r\n]+/).map(pair => pair.trim()).filter(Boolean)
    .map(pair => pair.split(/\s+/).map(Number));
  if (pairs.length <= maximumSamples && pairs.every(pair => pair.length === 2 && pair.every(Number.isFinite))) return pairs as Point[];
}

function coordinates(points: readonly Point[]): string {
  return points.map(point => point.join(" ")).join("; ");
}

function samePoint(a: Point, b: Point): boolean {
  return a.every((axis, index) => Math.round(axis * 1000) === Math.round(b[index] * 1000));
}

export function writeRoad(road: RoadFinish): string {
  const numeric = Object.entries(dimensions).map(([name, attribute]) => ` ${attribute}="${road[name as keyof typeof dimensions]}"`).join("");
  const line = road.centerline.length ? ` centerline="${coordinates(road.centerline)}"` : "";
  const clear = road.keepClear.length ? ` keep-clear="${coordinates(road.keepClear)}"` : "";
  const walks = road.walkGates?.length ? ` walk-gates="${coordinates(road.walkGates)}"` : "";
  return ` circulation="crossing"${numeric} gates="${coordinates(road.gates)}"${line}${clear}${walks}`;
}

/** A shared alignment can cross ordinary plazas that do not have road-specific sidewalk finishes. */
export function writeSharedStreet(street: SharedStreet): string {
  const walks = street.walkGates?.length ? ` walk-gates="${coordinates(street.walkGates)}"` : "";
  return ` circulation="crossing" gates="${coordinates(street.gates)}" centerline="${coordinates(street.centerline)}" path-width="${street.width}"${walks}`;
}

export function readRoad(element: Element): RoadFinish | undefined {
  if (element.getAttribute("circulation") !== "crossing") return;
  const gates = points(element.getAttribute("gates") ?? "");
  const centerline = points(element.getAttribute("centerline") ?? "");
  const keepClear = points(element.getAttribute("keep-clear") ?? "");
  const walkGates = points(element.getAttribute("walk-gates") ?? "");
  const sizes = {
    width: Number(element.getAttribute("path-width")),
    left: Number(element.getAttribute("sidewalk-left")),
    right: Number(element.getAttribute("sidewalk-right")),
    curb: Number(element.getAttribute("curb-height")),
  };
  if (gates?.length !== 2 || !centerline || !keepClear || !walkGates || !Object.values(sizes).every(Number.isFinite)) return;
  return { gates: [gates[0], gates[1]], centerline, keepClear, ...sizes, ...(walkGates.length && { walkGates }) };
}

export const roadControlsMarkup = `
  <details data-road-controls class="level-plan-road" hidden>
    <summary>Road layout</summary>
    <div>
      <label>Draw <select aria-label="Road drawing">
        <option value="outline">Footprint</option><option value="gates">Gates</option><option value="centerline">Centerline</option>
      </select></label>
      <div class="level-plan-road-widths">
        <label>Width <input data-road-width="width" type="number" min="2" max="12" step=".05" value="6"> m</label>
        <label>Left walk <input data-road-width="left" type="number" min="0" max="8" step=".05" value="1.8"> m</label>
        <label>Right walk <input data-road-width="right" type="number" min="0" max="8" step=".05" value="1.8"> m</label>
        <label>Curb <input data-road-width="curb" type="number" min="0" max=".18" step=".01" value=".1"> m</label>
      </div>
      <label>Gates <input type="text" data-road-points="gates" placeholder="x y; x y"></label>
      <label>Centerline <textarea data-road-points="centerline" rows="3" placeholder="Auto or XY points"></textarea></label>
      <label>Keep clear <textarea data-road-points="keep-clear" rows="2" placeholder="Rectangle corners in XY pairs"></textarea></label>
      <button type="button" data-action="apply-road" hidden>Apply road</button>
    </div>
  </details>`;

export class RoadControls {
  readonly element: HTMLDetailsElement;
  readonly drawing: HTMLSelectElement;
  readonly apply: HTMLButtonElement;
  private replacingGates?: [Point, Point];

  constructor(pane: HTMLElement) {
    this.element = pane.querySelector("[data-road-controls]")!;
    this.drawing = this.element.querySelector('[aria-label="Road drawing"]')!;
    this.apply = this.element.querySelector('[data-action="apply-road"]')!;
  }

  get mode(): RoadDrawing { return this.drawing.value as RoadDrawing; }

  private field(name: PointField) {
    return this.element.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-road-points="${name}"]`)!;
  }

  private size(name: keyof typeof dimensions) {
    return this.element.querySelector<HTMLInputElement>(`[data-road-width="${name}"]`)!;
  }

  load(road?: RoadFinish): void {
    this.drawing.value = "outline";
    this.replacingGates = undefined;
    this.field("gates").value = coordinates(road?.gates ?? []);
    this.field("centerline").value = coordinates(road?.centerline ?? []);
    this.field("keep-clear").value = coordinates(road?.keepClear ?? []);
    for (const name of Object.keys(dimensions) as (keyof typeof dimensions)[]) {
      this.size(name).value = String(road?.[name] ?? defaults[name]);
    }
  }

  add(kind: "gates" | "centerline", point: Point): void {
    const field = this.field(kind);
    const previous = points(field.value) ?? [];
    if (kind === "gates") {
      if (previous.length >= 2) {
        this.replacingGates = [previous[0], previous[1]];
        field.value = coordinates([point]);
      } else if (previous.length === 0 || !samePoint(previous[0], point)) {
        field.value = coordinates([...previous, point]);
        if (this.replacingGates && previous.length) {
          const line = this.field("centerline");
          const samples = points(line.value);
          if (samples) {
            const [entry, exit] = this.replacingGates;
            line.value = coordinates(samples.map(sample => samePoint(sample, entry) ? previous[0] : samePoint(sample, exit) ? point : sample));
          }
          this.replacingGates = undefined;
        }
      }
      return;
    }
    if (previous.length >= maximumSamples || previous.some(other => samePoint(other, point))) return;
    const gates = points(this.field("gates").value);
    const exit = gates?.length === 2 ? previous.findIndex(sample => samePoint(sample, gates[1])) : -1;
    previous.splice(exit < 0 ? previous.length : exit, 0, point);
    field.value = coordinates(previous);
  }

  guide(): Point[] {
    const gates = points(this.field("gates").value) ?? [];
    const centerline = points(this.field("centerline").value) ?? [];
    return this.mode === "gates" || !centerline.length ? gates : centerline;
  }

  removeLast(kind: "gates" | "centerline"): void {
    const field = this.field(kind);
    const values = points(field.value);
    if (!values?.length) return;
    if (kind === "gates") {
      if (values.length === 2) this.replacingGates = [values[0], values[1]];
      values.pop();
    } else {
      const gates = points(this.field("gates").value);
      const first = gates?.length === 2 ? values.findIndex(point => samePoint(point, gates[0])) : -1;
      const last = gates?.length === 2 ? values.findIndex(point => samePoint(point, gates[1])) : -1;
      const remove = (last < 0 ? values.length : last) - 1;
      if (remove > first) values.splice(remove, 1);
    }
    field.value = coordinates(values);
  }

  value(): RoadFinish | string {
    const gates = points(this.field("gates").value);
    const centerline = points(this.field("centerline").value);
    const keepClear = points(this.field("keep-clear").value);
    if (gates?.length !== 2 || samePoint(gates[0], gates[1])) return "Place two distinct road gates on the footprint boundary.";
    if (!centerline) return "Enter centerline XY pairs separated by semicolons or new lines.";
    if (!keepClear || keepClear.length > 512 || keepClear.length % 2 !== 0 || keepClear.some(([x, y], i) =>
      i % 2 === 1 && (x <= keepClear[i - 1][0] || y <= keepClear[i - 1][1]))) {
      return "Enter up to 256 keep-clear rectangles as minimum and maximum XY corners.";
    }
    const width = this.size("width").valueAsNumber;
    const left = this.size("left").valueAsNumber;
    const right = this.size("right").valueAsNumber;
    const curb = this.size("curb").valueAsNumber;
    if (!(width >= 2 && width <= 12)) return "Use a road width from 2 to 12 m.";
    if (![left, right].every(value => value === 0 || (value >= 0.9 && value <= 8))) return "Use walk widths of 0 or 0.9–8 m.";
    if (!(curb >= 0 && curb <= 0.18)) return "Use a curb height from 0 to 0.18 m.";
    if (centerline.length) {
      if (!centerline.some(point => samePoint(point, gates[0]))) centerline.unshift(gates[0]);
      if (!centerline.some(point => samePoint(point, gates[1]))) centerline.push(gates[1]);
      const first = centerline.findIndex(point => samePoint(point, gates[0]));
      const last = centerline.findIndex(point => samePoint(point, gates[1]));
      const anchorCount = centerline.filter(point => gates.some(gate => samePoint(point, gate))).length;
      if (first >= last || anchorCount !== 2 || centerline.length > maximumSamples) return "Include each road gate once and in travel order.";
    }
    return { gates: [gates[0], gates[1]], centerline, keepClear, width, left, right, curb };
  }
}
