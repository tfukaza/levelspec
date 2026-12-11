import { framedDimensions, left, front, floorPitch, bayPitch, metres } from "./framed-dimensions.ts";
import type { BuildInput } from "../../studiospec/src/build.ts";
import type { ObjectDefinition, Prefab, Vector3 } from "../../studiospec/src/prefab.ts";
import { checkPrefab } from "../../studiospec/src/prefab.ts";

/** Framed Window Block envelope, in the stock kit's local right-handed Z-up metres. */
export const framedOfficeGenerator = "construction.framed-office";
// Linear tints from the Standard kit's terminal elevation and anodized frame finishes.
const tints = {
  enamel: [0.655, 0.635, 0.584], sideEnamel: [0.36, 0.403, 0.433],
  ribbon: [0.159, 0.236, 0.261], storefront: [0.161, 0.205, 0.214],
  sideGlass: [0.087, 0.114, 0.126], roof: [0.256, 0.276, 0.272],
  equipment: [0.518, 0.521, 0.482], frame: [0.251, 0.283, 0.288], fascia: [0.136, 0.157, 0.162],
};
const colors = Object.fromEntries(Object.entries(tints).map(([key, rgb]) => [
  key, "#" + rgb.map(linear => Math.round(255 * (1.055 * linear ** (1 / 2.4) - 0.055)).toString(16).padStart(2, "0")).join(""),
])) as Record<keyof typeof tints, string>;
type Finish = keyof typeof tints;
type Box = { center: Vector3; size: Vector3 };
type VisibleBox = Box & { color: string };
type Shell = "solid" | "ground-access" | "upper-storeys";


class Part {
  readonly surface: VisibleBox[] = [];
  readonly solids: Box[] = [];
  add(x: number, y: number, z: number, width: number, depth: number, height: number,
      finish: Finish, collidable = true) {
    const box: Box = {
      center: [metres(x + width / 2), metres(y + depth / 2), metres(z + height / 2)],
      size: [metres(width), metres(depth), metres(height)],
    };
    this.surface.push({ ...box, color: colors[finish] });
    if (collidable) this.solids.push(box);
  }

  definition(id: string, position: Vector3, yaw = 0): ObjectDefinition {
    return {
      id, transform: { position, rotation: [0, 0, yaw] },
      components: [
        { id: "mesh", type: "render.boxes", config: { boxes: this.surface } },
        { id: "solid", type: "collision.boxes", config: { boxes: this.solids } },
      ],
    };
  }
}

interface Opening { u: number; z: number; width: number; height: number }

/** Slice through opening heads and sills. Each solid ends at the physical jamb. */
function panel(part: Part, span: number, thickness: number, bottom: number, top: number,
               openings: Opening[], finish: Finish, start = 0, end = span) {
  const cuts = [...new Set([bottom, top, ...openings.flatMap(h => [h.z, h.z + h.height])])].sort((a, b) => a - b);
  for (let i = 0; i < cuts.length - 1; i++) {
    const z = cuts[i];
    const height = cuts[i + 1] - z;
    const at = z + height / 2;
    const gaps = openings.filter(h => at > h.z && at < h.z + h.height).sort((a, b) => a.u - b.u);
    let x = start;
    for (const gap of gaps) {
      if (gap.u > x) part.add(x, 0, z, gap.u - x, thickness, height, finish);
      x = gap.u + gap.width;
    }
    if (end > x) part.add(x, 0, z, end - x, thickness, height, finish);
  }
}

function street(width: number, extraBays: number, floors: number, top: number, shell: Shell): ObjectDefinition {
  const p = new Part();
  const entrance = { u: 0.73, z: 0.36, width: 9.66, height: 3.43 };
  const ribbon = metres(9.66 + extraBays * bayPitch);
  const rows = Array.from({ length: floors }, (_, i) => ({
    u: 0.73, z: metres(4.65 + i * floorPitch), width: ribbon, height: 2.63,
  }));
  const upper = shell === "upper-storeys";
  panel(p, width, 1.04, upper ? 4.56 : 0.25, top, upper ? rows : [entrance, ...rows], "enamel");

  // Leave the 2.18 m portal open through both the street wall and the inset glazing.
  const glazingY = 0.44;
  if (!upper) {
    p.add(entrance.u, glazingY, entrance.z, 4.13, 0.068, 3.43, "storefront");
    p.add(7.04, glazingY, entrance.z, 3.35, 0.068, 3.43, "storefront");
    p.add(4.86, glazingY, 2.696, 2.18, 0.068, 3.79 - 2.696, "storefront");
    if (shell === "solid") p.add(4.86, glazingY, 0.386, 2.18, 0.068, 2.31, "storefront");
  }
  for (const row of rows) {
    p.add(row.u, 0.4995, row.z, ribbon, 0.041, row.height, "ribbon");
    p.add(0.72, -0.05, row.z - 0.85, ribbon + 0.03, 0.23, 0.74, "fascia", false);
    for (const z of [row.z, row.z + row.height - 0.088]) {
      p.add(row.u, 0.43, z, ribbon, 0.06, 0.088, "frame", false);
    }
    for (let i = 0; i < 6 + extraBays; ++i) {
      p.add(2.1225 + i * bayPitch - 0.0125, 0.36, row.z, 0.025, 0.13, row.height, "frame", false);
    }
  }
  p.add(0.72, -0.05, 3.92 + floors * floorPitch, ribbon + 0.03, 0.24, 0.36, "fascia", false);
  return p.definition("street", [left, front, 0]);
}

function side(id: string, span: number, depth: number, bottom: number, top: number, holes: Opening[], position: Vector3, yaw: number) {
  const p = new Part();
  const visible = holes.filter(h => h.z >= bottom);
  // The front and back walls cap the corners. Start each return at their inner faces.
  const start = id === "east" ? 1.04 : id === "west" ? 0.37 : 0;
  const end = span - (id === "east" ? 0.37 : id === "west" ? 1.04 : 0);
  panel(p, span, depth, bottom, top, visible, id === "rear" ? "enamel" : "sideEnamel", start, end);
  for (const h of visible) p.add(h.u, depth / 2, h.z, h.width, 0.029, h.height, "sideGlass");
  return p.definition(id, position, yaw);
}

function serviceWindows(columns: number[], floors: number, z0: number): Opening[] {
  return Array.from({ length: floors }, (_, i) => columns.map(u => ({
    u, z: metres(z0 + i * floorPitch), width: 0.88, height: 1.25,
  }))).flat();
}

/** The settled prefab is entirely data. A construction game may call this generator again. */
export function buildFramedOffice(input: BuildInput): Prefab {
  const { parameters, context, signal } = input;
  signal.throwIfAborted();
  for (const key of Object.keys(parameters)) {
    if (!["width", "depth", "floors", "height", "shell", "collidable"].includes(key)) throw Error(`Unknown Framed Window office parameter ${key}.`);
  }
  for (const key of Object.keys(context)) {
    if (key !== "interior") throw Error(`Unknown Framed Window office context ${key}.`);
  }
  if (parameters.collidable !== undefined && typeof parameters.collidable !== "boolean") throw Error("Expected boolean collidable.");
  const collidable = parameters.collidable !== false;
  const { width, depth, extraBays, floors, shell, roof } = framedDimensions(input);
  const top = metres(roof + 1.17);
  const east = metres(left + width);
  const rear = metres(front + depth);
  const decks = new Part();
  const bottom = shell === "upper-storeys" ? 3.61 : 0.25;
  if (shell !== "upper-storeys") {
    decks.add(-0.08, -0.08, 0, width + 0.16, depth + 0.16, 0.25, "equipment");
    decks.add(0.46, 0.44, 0.25, width - 0.92, depth - 0.81, 0.121, "roof");
  }
  for (let i = 0; i < floors; ++i) {
    decks.add(0.46, 1.04, 4.31 + i * floorPitch, width - 0.92, depth - 1.41, 0.18, "roof");
  }
  decks.add(-0.025, -0.025, roof, width + 0.05, depth + 0.05, 0.27, "roof");
  const plant = new Part();
  plant.add(-5.91, 0.87, 0, 3.25, 3.1, 2.73, "equipment");
  plant.add(-5.995, 0.785, 2.73, 3.42, 3.27, 0.14, "frame");
  plant.add(-2.69, 1.75, 0, 4.04, 2.25, 0.18, "roof");
  plant.add(-2.63, 1.80, 0.16, 3.95, 2.13, 1.35, "equipment");
  plant.add(-2.31, 1.74, 0.34, 3.35, 0.08, 0.97, "sideGlass");
  plant.add(-2.14, -2.75, 0, 2.49, 1.67, 0.17, "roof");
  plant.add(-2.08, -2.69, 0.16, 2.37, 1.55, 1.18, "equipment");
  plant.add(-1.86, -2.75, 0.36, 1.95, 0.08, 0.86, "sideGlass");
  const west = serviceWindows([2.18, 4.2], floors, 5.2);
  west.push({ u: 2.05, z: 0.39, width: 1.06, height: 2.27 });
  const back = [{ u: 2.11, z: 0.39, width: 1.77, height: 2.54 }, { u: 4.3, z: 0.44, width: 0.88, height: 2.36 }];
  const children = [
    street(width, extraBays, floors, top, shell),
    side("east", depth, 0.46, bottom, top, serviceWindows([5.25, 7.68], floors + 1, 1.91), [east, front, 0], 90),
    side("rear", width, 0.37, bottom, top, back, [east, rear, 0], 180),
    side("west", depth, 0.46, bottom, top, west, [left, rear, 0], 270),
    decks.definition("decks", [left, front, 0]),
    plant.definition("roof-plant", [0, 0, metres(roof + 0.27)]),
  ];
  if (!collidable || shell !== "ground-access") {
    for (const child of children) child.components = child.components!.filter(component => component.type !== "collision.boxes");
  }
  if (collidable && shell !== "ground-access") {
    const z = shell === "upper-storeys" ? 3.61 : 0;
    children.push({
      id: "body", components: [{ id: "solid", type: "collision.boxes", config: {
        boxes: [{ center: [metres(left + width / 2), metres(front + depth / 2), metres((roof + z) / 2)],
          size: [width, depth, metres(roof - z)] }],
      } }],
    });
  }
  if (context.interior !== undefined) {
    if (shell !== "ground-access") throw Error("An authored interior requires a ground-access shell.");
    checkPrefab(context.interior, "Framed Window office interior");
    children.push({ id: "interior", transform: { position: [0, 0, 0.371] }, children: [structuredClone(context.interior.root)] });
  }
  return { format: "studiospec-prefab", version: 1, root: { id: "framed-window-office", children } };
}
