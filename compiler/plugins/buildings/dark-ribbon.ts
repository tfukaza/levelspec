import type { BuildInput } from "../../studiospec/src/build.ts";
import type { ObjectDefinition, Prefab, Vector3 } from "../../studiospec/src/prefab.ts";
import { collisionOverrides } from "./collision-overrides.ts";
import { kitModel } from "./kit-model.ts";

export const darkRibbonGenerator = "construction.dark-ribbon";
const kit = "@standard/tokyo-office/dark-ribbon-kit/";
const framed = "@standard/tokyo-office/framed-kit/";
const left = -6.83, front = -8.44, first = 3.27, pitch = 3.25;
const metres = (value: number) => Math.round(value * 1e6) / 1e6;
function increments(value: unknown, start: number, step: number, limit: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return -1;
  const n = Math.round((value - start) / step);
  return n >= 0 && n <= limit && Math.abs(value - metres(start + n*step)) < 1e-6 ? n : -1;
}

/** The reception stays fixed to the street datum as rear bays, courses and roof move. */
export function buildDarkRibbon({parameters, context, seed, signal}: BuildInput): Prefab {
  signal.throwIfAborted();
  for (const key of Object.keys(parameters)) {
    if (!["width","depth","height","floors","shell","roofUnit","planter","terminalDistance","collidable"].includes(key)) throw Error("Unknown Dark Ribbon parameter "+key);
  }
  const overrides = collisionOverrides(context);
  if ((parameters.shell ?? "solid") !== "solid") throw Error("Dark Ribbon uses a solid shell with a fitted reception.");
  const bays = increments(parameters.width ?? 13.66,13.66,1.71,5);
  const extensions = increments(parameters.depth ?? 16.88,16.88,1.3,4);
  if (bays < 0) throw Error("Dark Ribbon widths run from 13.66 to 22.21 m in 1.71 m increments.");
  if (extensions < 0) throw Error("Dark Ribbon depths run from 16.88 to 22.08 m in 1.30 m increments.");
  const heightFloors = increments(parameters.height,14.84,pitch,6) + 3;
  const floors = parameters.floors ?? (parameters.height === undefined ? [7,6,8][Math.min(0xffffffff,Math.max(0,seed))%3] : heightFloors);
  if (typeof floors !== "number" || !Number.isInteger(floors) || floors < 3 || floors > 9 ||
      (parameters.height !== undefined && floors !== heightFloors)) throw Error("Dark Ribbon needs 3 to 9 floors with a matching 3.25 m pitch.");
  const roofUnit = parameters.roofUnit ?? "paired-vents", planter = parameters.planter ?? "reception";
  if (roofUnit !== "paired-vents" && roofUnit !== "mechanical") throw Error("Unknown Dark Ribbon roof unit.");
  if (planter !== "reception" && planter !== "framed") throw Error("Unknown Dark Ribbon planter.");
  if (parameters.collidable !== undefined && typeof parameters.collidable !== "boolean") throw Error("Expected boolean collidable.");
  const distance = parameters.terminalDistance ?? 160;
  if (typeof distance !== "number" || !(distance >= 0 && distance <= 1e6)) throw Error("Expected a terminal LOD distance from 0 to 1,000,000 metres.");
  const width = metres(13.66 + bays*1.71), depth = metres(16.88 + extensions*1.3);
  const height = metres(27.84 + (floors-7)*pitch), deck=metres(height-0.01);
  const east = metres(left+width), rear = metres(front+depth);
  const children: ObjectDefinition[] = [];
  const near: string[] = [];
  function part(id: string, key: string, position: Vector3, yaw=0, settings?: Record<string,unknown>, covered=true) {
    children.push(kitModel(kit, id, key, position.map(metres) as Vector3, yaw, settings));
    if (covered) near.push(id);
  }
  if (parameters.collidable !== false) children.push(...(overrides ?? [{id:"body",components:[{id:"solid",type:"collision.boxes",config:{
    boxes:[{center:[left+width/2,front+depth/2,height/2],size:[width,depth,height]}],
  }}]}]));
  part("foundation","stone-foundation",[left-0.08,front-0.06,0],0,{width:metres(width+0.16),depth:metres(depth+0.12)});
  const faces = [["street","Street",left,front,0,width],["east","East",east,front,90,depth],
    ["rear","Rear",east,rear,180,width],["west","West",left,rear,270,depth]] as const;
  const crown = metres(first+floors*pitch);
  for (const [face,side,x,y,yaw,span] of faces) {
    const ribbon = face === "street" || face === "rear";
    part("wall-"+face+"-ground",face === "street" ? "street-base" : "wall-base",[x,y,0.2],yaw,face === "street" ? {span} : {side,span});
    for (let i=0;i<floors;i++) {
      part("wall-"+face+"-"+(i+1),ribbon ? "ribbon-storey" : "service-storey",[x,y,first+i*pitch],yaw,ribbon ? {side,extraBays:bays} : {side,span});
    }
    part("wall-"+face+"-crown","wall-crown",[x,y,crown],yaw,{side,span});
    const cornerX=x+(face === "street" || face === "west" ? -0.048 : 0.048);
    const cornerY=y+(face === "street" || face === "east" ? -0.028 : 0.028);
    part("corner-"+face+"-ground","corner-cover",[cornerX,cornerY,0.182],yaw,{course:"Ground"});
    for (let i=0;i<floors;i++) part("corner-"+face+"-"+(i+1),"corner-cover",[cornerX,cornerY,first+i*pitch],yaw);
    part("corner-"+face+"-crown","corner-cover",[cornerX,cornerY,crown],yaw,{course:"Crown"});
  }
  part("roof-deck","roof-deck",[left+0.29,front+0.29,deck-0.18],0,{width:metres(width-0.58),depth:metres(depth-0.58)});
  for (const [face,side,x,y,yaw,span] of faces) part("roof-coping-"+face,"roof-coping",[x,y,height],yaw,{side,span});
  part("roof-overrun","roof-access",[-5.08,4.08,deck]);
  part("roof-main-unit",roofUnit === "mechanical" ? framed+"roof-mechanical-unit.geometry.json" : "paired-roof-vents",
    [1.209,4.4,deck],0,undefined,roofUnit === "paired-vents");
  part("entry-frontage","reception-frontage",[0,0,0]);
  part("entry-exterior-metalwork","@standard/tokyo-office/frontage/dark-ribbon-entrance-metalwork.geometry.json",[0,0,0]);
  part("entry-glazing","reception-glazing",[0,0,0]);
  part("entry-planter",planter === "framed" ? framed+"entry-planter.geometry.json" : "reception-planter",
    [3.3,planter === "framed" ? -7.38 : -7.51,0.294],0,undefined,planter === "reception");
  if (distance === 0) return {format:"studiospec-prefab",version:1,root:{id:"dark-ribbon-office",children}};
  part("terminal-shell","terminal-shell",[left,front,0],0,{width,depth,floors,roofHeight:height,stockRoofPlant:roofUnit === "paired-vents",
    copingPlan:[[-0.07,-0.13],[metres(width+0.07),-0.13],[metres(width+0.07),metres(depth+0.07)],[-0.07,metres(depth+0.07)]],
    roofWell:[[[0.3,0.3],[metres(width-0.3),0.3],[metres(width-0.3),metres(depth-0.3)],[0.3,metres(depth-0.3)]]]},false);
  return {format:"studiospec-prefab",version:1,root:{id:"dark-ribbon-office",children,
    components:[{id:"terminal-lod",type:"render.lod",config:{near,far:"terminal-shell",distance}}]}};
}
