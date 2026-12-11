import type { ObjectDefinition, Vector3 } from "../../studiospec/src/prefab.ts";

type Point = [number,number];
const pitch = 3.6, front = -4.28, turn = -1.48, landing = 0.188;
const metric = (n: number) => Math.round(n * 1e9) / 1e9 || 0;

export function screenedCollision(floors: number, upper: boolean, paired: boolean, roof: number): ObjectDefinition[] {
  const children: ObjectDefinition[] = [];
  function box(id: string, min: Vector3, max: Vector3) {
    children.push({id,components:[{id:"solid",type:"collision.boxes",config:{boxes:[{
      center:min.map((v,i)=>metric((v+max[i])/2)),size:min.map((v,i)=>metric(max[i]-v)),
    }]}}]});
  }
  function prism(id: string, points: Point[], depth: number, position: Vector3, rotation?: Vector3) {
    children.push({id,transform:{position:position.map(metric) as Vector3,...(rotation && {rotation})},components:[{
      id:"solid",type:"collision.prism",config:{points:points.map(p=>p.map(metric)),depth},
    }]});
  }
  // The profile lies in world Y/Z and is extruded east from the inside face.
  function section(id: string, points: Point[], width: number, x: number, y: number, z: number) {
    prism(id,points,width,[x,y,z],[90,0,90]);
  }
  function flight(id: string, x: number, y: number, sign: number, bottom: number, rise: number, width: number, count: number) {
    const run = (turn-front)*sign;
    const points: Point[] = [[0,-0.15],[run,rise-0.17]];
    for (let i=count; i>0; i--) {
      const top = rise*i/count;
      points.push([run*i/count,top],[run*(i-1)/count,top]);
    }
    section(id,points,width,x-width/2,y,bottom);
  }
  const base = upper ? pitch : 3.76;
  box("office-body",[-5,-4.99,base],[1.1,5.17,roof]);
  box("alcove-body",[1.1,-4.26,base],[2.4,5.17,roof]);
  box("stair-party-wall",[2.21,-5.48,base],[2.45,-4.26,roof]);
  box("stair-core-backing",[2.45,-0.4,upper ? base : 0],[4.85,5.17,roof-1.35]);
  if (!upper) {
    prism("podium",[[-4.9,-5.135],[-0.7,-5.135],[-0.7,-3.28],[1,-3.28],[1,-4.83],[2.4,-4.83],[2.4,5.17],[-4.9,5.17]],3.76,[0,0,0]);
    box("closed-vestibule",[-0.7,-4.943,0.145],[1,-4.913,3.76]);
    box("vestibule-lower-threshold",[-0.68,-5.68,0],[0.96,-5.43,0.066]);
    box("vestibule-threshold",[-0.71,-5.43,0],[0.99,-3.28,0.145]);
    box("street-stair-nose",[2.47,-5.76,0],[4.75,-5.54,0.076]);
    box("street-stair-landing",[2.36,-5.54,0],[4.87,-2.62,landing]);
  }
  for (let i=upper ? 1 : 0; i<=floors; i++) {
    const z = landing+i*pitch, rise = i === floors ? 2.256 : 1.8, count = i === floors ? 12 : 10;
    const mid = z+rise, top = mid+rise;
    flight("outbound-"+i,3.025,front,1,z,rise,0.99,count);
    flight("return-"+i,4.175,turn,-1,mid,rise,1.15,count);
    box("turn-landing-"+i,[2.45,turn,mid-0.16],[4.81,-0.4,mid]);
    box("turn-edge-"+i,[2.48,-0.51,mid],[4.78,-0.45,mid+1.17]);
    box("flight-divider-"+i,[3.52,front,z],[3.6,turn,top+1.12]);
    section("flight-side-guard-"+i,[[0,top-0.16],[turn-front,mid-0.16],[-0.4-front,mid-0.16],
      [-0.4-front,mid+0.94],[turn-front,mid+0.94],[0,top+0.94]],0.16,4.75,front,0);
  }
  for (let i=1; i<=floors; i++) {
    const z = i*pitch;
    box("landing-"+i,[2.45,-5.44,z],[4.81,front,z+landing]);
    box("landing-front-"+i,[2.45,-5.53,z+0.018],[4.91,-5.38,z+1.68]);
    box("landing-return-"+i,[4.75,-5.38,z+0.018],[4.91,front,z+1.68]);
  }
  const lower = roof-0.19;
  box("roof-front-deck",[-4.90,-5.15,roof-0.30],[1.26,-4.81,roof]);
  box("roof-alcove-closure",[1.1,-4.81,lower],[2.4,-4.26,roof]);
  box("roof-bridge",[1.26,-5.41,lower],[2.4,-4.81,roof]);
  box("roof-stair-landing",[2.4,-5.44,lower],[4.81,front,roof]);
  box("roof-landing-front-guard",[1.26,-5.41,roof],[4.81,-5.34,roof+1.09]);
  box("roof-landing-end-guard",[4.74,-5.34,roof],[4.81,-4.32,roof+1.09]);
  box("roof-bridge-west-guard",[1.275,-5.34,roof],[1.345,-5.11,roof+1.09]);
  box("roof-shaft-guard",[2.43,-4.35,roof],[3.58,-4.29,roof+1.08]);
  box("roof-east-parapet",[2.19,-4.26,roof],[2.4,4.94,roof+0.69]);
  box("roof-west-parapet",[-4.88,-4.85,roof],[-4.68,5.17,roof+0.78]);
  box("roof-rear-parapet",[-4.68,4.94,roof],[2.4,5.16,roof+0.69]);
  box("roof-front-guard",[-4.78,-5.11,roof],[1.34,-5.05,roof+1.09]);
  const seat = roof+0.43;
  for (const [end,curbX,housingX,span] of [["west",-4.18,-4.10,1.91],["east",-1.50,-1.54,2.21]] as const) {
    box("roof-"+end+"-curb",[curbX,-3.66,roof],[curbX+2.18,3.76,seat]);
    if (end === "east" || !paired) section("roof-"+end+"-housing",
      [[0,0],[7.48,0],[7.48,1.27],[6.28,2.08],[1.71,2.08],[0,1.20]],span,housingX,-3.7,seat);
  }
  if (paired) for (const [i,x] of [-4.18,-2.52].entries())
    box("roof-west-vent-"+i,[x,-0.17,seat],[x+0.442,0.27,seat+0.58]);
  return children;
}
