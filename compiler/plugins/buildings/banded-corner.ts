import type { BuildInput } from "../../studiospec/src/build.ts";
import type { ObjectDefinition, Prefab, Vector3 } from "../../studiospec/src/prefab.ts";
import { collisionOverrides } from "./collision-overrides.ts";
import { kitModel } from "./kit-model.ts";

export const bandedCornerGenerator = "construction.banded-corner";
const kit = "@standard/tokyo-office/banded-kit/";
const modulePitch = 4.08, storey = 3.2, west = -16, street = -12;
const mm = (v: number) => Math.round(v * 1000) / 1000;
type Point = [number,number];

function steps(value: unknown, initial: number, pitch: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return -1;
  const n = Math.round((value-initial)/pitch);
  return n >= 0 && Math.abs(value-mm(initial+n*pitch)) < 1e-6 ? n : -1;
}
function box(id: string, min: Vector3, max: Vector3): ObjectDefinition {
  return {id, components:[{id:"solid",type:"collision.boxes",config:{boxes:[{
    center:min.map((v,i) => (mm(v)+mm(max[i]))/2), size:min.map((v,i) => mm(max[i]-v)),
  }]}}]};
}
function prism(id: string, points: Point[], bottom: number, top: number, holes?: Point[][]): ObjectDefinition {
  const ring = (r: Point[]) => r.map(([x,y]) => [mm(x),mm(y)]);
  return {id, transform:{position:[0,0,mm(bottom)]},components:[{id:"solid",type:"collision.prism",config:{
    points:ring(points), depth:mm(top-bottom), ...(holes ? {holes:holes.map(ring)} : {}),
  }}]};
}
function footprint(x0: number, y0: number, x1: number, y1: number): Point[] {
  return [[x0,y0],[x1,y0],[x1,y1],[x0,y1]];
}
function collision(dx: number, dy: number, crown: number, upper: boolean) {
  const east = 15.9+dx, rear = 11.9+dy, roof = crown+15.4, outerX = east+0.1, outerY = rear+0.1;
  const sections = [
    box("upper-body",[-15.52,-11.52,4.65],[east-0.38,rear-0.38,roof-0.25]),
    box("roof-deck-collision",[west+0.26,street+0.26,roof-0.25],[east-0.16,rear-0.16,roof]),
    prism("roof-parapet",footprint(west,street,outerX,outerY),roof,crown+15.93,
      [footprint(west+0.28,street+0.28,outerX-0.28,outerY-0.28)]),
  ];
  if (!upper) {
    const left=11.68+dx, right=14.59+dx;
    sections.push(prism("plinth-collision",[[-15.9,-11.9],[left,-11.9],[left,-11.13],[right,-11.13],
      [right,-11.9],[east,-11.9],[east,rear],[-15.9,rear]],-0.02,4.65),
      box("entry-head",[left-0.02,-11.9,2.98],[right+0.02,-11.11,4.65]),
      box("entry-approach",[11.35+dx,-12.174,-0.02],[14.9+dx,-11.055,0.144]));
  }
  return sections;
}

/** Assemble the stock Tokyo ribbon and trim modules at their authored pitch. */
export function buildBandedCorner({parameters,context,seed,signal}: BuildInput): Prefab {
  signal.throwIfAborted();
  for (const key of Object.keys(parameters)) {
    if (!["width","depth","height","floors","shell","roofUnit","collidable"].includes(key)) throw Error("Unknown Banded Corner parameter "+key);
  }
  const overrides = collisionOverrides(context);
  const nx=steps(parameters.width ?? 32,32,modulePitch), ny=steps(parameters.depth ?? 24,24,modulePitch);
  if (nx < 0 || nx > 2) throw Error("Banded Corner widths are 32, 36.08 or 40.16 m.");
  if (ny < 0 || ny > 2) throw Error("Banded Corner depths are 24, 28.08 or 32.16 m.");
  const fromHeight = steps(parameters.height,34.35,storey) + 3;
  const floors = parameters.floors ?? (parameters.height === undefined ? [6,5,7][Math.min(0xffffffff,Math.max(0,seed))%3] : fromHeight);
  if (typeof floors !== "number" || !Number.isSafeInteger(floors) || floors < 3 || (floors+2)*16 >= 100_000
    || (parameters.height !== undefined && fromHeight !== floors)) throw Error("Banded Corner needs at least three 3.20 m storeys with an overall height starting at 34.35 m.");
  const shell = parameters.shell ?? "solid", roofUnit = parameters.roofUnit ?? "fan";
  if (shell !== "solid" && shell !== "upper-storeys") throw Error("Expected a solid or upper-storeys shell.");
  if (roofUnit !== "fan" && roofUnit !== "mechanical" && roofUnit !== "paired-vents") throw Error("Unknown Banded Corner roof unit.");
  if (parameters.collidable !== undefined && typeof parameters.collidable !== "boolean") throw Error("Expected boolean collidable.");
  const dx=nx*modulePitch, dy=ny*modulePitch, crown=5.25+floors*storey, roof=crown+15.4;
  const upper=shell === "upper-storeys", children: ObjectDefinition[] = [];
  function part(id: string, key: string, position: Vector3, yaw=0, settings?: Record<string,unknown>, count=1) {
    children.push(kitModel(kit, id, key, position.map(mm) as Vector3, yaw, settings,
      count > 1 ? {count,step:[modulePitch,0,0]} : undefined));
  }
  if (parameters.collidable !== false) children.push(...(overrides ?? collision(dx,dy,crown,upper)));
  if (!upper) {
    part("street-registers","street-registers",[-15.9,-11.9,0]);
    part("street-entry","street-entry",[8.58+dx,-11.9,0]);
    part("street-vestibule","street-vestibule",[11.48+dx,-11.862,0]);
    part("east-equipment","equipment-plinth",[15.9+dx,-11.58,0]);
    part("rear-loading","loading-plinth",[15.9+dx,11.9+dy,0]);
    part("west-service","west-service-plinth",[-15.9,11.58,0]);
    for (let i=0;i<nx;i++) {
      part("street-infill-"+i,"plinth-extension",[8.58+i*modulePitch,-11.9,0],0,{jointWidth:0.022,contrast:0.39});
      part("rear-infill-"+i,"plinth-extension",[-15.9+dx-i*modulePitch,11.9+dy,0],180);
    }
    for (let i=0;i<ny;i++) {
      part("east-infill-"+i,"plinth-extension",[15.9+dx,11.58+i*modulePitch,0],90);
      part("west-infill-"+i,"plinth-extension",[-15.9,11.58+dy-i*modulePitch,0],270);
    }
  }
  const east=16+dx,rear=12+dy;
  const faces=[
    ["street",west,street,1,0,0,7+nx,1.002],["east",east,street,0,1,90,5+ny,1.162],
    ["rear",east,rear,-1,0,180,7+nx,1.002],["west",west,rear,0,-1,270,5+ny,1.162],
  ] as const;
  for (const [face,x,y,ax,ay,yaw,bays,closure] of faces) {
    function course(id: string, section: string, z: number) {
      const prefix=id+"-"+face+"-", ribbon=section === "Ribbon";
      const at=(t: number): Vector3 => [x+ax*t,y+ay*t,z];
      part(prefix+"corner","upper-corner",at(0),yaw,{section});
      part(prefix+"start","upper-run",at(0.62),yaw,{section,span:1.198,caps:0});
      const source=ribbon ? "upper-ribbon" : "upper-run";
      part(prefix+"stock",source,at(1.818),yaw,ribbon ? undefined : {section},bays);
      part(prefix+"end",source,at(1.818+bays*modulePitch),yaw,ribbon ? {span:closure,caps:1} : {section,span:closure});
    }
    course("transition","Transition",4.65);
    for (let i=0;i<floors;i++) course("ribbon-"+(i+1),"Ribbon",5.25+i*storey);
    course("crown","Crown",crown);
  }
  part("roof-membrane","roof-membrane",[west,street,roof],0,{width:mm(32+dx),depth:mm(24+dy)});
  part("roof-access","roof-access",[5,2.8,roof]);
  const roofSource = {fan:"roof-fan",mechanical:"@standard/tokyo-office/framed-kit/roof-mechanical-unit.geometry.json",
    "paired-vents":"@standard/tokyo-office/dark-ribbon-kit/paired-roof-vents.geometry.json"}[roofUnit];
  part("roof-main-unit",roofSource,[-7.55,5.2,roof]);
  part("roof-secondary-unit","roof-fan",[-3.1,5.2,roof]);
  part("roof-utilities","roof-services",[0,0,roof]);
  return {format:"studiospec-prefab",version:1,root:{id:"banded-corner",children}};
}
