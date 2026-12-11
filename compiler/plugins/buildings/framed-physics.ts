import type { ObjectDefinition, Vector3 } from "../../studiospec/src/prefab.ts";
import { floorPitch, front, left, metres, type framedDimensions } from "./framed-dimensions.ts";

export function framedCollision({width, depth, roof, floors, shell}: ReturnType<typeof framedDimensions>, door: string): ObjectDefinition {
  const boxes: {center: Vector3; size: Vector3}[] = [];
  const root: ObjectDefinition = {id: "collision", components: [{id: "solid", type: "collision.boxes", config: {boxes}}]};
  function box(min: Vector3, size: Vector3) {
    boxes.push({center: min.map((v,i) => metres(v + size[i] / 2)) as Vector3, size: size.map(metres) as Vector3});
  }
  if (shell !== "ground-access") {
    const bottom = shell === "solid" ? 0 : 3.61;
    box([left,front,bottom], [width,depth,roof-bottom]);
    return root;
  }
  const host = 1.04, back = 0.37;
  box([left,front + host,0], [0.46,depth-host-back,roof]);
  box([left + width - 0.46,front + host,0], [0.46,depth-host-back,roof]);
  box([left,front + depth - back,0], [width,back,roof]);
  box([left,front,0], [width,host,0.36]);
  box([left,front,0.36], [0.73,host,roof-0.36]);
  // The ground ribbon stays fixed at its stock width when the upper facade gains bays.
  const east = left + width, pocket = left + 11.55, aperture = -6.47 + 9.66;
  box([aperture,front,0.36],[pocket-aperture,host,3.79-0.36]);
  box([pocket,front + 0.43,0.36],[1.605,host-0.43,3.79-0.36]);
  box([pocket,front,0.36],[1.605,0.43,1.27-0.36]);
  box([pocket,front,2.255],[1.605,0.43,3.79-2.255]);
  box([pocket+1.605,front,0.36],[east-pocket-1.605,host,3.79-0.36]);
  box([-6.47,front,3.79],[east+6.47,host,4.56-3.79]);
  box([east-4.01,front,4.56],[4.01,host,roof-4.56]);
  const ribbon = width-0.73-4.01;
  let top = 4.56;
  for (let i = 0; i < floors; i++) {
    const sill = 4.65 + i * floorPitch;
    box([-6.47,front,top],[ribbon,host,sill-top]);
    box([-6.47,i ? -4.7005 : -4.671,sill],[ribbon,0.055,2.63]);
    top = sill + 2.63;
  }
  box([-6.47,front,top],[ribbon,host,roof-top]);
  box([left-0.025,front-0.025,roof],[width+0.05,depth+0.05,0.27]);
  const head = 2.696;
  for (const [a,b] of [[-6.47,-2.34],[-0.16,aperture]]) box([a,-4.76,0.36],[b-a,0.068,head-0.36]);
  box([-6.47,-4.76,head],[9.66,0.068,3.79-head]);
  if (door === "closed") box([-2.34,-4.804,0.386],[2.18,0.092,2.31]);
  if (door === "open") {
    for (const x of [-2.34,-0.226]) box([x,-4.802,0.386],[0.066,0.087,2.242]);
    box([-2.34,-4.804,head-0.068],[2.18,0.092,0.068]);
    for (const x of [-2.285,-0.215]) box([x-0.024,-4.756,0.401],[0.048,1.024,2.224]);
  }
  root.children = [{id: "approach", transform: {position: [-6.51,-5.756,0], rotation: [90,0,90]},
    components: [{id: "section", type: "collision.prism", config: {depth: 9.74,
      points: [[0,0],[1.07,0],[1.07,0.371],[0.724,0.359],[0.472,0.331],[0.279,0.331],[0.279,0.165],[0,0.165]]}}]}];
  return root;
}
