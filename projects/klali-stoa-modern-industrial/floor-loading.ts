import type { Point } from '../../compiler/tools/plaza-generator/geometry.ts';
import type { fitFreightRoad, Rect, Section, SurveyLevel } from './floor-road.ts';

export type FreightRoad = ReturnType<typeof fitFreightRoad>;
export type StraightRun = {axis: string; fixed: number; lo: number; hi: number};
type CargoRole = keyof typeof cargoFootprints;
type CargoPosition = {x: number; y: number; role: CargoRole; angle: number};
export type Apron = NonNullable<ReturnType<typeof fitMouth>>;
import { contains, edges } from '../../compiler/tools/plaza-generator/geometry.ts';
import { stoaMetricKit } from '../../compiler/tools/plaza-generator/metric-kit.ts';

export const cargoFootprints = {
  'freight-container':[2.991,2.438], forklift:[3.35,1.6],
  pallets:stoaMetricKit.pallets, 'cooling-unit':[2.65,1.72], 'pump-skid':[1.8,1.12],
} satisfies Record<string, Point>;

const n = (value: number) => Number(value.toFixed(3));
const smooth = (t: number) => {const v=Math.max(0,Math.min(1,t));return v*v*(3-2*v);};
const intersects = (a: Rect,b: Rect) => a.x<b.x+b.w && b.x<a.x+a.w && a.y<b.y+b.h && b.y<a.y+a.h;
const within = (x: number,y: number,r: Rect) => x>=r.x && x<=r.x+r.w && y>=r.y && y<=r.y+r.h;
const inflate = (r: Rect,d: number) => ({x:r.x-d,y:r.y-d,w:r.w+2*d,h:r.h+2*d});
const point = (station: Section,d: number): Point => [station.x-station.nx*d,station.y-station.ny*d];
const extent = (points: Point[]) => {
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  const x=Math.min(...xs),y=Math.min(...ys);
  return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y};
};

// The apron is a change in the right-hand edge of the surveyed road. Its back
// follows a level yard datum. Both transitions arrive with zero widening slope.
function fitMouth(level: SurveyLevel,road: FreightRoad,plate: SurveyLevel['floors'][number],sign: number,depth: number) {
  const central=plate.kind==='forecourt';
  const left=plate.x+(central?2.8:.65), right=plate.x+plate.w-.45;
  const stations=road.sections.filter(p=>p.x>=left && p.x<=right && Math.sign(p.y)===sign && Math.abs(p.ny)>.6);
  if(stations.length<3)return;
  const low=Math.min(stations[0].x,stations.at(-1)!.x),high=Math.max(stations[0].x,stations.at(-1)!.x);
  const span=high-low;
  const ramp=central?6.35:4.5;
  const offsets=new Map<number,number>(),outer=[],inner=[],pours=[];
  const region={x:low-3,y:sign>0?12:-26,w:span+6,h:14};
  const supports=level.floors.filter(f=>intersects(f,region));
  const obstructions=[...level.obstacles,...level.stairs].filter(b=>intersects(b,region));
  // The existing free-standing forecourt post can stand inside the apron.
  // It keeps its collision footprint; its paint collar must fit entirely in the work floor.
  const islands=obstructions.filter(b=>'kind' in b && b.kind==='column' && b.w>=1 && b.h>=1);
  const blocked=obstructions.filter(b=>!islands.includes(b)).map(b=>inflate(b,.08));
  const edgeOfBase=Math.max(Math.abs(plate.y),Math.abs(plate.y+plate.h));
  for(const s of stations){
    const atEdge=point(s,s.halfWidth);
    const target=edgeOfBase-depth;
    const wanted=Math.max(0,(Math.abs(atEdge[1])-target)/Math.abs(s.ny));
    // At a terminal the west end of the granite yard is a full-width working head.
    const west=central?smooth((s.x-low)/ramp):1;
    const taper=west*smooth((high-s.x)/ramp);
    const extra=wanted*taper;
    const tip=point(s,s.halfWidth+extra);
    for(let j=1,count=Math.ceil(extra/.22);j<=count;j++){
      const [x,y]=point(s,s.halfWidth+extra*j/count);
      if(!supports.some(f=>within(x,y,f)) || blocked.some(b=>within(x,y,b)))return;
    }
    offsets.set(s.s,extra);
    inner.push(atEdge);outer.push(tip);
    pours.push(point(s,s.halfWidth+Math.max(0,extra-.24)));
  }
  const polygon=inner.concat(outer.slice().reverse());
  const boundary=edges(polygon);
  const guards=[];
  for(const island of islands){
    const rim=inflate(island,.20);
    const corners=boxCorners(rim);
    if(corners.every(p=>contains(p,boundary)))guards.push(rim);
    else if(corners.some(p=>contains(p,boundary))||contains([island.x+island.w/2,island.y+island.h/2],boundary))return;
  }
  const r=extent(polygon);
  const pourPath='M'+inner.concat(pours.reverse()).map(p=>p.map(n).join(' ')).join('L')+'Z';
  return {r,boundary,pourPath,offsets,guards,cargo:[] as CargoPosition[],marks:[] as Rect[],sign,terminal:!central,w:span,h:Math.max(...offsets.values()),stations:[stations[0].s,stations.at(-1)!.s]};
}

const boxCorners = (r: Rect): Point[] => [[r.x,r.y],[r.x+r.w,r.y],[r.x+r.w,r.y+r.h],[r.x,r.y+r.h]];
function arrangeCargo(a: Apron,roles: (CargoRole | 'pallet-position')[],runs: StraightRun[],canPlace: (r: Rect) => boolean,seed: number) {
  // Brackets are sized from the same body used by the drawing. Reserve space
  // around the entire body, the adjacent walking lines and the road proper.
  for(const role of roles){
    const empty=role==='pallet-position';
    const [w,h]=empty?[1.2,.8]:cargoFootprints[role];
    let best;
    for(let y=Math.ceil((a.r.y+h/2+.45)*4)/4;y<=a.r.y+a.r.h-h/2-.45;y+=.25){
      for(let x=Math.ceil((a.r.x+w/2+.45)*4)/4;x<=a.r.x+a.r.w-w/2-.45;x+=.25){
        const r={x:x-w/2,y:y-h/2,w,h},mark=inflate(r,.15),safe=inflate(mark,.16);
        const samples=boxCorners(safe).concat([[x,safe.y],[x,safe.y+safe.h]]);
        if(!samples.every(p=>contains(p,a.boundary)) || !canPlace(safe))continue;
        if(a.marks.some(m=>intersects(inflate(m,.40),safe)))continue;
        if(runs.some(run=>intersects(safe,run.axis==='h'
          ? {x:run.lo-.5,y:run.fixed-.5,w:run.hi-run.lo+1,h:1}
          : {x:run.fixed-.5,y:run.lo-.5,w:1,h:run.hi-run.lo+1})))continue;
        const last=a.cargo.at(-1);
        const alignment=last?Math.abs(y-last.y)*1.8:0;
        const score=Math.abs(y)+alignment+.06*Math.abs(x-(a.r.x+a.r.w*.62))+
          .03*Math.sin(x+.3*y+seed);
        if(!best || score<best.score)best={x,y,role,angle:a.sign>0?0:180,mark,score};
      }
    }
    if(best){if(best.role !== 'pallet-position')a.cargo.push({...best, role: best.role});a.marks.push(best.mark);}
  }
}

export function fitAprons(road: FreightRoad | null,level: SurveyLevel,seed: number,runs: StraightRun[],canPlace: (r: Rect) => boolean) {
  if(level.id!=='street' || !road)return [];
  const aprons=[];
  for(const plate of level.floors.filter(f=>['forecourt','lane-head'].includes(f.kind))){
    const central=plate.kind==='forecourt',sign=Math.sign(plate.y+plate.h/2);
    const depths=central?[6.3,5.9,5.4,4.9,4.4,3.9]:[3.6,3.2,2.7,2.3,1.9];
    for(const depth of depths){
      const a=fitMouth(level,road,plate,sign,depth);
      if(!a || a.h<1.5)continue;
      const roles: CargoRole[]=central?[sign>0?'freight-container':'cooling-unit','freight-container','pallets','pump-skid']:
        sign>0?['forklift','pallets','pump-skid']:['cooling-unit','pallets','pump-skid'];
      arrangeCargo(a,[...roles,'pallet-position','pallet-position'],runs,canPlace,seed);
      aprons.push(a);
      break;
    }
  }
  return aprons;
}

function brackets(r: Rect){
  const l=.36;
  return boxCorners(r).map(([x,y],i)=>{
    const dx=(i===0||i===3)?l:-l,dy=i<2?l:-l;
    return `M${n(x+dx)} ${n(y)}H${n(x)}v${dy}`;
  }).join('');
}
export function apronDrawing(a: Apron,index: number,id: (name: string) => string){
  const marks=a.marks.map(r=>`<path d="${brackets(r)}" fill="none" stroke="#e6b556" stroke-width=".10"/>`).join('');
  const guards=a.guards.map(r=>`<rect x="${n(r.x)}" y="${n(r.y)}" width="${n(r.w)}" height="${n(r.h)}" rx=".17" fill="url(#${id('hatch')})" stroke="#8c8165" stroke-width=".05"/>`).join('');
  const goods=a.cargo.map(c=>`<use href="#${id('equipment-'+c.role)}" transform="translate(${n(c.x)} ${n(c.y)}) rotate(${c.angle})"/>`).join('');
  // World-aligned pours feather into the travelled strip. The striping and
  // survey post remain in front of the material blend, with a clear outer lip.
  const grade=id('pour-grade-'+index), mask=id('pour-mask-'+index);
  const rear=a.sign>0?a.r.y:a.r.y+a.r.h, lane=rear+a.sign*a.h;
  const finish=`<defs><linearGradient id="${grade}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${n(lane)}" y2="${n(rear)}">
    <stop stop-color="white" stop-opacity="0"/><stop offset=".5" stop-color="white" stop-opacity=".79"/><stop offset="1" stop-color="white"/></linearGradient>
    <mask id="${mask}" maskUnits="userSpaceOnUse" x="${n(a.r.x-.1)}" y="${n(a.r.y-.1)}" width="${n(a.r.w+.2)}" height="${n(a.r.h+.2)}">
    <path d="${a.pourPath}" fill="url(#${grade})"/></mask></defs>
    <rect x="${n(a.r.x-.05)}" y="${n(a.r.y-.05)}" width="${n(a.r.w+.1)}" height="${n(a.r.h+.1)}" mask="url(#${mask})" fill="url(#${id('dock')})" opacity=".74"/>`;
  return `<g><title>${a.sign>0?'North':'South'} ${a.terminal?'receiving head':'transfer apron'} ${index+1}</title>${finish}${guards}${marks}${goods}</g>`;
}
