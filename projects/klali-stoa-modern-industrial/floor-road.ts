import type { readFloorSurvey } from "./floor-survey.ts";
import type { Point } from "../../compiler/tools/plaza-generator/geometry.ts";
export type SurveyLevel = ReturnType<typeof readFloorSurvey>["levels"][number];
export type Rect = { x: number; y: number; w: number; h: number };
export type Section = ReturnType<typeof fitFreightRoad>["sections"][number];
type Offsets = { leftOffsets?: Map<number, number>; rightOffsets?: Map<number, number>; inset?: number };

// The freight alignment is independent of the pedestrian route grid. The two
// yards share a one-way service lane running through the east colonnade.
const round = (n: number) => +n.toFixed(4);
const point = (x: number,y: number) => `${round(x)} ${round(y)}`;
const contains = (r: Rect,x: number,y: number) => x >= r.x && x <= r.x+r.w && y >= r.y && y <= r.y+r.h;
const rectDistance = (r: Rect,x: number,y: number) => Math.hypot(Math.max(r.x-x,0,x-r.x-r.w),Math.max(r.y-y,0,y-r.y-r.h));
const mid = (a: number,b: number) => (a+b)/2;

// Extract the outside edges of the floor union. Internal seams between source
// rectangles must not constrict a vehicle where the two slabs meet.
function corridor(level: SurveyLevel) {
  const floors=level.floors;
  const boundaries=[];
  for(const axis of ['x','y'] as const){
    const other=axis==='x'?'y':'x', span=axis==='x'?'w':'h', cross=axis==='x'?'h':'w';
    const positions=[...new Set(floors.flatMap(f=>[f[axis],f[axis]+f[span]]))];
    const cuts=[...new Set(floors.flatMap(f=>[f[other],f[other]+f[cross]]))].sort((a,b)=>a-b);
    for(const pos of positions) for(let i=1;i<cuts.length;i++){
      const lo=cuts[i-1],hi=cuts[i],c=mid(lo,hi);
      const test = (v: number)=>floors.some(f=>axis==='x'?contains(f,v,c):contains(f,c,v));
      if(test(pos-.0001)===test(pos+.0001))continue;
      boundaries.push(axis==='x'?{x:pos,y:lo,w:0,h:hi-lo}:{x:lo,y:pos,w:hi-lo,h:0});
    }
  }
  const barriers=[...boundaries,...level.obstacles,...level.stairs];
  return (x: number,y: number)=>{
    if(!floors.some(f=>contains(f,x,y)))return 0;
    let distance=Infinity;
    for(const b of barriers) distance=Math.min(distance,rectDistance(b,x,y));
    return distance;
  };
}

// Align the centre of a pinch to the actual surveyed curb/wall pair. Only a
// local lateral search is allowed: it must remain in the designated corridor.
function chooseOffset(preferred: number, room: (value: number) => number) {
  let best=preferred,score=-Infinity;
  for(let i=-20;i<=20;i++){
    const v=preferred+i*.035;
    const quality=Math.min(1.94,room(v))-.12*Math.abs(v-preferred);
    if(quality>score){best=v;score=quality;}
  }
  return best;
}

// Monotone Hermite interpolation avoids overshoot between opposing curbs.
// A zero endpoint derivative makes the alignment tangent to the quarter bends.
function alignment(controls: number[][], toXY: (x: number, y: number) => Point, reverse=false) {
  const slopes=controls.slice(1).map(([x,y],i)=>(y-controls[i][1])/(x-controls[i][0]));
  const tangents=controls.map((_,i)=>{
    if(i===0 || i===controls.length-1 || slopes[i-1]*slopes[i]<=0)return 0;
    return 2/(1/slopes[i-1]+1/slopes[i]);
  });
  const points=[];
  for(let i=1;i<controls.length;i++){
    const [a,ya]=controls[i-1],[b,yb]=controls[i],dx=b-a;
    const count=Math.ceil((dx+2*Math.abs(yb-ya))/.115);
    for(let j=i===1?0:1;j<=count;j++){
      const t=j/count,q=1-t;
      const v=q*q*(1+2*t)*ya + t*t*(3-2*t)*yb +
        dx*(q*q*t*tangents[i-1]-q*t*t*tangents[i]);
      points.push(toXY(a+dx*t,v));
    }
  }
  return reverse?points.reverse():points;
}

// The terminals face the west yards. Intermediate controls are the surveyed
// constrictions (the two wall nibs and central column), not route-grid cells.
function yardApproach(level: SurveyLevel,sign: number,roadY: number,bendX: number,clearance: (x: number, y: number) => number){
  const walls=level.obstacles;
  const source = (index: number)=>{
    const r=walls.find(o=>o.index===index);
    if(!r)throw Error(`Stoa freight approach needs surveyed wall brush-${index}`);
    return r;
  };
  const [west,narrow,east]= (sign>0?[427,429,430]:[728,730,731]).map(source);
  const center = (r: Rect)=>r.x+r.w/2;
  const seeds=[[-29.6,21.45],[center(west),21.22],[center(narrow),24.48],[-4.3,20.62],
    [4.8,20.62],[center(east),21.0],[bendX,roadY]];
  const controls=seeds.map(([x,y],i)=>[x,i===0||i===seeds.length-1?y:chooseOffset(y,v=>clearance(x,sign*v))]);
  // Hold the line across both faces of the narrow wall rather than cresting
  // over its midpoint. Fairing can then start and finish outside the throat.
  const [gateX,gateY]=controls[2],run=narrow.w/2+.65;
  controls.splice(2,1,[gateX-run,gateY],[gateX+run,gateY]);
  return alignment(controls,(x,y)=>[x,sign*y],sign<0);
}

function arc(cx: number,cy: number,r: number,a: number,b: number){
  const count=Math.ceil(Math.abs(b-a)*r/.11);
  return Array.from({length:count+1},(_,i): Point=>{
    const angle=a+(b-a)*i/count;
    return [cx+r*Math.cos(angle),cy+r*Math.sin(angle)];
  });
}

// Fair the Hermite joins in arc length, with uniform physical weight across
// the closely sampled chicanes. Keep the original terminal thresholds.
function fairAlignment(raw: Point[]) {
  const stations=[0];
  for(let i=1;i<raw.length;i++)
    stations.push(stations[i-1]+Math.hypot(raw[i][0]-raw[i-1][0],raw[i][1]-raw[i-1][1]));
  return raw.map((p,i): Point=>{
    const span=2.5;
    if(stations[i]<=span || stations.at(-1)!-stations[i]<=span)return p;
    let x=0,y=0,weight=0;
    let first=i;
    while(stations[i]-stations[first-1]<=span)first--;
    for(let j=first;stations[j]-stations[i]<=span;j++){
      const k=(1-((stations[j]-stations[i])/span)**2)**3*(stations[j+1]-stations[j-1]);
      x+=k*raw[j][0];y+=k*raw[j][1];weight+=k;
    }
    return [x/weight,y/weight];
  });
}

export function fitFreightRoad(level: SurveyLevel){
  if(level.id!=='street')throw Error('The Stoa freight lane runs at street level');
  const room=corridor(level);
  const bendX=19.6,roadY=21.15,radius=5.2,eastX=bendX+radius,bendY=roadY-radius;
  const spine=[[-bendY,eastX],[-12,25.0],[-8.0,26.5],[-5.4,27.5],[0,27.5],
    [4.6,28.5],[5.6,28.1],[7.0,26.95],[8.5,26.3],[11.6,25.6],[bendY,eastX]];
  const east=spine.map(([y,x],i)=>[y,i===0||i===spine.length-1?x:chooseOffset(x,v=>room(v,y))]);
  const points=fairAlignment(yardApproach(level,1,roadY,bendX,room)
    .concat(arc(bendX,bendY,radius,Math.PI/2,0).slice(1),
      alignment(east,(y,x)=>[x,y],true).slice(1),
      arc(bendX,-bendY,radius,0,-Math.PI/2).slice(1),
      yardApproach(level,-1,roadY,bendX,room).slice(1)));
  let station=0;
  const sections=points.map(([x,y],i)=>{
    const prev=points[Math.max(0,i-1)], next=points[Math.min(points.length-1,i+1)];
    const dx=next[0]-prev[0],dy=next[1]-prev[1],len=Math.hypot(dx,dy);
    station+=Math.hypot(x-prev[0],y-prev[1]);
    const halfWidth=Math.min(1.75,room(x,y)-.14);
    if(halfWidth<.73)throw Error(`Stoa freight lane loses clearance at (${round(x)}, ${round(y)}), usable half-width ${round(halfWidth)} m`);
    return {x,y,s:station,nx:-dy/len,ny:dx/len,halfWidth};
  });
  // Begin each narrowing upstream. A long, gentle taper precedes the pinch
  // even when the actual opening has a sharp, square end.
  for(const direction of [-1,1]){
    let i=direction===1?1:sections.length-2;
    for(;i>=0&&i<sections.length;i+=direction){
      const section=sections[i],previous=sections[i-direction];
      section.halfWidth=Math.min(section.halfWidth,previous.halfWidth+.18*Math.abs(section.s-previous.s));
    }
  }
  // Ease the tangent at both ends of a taper. The 0.18 gradient bound
  // limits this 0.45 m kernel to <0.081 m displacement inside the reserve.
  const widthsBeforeEasing=sections.map(p=>p.halfWidth);
  for(let i=0;i<sections.length;i++){
    let sum=widthsBeforeEasing[i],weight=1;
    for(const direction of [-1,1]) for(let j=i+direction;j>=0&&j<sections.length;j+=direction){
      const q=1-Math.abs(sections[j].s-sections[i].s)/.45;
      if(q<=0)break;
      sum+=q*q*widthsBeforeEasing[j];weight+=q*q;
    }
    sections[i].halfWidth=sum/weight;
  }
  const widths=sections.map(s=>2*s.halfWidth);
  return {sections,length:station,minWidth:Math.min(...widths),maxWidth:Math.max(...widths)};
}

function edgePoints(sections: Section[],side: number,offsets: Map<number, number> | undefined,inset: number) {
  const edge=sections.map(({x,y,nx,ny,s,halfWidth}): Point=>{
    const w=side*(halfWidth+(offsets?.get(s)??0));
    return [x+nx*w,y+ny*w];
  });
  if(!inset)return edge;
  // At a flare the curb tangent differs from the lane tangent. Measure the
  // paint setback perpendicular to the actual curb, including the loading lot.
  return edge.map(([x,y],i): Point=>{
    const a=edge[Math.max(0,i-1)],b=edge[Math.min(edge.length-1,i+1)];
    const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
    return [x+side*inset*dy/length,y-side*inset*dx/length];
  });
}
// Keep the dense stations for clearance/placement. SVG edges share a 6 mm
// chord tolerance, including through a lot flare, independent of plot scale.
function coordinates(pts: Point[]) {
  const output=[pts[0]],tolerance=.006;
  function simplify(lo: number,hi: number){
    const [ax,ay]=pts[lo],[bx,by]=pts[hi],dx=bx-ax,dy=by-ay;
    const length2=dx*dx+dy*dy;
    let furthest=tolerance,index=0;
    for(let i=lo+1;i<hi;i++){
      const [x,y]=pts[i],t=length2?Math.min(1,Math.max(0,((x-ax)*dx+(y-ay)*dy)/length2)):0;
      const delta=Math.hypot(x-ax-t*dx,y-ay-t*dy);
      if(delta>furthest){furthest=delta;index=i;}
    }
    if(index){simplify(lo,index);simplify(index,hi);}
    else output.push(pts[hi]);
  }
  simplify(0,pts.length-1);
  return output.map(([x,y])=>point(x,y)).join('L');
}

export function freightEdges(sections: Section[],{leftOffsets,rightOffsets,inset=0}: Offsets={}){
  return {left:'M'+coordinates(edgePoints(sections,1,leftOffsets,inset)),
    right:'M'+coordinates(edgePoints(sections,-1,rightOffsets,inset))};
}

export function freightOutline(sections: Section[],{leftOffsets,rightOffsets,inset=0}: Offsets={}){
  const a=edgePoints(sections,1,leftOffsets,inset), b=edgePoints(sections,-1,rightOffsets,inset).reverse();
  // Fillet the four terminal corners inside the fitted strip. A flat threshold
  // still spans the yard at each end, without a bulb or projecting square cap.
  const trim=3;
  const corner = (p: Point,q: Point)=>{
    const d=Math.hypot(q[0]-p[0],q[1]-p[1]);
    return point(p[0]+.24*(q[0]-p[0])/d,p[1]+.24*(q[1]-p[1])/d);
  };
  const cap=(end: Point,other: Point)=>`Q${point(...end)} ${corner(end,other)}L${corner(other,end)}Q${point(...other)}`;
  return `M${coordinates(a.slice(trim,-trim))}${cap(a.at(-1)!,b[0])} ${point(...b[trim])}L${coordinates(b.slice(trim+1,-trim))}${cap(b.at(-1)!,a[0])} ${point(...a[trim])}Z`;
}
