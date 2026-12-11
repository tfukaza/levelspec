import { distance, type Point } from "./geometry.ts";
import type { PlazaProp } from "./plan-types.ts";
import { numberText as n, pointText } from "./physical-surface.ts";
import furnitureBodies from "../../crates/engine/src/construction/plaza/furniture-bodies.json" with { type: "json" };

interface FurnitureBody {
  part: string;
  position: number[];
  size?: number[];
  radius?: number;
  height?: number;
}

function proxyBodies(id: string, role: string): string[] {
  // The bench and litter bin prefabs already carry canonical collision.
  const slot = role === "yard-bollard" ? "bollard" : role;
  if (slot === "bench" || !(slot in furnitureBodies)) return [];
  return (furnitureBodies[slot as keyof typeof furnitureBodies] as FurnitureBody[]).map(body => {
    const attrs = `id="${id}/collision/${body.part}" position="${pointText(body.position)}" visible="false" collidable="true"`;
    if (body.size) {
      const [w,d,h] = body.size;
      return `<box ${attrs} anchor="bottom-center" width="${w}" depth="${d}" height="${h}"/>`;
    }
    return `<cylinder ${attrs} radius="${body.radius}" height="${body.height}" segments="12"/>`;
  });
}

const stock: Record<string, [string,number,number]> = {
  "cafe-table": ["plaza/cafe-table",1.95,1.95],
  "forklift": ["plaza/forklift",3.35,1.6],
  "freight-container": ["plaza/freight-container",6.058,2.438],
  "pallets": ["plaza/pallets",2.05,1.18],
  "bench": ["wood/bench",1.8,.48],
  "litter-bin": ["tokyo-office/park/park-litter-bin",.48,.48],
  "yard-bollard": ["plaza/bollard",.212,.212],
};
const plants: Record<string,[string,number]> = {
  tree: ["umbrella-maple",4.32], shrub: ["boxwood-mound",1.26], "ornamental-grass": ["fescue-tussock",.68],
};

/** Realize a fitted object in its own local frame so its footprint and picking identity survive export. */
export function plazaProp(id: string, prop: PlazaProp, height: number, material: (color: string)=>string): string {
  const [a,b,c] = prop.footprint;
  const w = distance(a,b), d = distance(b,c);
  const transform = `position="${pointText([...prop.center,height])}" rotation="0 0 ${n(prop.rotationRadians*180/Math.PI)}"`;
  const model = stock[prop.role];
  if (model) {
    const [src,width,depth] = model;
    const placement = `${transform} scale="${pointText([w/width,d/depth,1])}"`;
    const bodies = proxyBodies(id,prop.role);
    const finish = prop.role === "freight-container" && ["oxide","slate","teal"].includes(prop.finish ?? "")
      ? ` overrides='{"model":{"parameters":{"finish":"${prop.finish}"}}}'` : "";
    if (!bodies.length) return `<object id="${id}" src="@standard/${src}.prefab.json" ${placement}/>`;
    return `<group id="${id}" ${placement}>\n<object id="${id}/model" src="@standard/${src}.prefab.json"${finish}/>\n${bodies.join("\n")}\n</group>`;
  }
  const plant = plants[prop.role];
  if (plant) {
    const scale = (prop.crownDiameter ?? Math.max(w,d))/plant[1];
    return `<foliage id="${id}" src="@standard/trees/painterly/${plant[0]}.tree.json" ${transform} scale="${pointText([scale,scale,scale])}"/>`;
  }

  const parts: string[] = [];
  const box = (key: string, size: number[], at: number[], color: string, mode: "solid" | "visual" | "proxy" = "solid") => {
    const flags = mode === "visual" ? ' collidable="false"' : mode === "proxy" ? ' visible="false" collidable="true"' : "";
    parts.push(`<box id="${id}/${key}" anchor="bottom-center" width="${n(size[0])}" depth="${n(size[1])}" height="${n(size[2])}" position="${pointText(at)}" material="${material(color)}"${flags}/>`);
  };
  const cylinder = (key: string,radius:number,length:number,at:number[],color:string,rotation = "0 0 0") => {
    parts.push(`<cylinder id="${id}/${key}" radius="${n(radius)}" height="${n(length)}" segments="12" position="${pointText(at)}" rotation="${rotation}" material="${material(color)}"/>`);
  };
  const metal = "#576867", steel = "#a9b1a9", rubber = "#353b3c";
  switch (prop.role) {
    case "rigid-truck":
    case "articulated-truck":
    case "reach-stacker": {
      const cabLength = Math.min(2.35,w*.28);
      const cab = w/2-cabLength/2;
      const wheelRadius = Math.min(.52,d*.22);
      box("chassis",[w*.92,d*.69,.42],[0,0,wheelRadius*.8],metal);
      for (const [i,x] of [-w*.35,-w*.21,w*.36].entries()) {
        cylinder("axle-"+i,wheelRadius,d,[x,d/2,wheelRadius],rubber,"90 0 0");
      }
      if (prop.role === "reach-stacker") {
        box("counterweight",[w*.52,d*.84,1.26],[-w*.2,0,.83],"#dba948");
        box("cab",[cabLength,d*.65,1.32],[0,0,1.68],"#789090");
        box("boom",[w*.55,d*.26,.6],[w*.2,0,2.68],metal);
        box("spreader",[w*.12,d,.26],[w*.42,0,2.42],"#dbac45");
      } else {
        box("cab",[cabLength,d*.94,1.45],[cab,0,.75],"#859e9b");
        box("glazing",[cabLength*.87,d*.90,.72],[cab-.07,0,2.2],"#41595e");
        box("cab-roof",[cabLength*.98,d*.94,.14],[cab,0,2.92],"#9bb1ab");
        const cargo = w-cabLength-.45;
        box("cargo",[cargo,d,2.63],[-w/2+cargo/2,0,1.03],"#a7ada3");
      }
      break;
    }
    case "cable-reel":
      cylinder("base",Math.min(w,d)/2,.09,[0,0,0],"#947454");
      cylinder("cable",Math.min(w,d)*.39,.66,[0,0,.09],rubber);
      cylinder("top",Math.min(w,d)/2,.09,[0,0,.75],"#947454");
      break;
    case "cooling-unit":
      box("housing",[w,d,1.25],[0,0,0],steel);
      for (const [i,x] of [-w*.23,w*.23].entries()) cylinder("fan-"+i,Math.min(w*.20,d*.37),.05,[x,0,1.25],metal);
      break;
    case "tool-bench":
    case "lathe":
    case "pump-skid":
      box("plinth",[w,d,.18],[0,0,0],metal);
      for (const [i,x] of [-w*.32,w*.32].entries()) box("support-"+i,[w*.20,d*.79,.62],[x,0,.18],steel);
      box("worktop",[w,d,.11],[0,0,.8],metal);
      if (prop.role !== "tool-bench") cylinder("drive",d*.32,w*.75,[-w*.375,0,.91+d*.32],"#718778","0 90 0");
      break;
    case "utility-cabinet":
      box("cabinet",[w,d,1.39],[0,0,0],steel,"visual");
      box("top",[w,d,.09],[0,0,1.39],metal,"visual");
      box("collision",[w,d,1.48],[0,0,0],steel,"proxy");
      break;
    case "bike-rack":
      for (const [i,x] of [-w*.4,w*.4].entries()) cylinder("post-"+i,.04,.84,[x,0,0],metal);
      cylinder("rail",.04,w*.8,[-w*.4,0,.84],metal,"0 90 0");
      break;
    case "path-light":
      cylinder("post",Math.min(w,d)*.21,.77,[0,0,0],metal);
      cylinder("glass",Math.min(w,d)*.46,.23,[0,0,.77],"#e8dca9");
      cylinder("cap",Math.min(w,d)/2,.06,[0,0,1],steel);
      break;
    default: throw Error("Unknown fitted plaza furnishing: "+prop.role);
  }
  return `<group id="${id}" ${transform}>\n${parts.join("\n")}\n</group>`;
}
