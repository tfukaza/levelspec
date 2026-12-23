import { distance, offset, rectangle, polyline, type Point } from "./geometry.ts";
import { parallelLine, SurfaceMesh, numberText as n, pavingMeshes, pointText } from "./physical-surface.ts";
import { plazaProp } from "./physical-props.ts";
import type { Decal, FloorPattern, PlazaLayout } from "./plan-types.ts";

const safety = "#e5aa32", concrete = "#d8d5cc", joint = "#a3a59c", drain = "#596761";
const stems: Record<string,string> = {
  "service-strip":"#abb2b1",
  "service-bay":"#e2dfcf","offloading-apron":"#d6d5ca","truck-parking":"#d6d5ca","gathering-court":"#d8d5cc",
  "paved-plot":"#c9c8ba","staff-walk":"#e2ded3","seating-terrace":"#d8d6c9","garden-path":"#dfddcf",
  planting:"#6f8454",lawn:"#8eb965","cargo-staging":"#cdcabe","service-clearance":"#cdccc5",
};

/** Emit measured regions, roads, markings and placements as ordinary AML scene geometry. */
export function plazaFragment(id: string, plan: PlazaLayout, placement: [number,number,number] = [0,0,0]): string {
  if (!/^[A-Za-z_][A-Za-z0-9_.:/-]*$/.test(id)) throw Error("Invalid fitted parcel ID.");
  const resources: string[] = [], parts: string[] = [];
  const parcel = new SurfaceMesh();
  parcel.add(plan.boundary);
  const finishes = new Map<string,string>();
  const material = (color:string):string => {
    let key = finishes.get(color);
    if (!key) {
      if (!/^#[0-9a-f]{6}$/i.test(color)) throw Error("Invalid fitted plaza finish "+color);
      key = id+"/finish-"+color.slice(1).toLowerCase();
      finishes.set(color,key);
      resources.push(`<material id="${key}" color="${color}" roughness="0.86"/>`);
    }
    return key;
  };
  const mesh = (key:string,shape:SurfaceMesh,color:string,z:number) => {
    const aml = shape.aml(id+"/"+key,material(color),z);
    if (aml) parts.push(aml);
  };
  const fill = (key:string,polygon:Point[],color:string,z:number) => {
    const shape = new SurfaceMesh();
    shape.add(polygon);
    mesh(key,shape.clippedTo(parcel),color,z);
  };
  const strokes = (key:string,runs:Point[][],width:number,color:string,z:number) => {
    const shape = new SurfaceMesh();
    for (const path of runs) shape.stroke(path,width);
    mesh(key,shape.clippedTo(parcel),color,z);
  };
  const covered = new SurfaceMesh();
  const surfaces: {key:string; shape:SurfaceMesh; color:string; z:number; pattern?:FloorPattern}[] = [];
  const ribbon = (key:string, path:Point[], width:number, color:string, z:number) => {
    const shape = new SurfaceMesh();
    shape.stroke(path,width);
    surfaces.push({key,shape:shape.clippedTo(parcel),color,z});
  };
  const ground = plan.regions[0].pattern!;
  const quay = ground.surfaceMaterial === "quay-stripe";
  const frame = quay ? ` paving="quay-stripe" paving-origin="${pointText(ground.origin!)}" paving-angle="${n((ground.rotationRadians ?? 0)*180/Math.PI)}"` : "";
  // The canonical walking floor also informs the neighboring building entrance fitter.
  parts.push(`<floor id="${id}/base" src="@standard/plaza.prefab.json" points="${plan.boundary.map(pointText).join("; ")}" program="${plan.theme === "industrial-yard" ? "industrial" : "garden"}" seed="${plan.seed}" use="pedestrian" circulation="open" density="none"${quay ? frame : ' visible="false" thickness="0.2"'}/>`);
  if (!quay) {
    parts.push(parcel.shell(id+"/foundation",material(concrete),.2));
    surfaces.push({key:"ground",shape:parcel,color:ground.joint?.color ?? joint,z:.001,pattern:ground});
  } else if (ground.baseMaterial === "cast-concrete" && ground.fields) {
    // Industrial sites can reserve the striped finish for fitted pedestrian fields.
    const fields = new SurfaceMesh();
    for (const field of ground.fields) fields.add(field.polygon);
    surfaces.push({key:"cast-concrete",shape:parcel.without(fields),color:concrete,z:.001});
  }

  if (plan.route) {
    const {centerline,width,treatment} = plan.route;
    const survey = plan.route.surveyCenterline ?? centerline;
    const extend = (a:Point,b:Point): Point => {
      const reach = width*3/distance(a,b);
      return [a[0]+(a[0]-b[0])*reach,a[1]+(a[1]-b[1])*reach];
    };
    const road = [...survey];
    if (distance(survey[0],centerline[0]) < .001) road.unshift(extend(survey[0],survey[1]));
    if (distance(survey.at(-1)!,centerline.at(-1)!) < .001) road.push(extend(survey.at(-1)!,survey.at(-2)!));
    const industrial = plan.theme === "industrial-yard";
    ribbon("route",road,width,industrial ? "#55595a" : "#dedcd0",.009);
    for (const [i,side] of [-1,1].entries()) {
      // Gaps in the rim across fitted shoulders leave entrances to the work pads open.
      const rail = parallelLine(road,side*(width-treatment.edgeWidth)/2);
      const openings = (treatment.apronOpenings ?? []).map(path => polyline(path));
      const sections: Point[][] = [];
      let current: Point[] | undefined;
      for (let j=1;j<rail.length;j++) {
        const a = rail[j-1], b = rail[j];
        const count = openings.length ? Math.max(1,Math.ceil(distance(a,b)/.15)) : 1;
        const at = (t:number):Point => [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
        for (let k=0;k<count;k++) {
          const blocked = openings.some(run => run.nearest(at((k+.5)/count)).distance <= treatment.edgeWidth*2.1);
          if (blocked) {
            if (current && k > 0) current.push(at(k/count));
            current = undefined;
          } else {
            if (!current) sections.push(current = [at(k/count)]);
            if (k === count-1) current.push(b);
          }
        }
      }
      strokes("route-edge-"+i,sections,treatment.edgeWidth,industrial ? safety : joint,.010);
    }
    if (treatment.bandLayout === "longitudinal") {
      ribbon("promenade-inlay",road,(treatment.decoratedWidth ?? width)*.75,"#c8c5b7",.011);
      ribbon("promenade-center",road,(treatment.decoratedWidth ?? width)*.44,"#eeeae0",.012);
    } else if (treatment.bandLayout === "bridge-landing") {
      if (treatment.bridge) ribbon("bridge",treatment.bridge,treatment.bridgeWidth!,concrete,.011);
      if (treatment.landing) ribbon("landing",treatment.landing,treatment.landingWidth!,"#e6e2d8",.012);
    } else if (treatment.jointSpacing) {
      const run = polyline(centerline), bands: Point[][] = [];
      const half = (treatment.decoratedWidth ?? width)/2-treatment.edgeWidth;
      for (let along = treatment.thresholdLength ?? 0; along < run.length; along += treatment.jointSpacing) {
        const {point,angle} = run.at(along);
        bands.push([offset(point,angle,0,-half),offset(point,angle,0,half)]);
      }
      strokes("promenade-joints",bands,.04,joint,.011);
    }
  }

  const heights = new Map<string,number>();
  for (const region of plan.regions.slice(1)) {
    const {id:key,role,polygon} = region;
    // Access spurs run under their receiving courts, terraces and the main walk.
    const top = role === "planting" ? .14 : (region.outerEdges || role === "service-bay") ? .018
      : role === "garden-path" ? .003 : role === "seating-terrace" ? .007 : .005;
    heights.set(key,top);
    const pattern = region.pattern ?? region.surface;
    // Recess the timber joints so board tops, seating and adjoining turf meet at grade.
    const base = role === "timber-deck" ? top - .001 : top;
    const finish = role === "timber-deck" ? pattern?.joint?.color : stems[role];
    if (role === "planting") {
      covered.add(polygon);
      const outline = id+"/"+key+"-outline";
      resources.push(`<profile id="${outline}" points="${polygon.map(pointText).join("; ")}"/>`);
      parts.push(`<extrusion id="${id}/${key}" profile="${outline}" distance="${top}" material="${material(stems.planting)}"/>`);
    } else {
      const shape = new SurfaceMesh();
      shape.add(polygon);
      surfaces.push({key,shape:shape.clippedTo(parcel),color:finish ?? concrete,z:base,pattern});
    }
    if (region.curb) {
      strokes(key+"/curb",region.curb.runs.map(indices=>indices.map(i=>polygon[i])),region.curb.width,"#bec0ae",top+.002);
    }
    if (region.drainLine) strokes(key+"/drain",[region.drainLine],.18,drain,top+.002);
    if (region.outerEdges) strokes(key+"/rim",region.outerEdges,.13,safety,top+.002);
  }
  // Cut only broad surfaces. Paint and grates remain independent overlays on the receiving slab.
  for (const {key,shape,color,z,pattern} of surfaces.reverse().sort((a,b) => b.z-a.z)) {
    const visible = shape.without(covered);
    if (pattern?.panel) {
      const field = key === "ground" ? visible : visible.inset(pattern.joint?.width ?? .032);
      const {layers,joints} = pavingMeshes(field,pattern);
      if (field !== visible) joints.include(visible.without(field));
      mesh(key === "ground" ? "joints" : key,joints,color,z);
      for (const [tone,panels] of layers) mesh(key+"/pavers-"+tone.slice(1),panels,tone,z+.001);
    } else mesh(key,visible,color,z);
    covered.include(shape);
  }
  for (const [i,mark] of plan.markings.entries()) {
    const key = (mark.owner || "ground")+"/"+mark.role+"-"+i;
    const z = Math.max(.02,(heights.get(mark.owner ?? "ground") ?? 0)+.004);
    if (mark.polygon) fill(key,mark.polygon,"#fffdf4",z);
    else strokes(key,mark.runs ?? (mark.points ? [mark.points] : []),mark.width ?? .1,
      mark.role === "entry-bar" ? "#fffdf4" : safety,z);
  }
  for (const [i,decal] of (plan.decals ?? []).entries()) {
    const layer = decalGeometry(decal);
    const z = Math.max(.02,(heights.get(decal.owner) ?? 0)+.003);
    for (const [color,shape] of layer) mesh("decal-"+i+"-"+decal.asset+"-"+color.slice(1),shape,color,z);
  }
  for (const [i,inset] of (ground.insets ?? []).entries()) {
    const {size:[w,h],center,rotationRadians,frame,bars} = inset;
    const key = "inset-"+i;
    fill(key,rectangle(center,rotationRadians,[w,h]),frame.color,.023);
    fill(key+"/grate",rectangle(center,rotationRadians,[w-2*frame.width,h-2*frame.width]),inset.fill,.024);
    const count = Math.floor((w-2*frame.width-bars.skew)/bars.pitch);
    const runs: Point[][] = [];
    for (let j=0;j<count;j++) {
      const x = (j-(count-1)/2)*bars.pitch;
      runs.push([offset(center,rotationRadians,x-bars.skew/2,bars.length/2),offset(center,rotationRadians,x+bars.skew/2,-bars.length/2)]);
    }
    strokes(key+"/bars",runs,bars.width,bars.color,.025);
  }
  if (ground.accessPlates) for (const [i,point] of ground.accessPlates.centers.entries())
    fill("cover-"+i,rectangle(point,ground.rotationRadians ?? 0,ground.accessPlates.size),drain,.023);
  if (plan.perimeter) strokes("site-edging",plan.perimeter.runs,plan.perimeter.width,"#a2a798",.024);

  const serial = new Map<string,number>();
  for (const prop of plan.props) {
    const stem = (prop.region ?? "ground")+"/"+prop.role;
    const i = (serial.get(stem) ?? 0)+1;
    serial.set(stem,i);
    parts.push(plazaProp(id+"/"+stem+"-"+i,prop,heights.get(prop.region) ?? 0,material));
  }
  return [...resources,`<group id="${id}" position="${pointText(placement)}">`,...parts,"</group>"].join("\n");
}

/** Materialize the paint and metal marks from their measured pose and dimensions. */
function decalGeometry(decal: Decal): Map<string,SurfaceMesh> {
  const {asset,center,rotationRadians:angle,size:[w,h]} = decal;
  const xy = (x:number,y:number) => offset(center,angle,x,y);
  const shape = new SurfaceMesh();
  let color = safety;
  if (asset === "storage-corners") {
    for (const [i,[dx,dy]] of [[-1,-1],[1,-1],[1,1],[-1,1]].entries()) {
      if (decal.corners && !decal.corners.includes(i)) continue;
      const x = dx*(w/2-.05), y = dy*(h/2-.05);
      shape.stroke([xy(x-dx*.36,y),xy(x,y),xy(x,y-dy*.36)],.1);
    }
  } else if (asset === "clearance-hatch") {
    for (let x = -w/2-h; x < w/2; x+=.56) {
      const a = Math.max(-w/2,x), b = Math.min(w/2,x+h);
      if (b > a+.04) shape.stroke([xy(a,-h/2+a-x),xy(b,-h/2+b-x)],.077);
    }
    const outline = rectangle(center,angle,[w,h]); shape.stroke([...outline,outline[0]],.05);
  } else if (asset === "bay-number") {
    shape.stroke([xy(-.56,-.25),xy(-.56,.25)],.09);
    const glyphs: Record<string,string> = {"0":"abcdef","1":"bc","2":"abdeg","3":"abcdg","4":"bcfg","5":"acdfg",
      "6":"acdefg","7":"abc","8":"abcdefg","9":"abcdfg",P:"abefg",U:"bcdef"};
    const segments: Record<string,[Point,Point]> = {a:[[0,.27],[.22,.27]],b:[[.22,.27],[.22,0]],
      c:[[.22,0],[.22,-.27]],d:[[.22,-.27],[0,-.27]],e:[[0,-.27],[0,0]],f:[[0,0],[0,.27]],g:[[0,0],[.22,0]]};
    const label = decal.label ?? String(decal.number ?? 0).padStart(2,"0");
    for (const [i,char] of Array.from(label).entries()) for (const segment of glyphs[char] ?? "") {
      shape.stroke(segments[segment].map(([x,y])=>xy(x+(i-label.length/2)*.37+.12,y)),.065);
    }
  } else {
    color = drain;
    if (asset === "bridge-grating") {
      for (let x = -w/2+.04; x<w/2; x+=.18) shape.stroke([xy(x,-h/2),xy(x,h/2)],.066);
      const ring = rectangle(center,angle,[w,h]); shape.stroke([...ring,ring[0]],.085);
    } else if (asset === "shore-socket") shape.add(rectangle(center,angle,[w,h]));
  }
  return new Map([[color,shape]]);
}
