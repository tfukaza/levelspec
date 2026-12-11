import type { BuildInput } from "../../studiospec/src/build.ts";
import { checkPrefab, type ComponentDefinition, type ObjectDefinition, type Prefab, type Vector3 } from "../../studiospec/src/prefab.ts";
import { bayPitch, floorPitch, framedDimensions, front, left, metres } from "./framed-dimensions.ts";
import { framedCollision } from "./framed-physics.ts";
import { kitModel } from "./kit-model.ts";

export const framedWindowGenerator = "construction.framed-window";
const kit = "@standard/tokyo-office/framed-kit/";
type Parameters = Record<string, unknown>;

/** Assemble the authored Framed Window kit. Courses own placement; prototypes own their surfaces and geometry. */
export function buildFramedWindow(input: BuildInput): Prefab {
  input.signal.throwIfAborted();
  for (const key of Object.keys(input.parameters)) {
    if (!["width", "depth", "height", "floors", "shell", "collidable", "door", "planter", "roofUnit", "lod", "lodDistance"].includes(key)) throw Error(`Unknown Framed Window parameter ${key}.`);
  }
  if (Object.keys(input.context).some(key => key !== "interior" && key !== "amlInterior")) throw Error("Unknown Framed Window context.");
  const d = framedDimensions(input);
  const upper = d.shell === "upper-storeys", openLobby = d.shell === "ground-access";
  const door = input.parameters.door ?? "none", roofUnit = input.parameters.roofUnit ?? "equipment";
  const planter = input.parameters.planter ?? "framed";
  if (planter !== "framed" && planter !== "reception") throw Error("Unknown Framed Window planter.");
  const fitted = input.context.amlInterior;
  if (fitted !== undefined && typeof fitted !== "boolean") throw Error("Expected boolean amlInterior.");
  if (fitted && (!openLobby || input.context.interior !== undefined || door !== "none")) {
    throw Error("An AML floorplan requires a ground-access shell and owns its storefront door and rooms.");
  }
  const lod = input.parameters.lod ?? "terminal";
  if (lod !== "terminal" && lod !== "street-courses") throw Error("Unknown Framed Window LOD mode.");
  const distance = input.parameters.lodDistance ?? (lod === "terminal" ? 150 : 40);
  if (typeof distance !== "number" || !Number.isFinite(distance) || distance < 0 || distance > 1e6 || (lod === "street-courses" && distance === 0)) throw Error("Invalid Framed Window LOD distance.");
  if (!["none", "open", "closed"].includes(String(door)) || (!openLobby && door !== "none")) throw Error("A storefront door requires a ground-access shell.");
  if (roofUnit !== "equipment" && roofUnit !== "paired-vents") throw Error("Unknown Framed Window roof unit.");
  if (input.parameters.collidable !== undefined && typeof input.parameters.collidable !== "boolean") throw Error("Expected boolean collidable.");
  const { width, depth, floors, roof, extraBays } = d;
  const east = left + width, rear = front + depth, ribbon = metres(9.66 + extraBays * bayPitch);
  const children: ObjectDefinition[] = [];
  const lods: ComponentDefinition[] = [];
  const part = (id: string, asset: string, position: Vector3, rotation = 0, parameters?: Parameters, repeat?: {count:number;step:Vector3}) => {
    children.push(kitModel(kit, id, asset, position.map(metres) as Vector3, rotation, parameters, repeat));
  };
  const fixed = (id: string, position: Vector3) => part(id, id, position);
  if (!upper) part("foundation", "stone-foundation", [-7.28,-5.28,0], 0, {width: metres(width + 0.16), depth: metres(depth + 0.16)});
  function wall(side: string, x: number, y: number, yaw: number, span: Parameters, ground: number, count: number) {
    const course = (suffix: string, name: string, z: number) => part(`wall-${side}-${suffix}`,
      side === "west" && name !== "Ground" ? "west-wall-upper" : side + "-wall", [x,y,z], yaw, {...span, course: name});
    if (ground && !upper && !(fitted && side === "street")) course("ground", "Ground", 0.25);
    for (let n = upper && !ground ? 1 : 0; n < count; n++) course(String(n + 1), "Storey", 0.25 + ground + n * floorPitch);
    course("crown", "Crown", 0.25 + ground + count * floorPitch);
  }
  wall("street", left, front, 0, {ribbonWidth: ribbon}, 4.31, floors);
  wall("east", east, front, 90, {depth}, 0, floors + 1);
  wall("west", left, rear, 270, {depth}, floorPitch, floors);
  wall("rear", east, rear, 180, {width}, floorPitch, floors);
  for (let n = 0; n < floors; n++) {
    const row = `office-${n + 1}`, offset = n * floorPitch, sill = 4.65 + offset;
    part(row + "-frame", "window-frame", [-6.47,-4.77,sill], 0, {width: ribbon});
    part(row + "-fascia", "fascia", [-6.48,-5.25,3.8 + offset], 0, {width: metres(ribbon + 0.03)});
    for (let bay = 0; bay < 7 + extraBays; bay++) {
      const mullion = -5.0775 + bay * bayPitch;
      const paneLeft = bay === 0 ? -6.385 : mullion - bayPitch + 0.0125;
      const last = bay === 6 + extraBays;
      const paneRight = last ? -6.47 + ribbon - 0.085 : mullion - 0.0125;
      part(`${row}-pane-${bay + 1}`, "glazing-pane", [paneLeft, n ? -4.7005 : -4.671, sill + 0.085], 0,
        {width: metres(paneRight - paneLeft), finish: n ? "Blue" : "Umber"});
      if (!last && (lod === "terminal" || bay === 0)) part(`${row}-mullion-${bay + 1}`, "mullion", [mullion,-4.84,3.92 + offset], 0, undefined,
        lod === "street-courses" ? {count:6+extraBays,step:[bayPitch,0,0]} : undefined);
    }
    if (lod === "street-courses") {
      const far = row + "-course-proxy";
      part(far, "upper-street-course", [-6.47,-4.77,sill], 0, {bays:7 + extraBays,finish:n ? "Blue" : "Umber",paneSetback:n ? 0 : 0.0295});
      const near = [row+"-frame",...Array.from({length:7 + extraBays},(_,i) => `${row}-pane-${i+1}`)];
      lods.push({id:row+"-course-lod",type:"render.lod",config:{near,far,distance,terminal:false}});
    }
  }
  part("office-roof-band", "fascia", [-6.48,-5.25,3.92 + floors * floorPitch], 0,
    {width: metres(ribbon + 0.03), depth: 0.24, height: 0.36, arris: 0.026});
  for (const side of ["east", "west"]) {
    const isEast = side === "east", sign = isEast ? 1 : -1;
    const x = isEast ? east : left, y = isEast ? front : rear, yaw = isEast ? 90 : 270;
    for (let n = upper && isEast ? 1 : 0; n < floors + Number(isEast); n++) {
      const z = (isEast ? 1.91 : 5.2) + n * floorPitch;
      for (const [bay, offset] of (isEast ? [5.25, 7.68] : [2.18, 4.2]).entries()) {
        const id = `${side}-window-${n + 1}-${bay + 1}`;
        part(id + "-frame", "window-frame", [x - sign * 0.16, y + sign * offset, z], yaw,
          {width: 0.88, height: 1.25, depth: 0.14, border: 0.07});
        part(id + "-pane", "glazing-pane", [x - sign * 0.2155, y + sign * (offset + 0.067), z + 0.067], yaw,
          {width: 0.746, height: 1.116, thickness: 0.029, finish: "Service"});
      }
    }
  }
  if (!upper) {
    const dx = width - 14.4, dy = depth - 10.4;
    part("west-service-entry", "single-service-entry", [-6.901,2 + dy,0]);
    part("rear-service-entry", "double-service-entry", [3.23 + dx,4.966 + dy,0]);
    fixed("service-return-grille", [2.01 + dx,4.96 + dy,0.43]);
  }
  const z = roof + 0.27, rw = metres(width + 0.05), rd = metres(depth + 0.05);
  part("roof-deck", "roof-deck", [-7.225,-5.225,roof], 0, {width: rw, depth: rd});
  for (const [side, x, y, yaw, length] of [["street",0,0,0,rw],["east",rw,0,90,rd],["rear",rw,rd,180,rw],["west",0,rd,270,rd]] as const) {
    part("roof-coping-" + side, "roof-coping", [-7.225 + x,-5.225 + y,z], yaw, {length});
  }
  fixed("roof-overrun", [-5.91,0.87,z]);
  part("roof-main-unit", roofUnit === "equipment" ? "roof-mechanical-unit" : "@standard/tokyo-office/dark-ribbon-kit/paired-roof-vents.geometry.json", [-2.69,1.75,z]);
  part("roof-vestibule-unit", "roof-lobby-unit", [-2.14,-2.75,z]);
  fixed("roof-duct", [0.11,-1.29,z + 0.66]);
  fixed("roof-conduit", [-5.98,1.65,z + 0.19]);
  if (!upper) {
    const entrance: [string, Vector3][] = [
      ["entry-cast-stair",[-6.51,-5.756,-0.02]], ["entry-wearing-course",[-6.51,-5.756,0.132]],
      ["entry-threshold",[-6.432,-4.821,0.358]], ["storefront-fixed-glazing",[-6.435,-4.821,0.374]],
      ["entry-intercom",[3.23,-5.224,1.32]], ["entry-directory",[4.341,-5.201,1.26]],
      ["entry-planter",[5.118,planter === "framed" ? -5.659 : -5.789,0.002]], ["entry-rainwater-return",[6.975,-5.082,0.38]],
    ];
    if (!openLobby) entrance.push(["entry-lobby",[-6.37,-4.792,0.371]], ["entry-lobby-fittings",[-6.37,-4.792,0.371]]);
    if (!openLobby || door === "closed") entrance.push(["storefront-pivot-leaves",[-2.34,-4.76,0.386]]);
    if (door === "open") part("storefront-pivot-leaves", "storefront-pivot-open", [-2.34,-4.76,0.386], 0,
      {width: 2.18, height: 2.31, hinge: 0.055, leafDepth: 1.024, leafThickness: 0.048, leafStart: 0.004,
        leafBase: 0.015, headGap: 0.003, jambWidth: 0.066, headerHeight: 0.068});
    for (const [id, at] of entrance) {
      if (id === "entry-planter" && planter === "reception") part(id, "@standard/tokyo-office/dark-ribbon-kit/reception-planter.geometry.json", at);
      else fixed(id, at);
    }
    if (Math.max(0, Math.min(0xffffffff, input.seed)) % 2) {
      part("entry-drain-adapter", "entry-drain-adapter", [-6.429,-5.429,0.1775], 0, {width:9.56});
      part("entry-recessed-drain", "@standard/tokyo-office/frontage/recessed-linear-drain.geometry.json", [-6.43,-5.43,0.331], 0, {width:9.56});
    } else fixed("entry-slot-drain", [-6.432,-5.432,0.331]);
  }
  if (lod === "terminal" && distance > 0) {
    const near = children.filter(({id}) => !(id === "roof-main-unit" && roofUnit !== "equipment") && !(id === "entry-planter" && planter !== "framed") && (!openLobby ||
      id.startsWith("roof-") || id.startsWith("office-") || id.startsWith("west-window-") ||
      (id.startsWith("east-window-") && !id.startsWith("east-window-1-")) ||
      (id.startsWith("wall-") && !id.endsWith("-ground") && id !== "wall-east-1"))).map(n => n.id);
    part("terminal-shell", "terminal-shell", [left,front,0], 0, {width,depth,officeFloors:floors,upperOnly:d.shell !== "solid"});
    lods.push({id:"distance",type:"render.lod",config:{near,far:"terminal-shell",distance}});
  }
  if (fitted) {
    lods.push({id:"floorplan", type:"construction.generate", config:{
      settings:{input:"building",generator:"framed-floorplan"},
      parameters:{width,depth,floors,seed:Math.max(0, Math.min(0xffffffff, input.seed)),shell:"ground-access",collidable:input.parameters.collidable !== false},
    }});
  } else if (input.parameters.collidable !== false) children.push(framedCollision(d, String(door)));
  if (input.context.interior !== undefined) {
    if (!openLobby) throw Error("An authored interior requires a ground-access shell.");
    checkPrefab(input.context.interior, "Framed Window interior");
    children.push({id: "interior", transform: {position: [0,0,0.371]}, children: [structuredClone(input.context.interior.root)]});
  }
  return { format: "studiospec-prefab", version: 1, root: {id: "framed-window", children,
    components: lods} };
}
