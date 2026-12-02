import { sharedFloorDefinitions } from "./floor-treatment.mjs";

const paper = "#f6f3e9";
const ink = "#263c3b";
export const views = {
  composite: {title:"Composite plan", datum:"All elevations", note:"Follow the two forecourts around the hall. The bridge crosses the east lane overhead. Select Street to see the passage beneath it."},
  street: {title:"Street & forecourts", datum:"±0.0 m", note:"The north and south yards feed the east colonnade. The central cross passage runs beneath the stair landing and the upper bridge."},
  upper: {title:"Bridge & galleries", datum:"+3.5 m", note:"From the west stair landing, cross the upper hall and the 16 m bridge to the east terrace. Two more stairs descend at its far ends."},
  court: {title:"Sunken west court", datum:"−2.0 m", note:"Three stairs rise from this planted court. The wide north and south flights reach the forecourts. The narrower east flight leads into the hall passage."},
};

const esc = text => String(text).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll('"',"&quot;");
const rect = (r, attrs="") => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" ${attrs}/>`;
const footprint = rects => rects.map(r => `M${r.x} ${r.y}h${r.w}v${r.h}h-${r.w}Z`).join("");
const label = (x,y,value,size=.85,attrs="") => `<text x="${x}" y="${y}" font-size="${size}" ${attrs}>${esc(value)}</text>`;
const layer = (kind,svg) => `<g class="${kind}">${svg}</g>`;

function symbols() {
  return `<pattern id="site-grid" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M0 4V0H4" fill="none" stroke="#d5d8ce" stroke-width=".045"/></pattern>
  <pattern id="mass" width=".74" height=".74" patternUnits="userSpaceOnUse"><rect width=".74" height=".74" fill="#e6e6dc"/><path d="M-.1 .1L.1 -.1M0 .74L.74 0M.64 .84L.84 .64" stroke="#b4bcb0" stroke-width=".07"/></pattern>
  <pattern id="soil" width=".47" height=".42" patternUnits="userSpaceOnUse"><rect width=".47" height=".42" fill="#97aa88"/><path d="M.05 .11l.09 .07m.13 .13l.1 -.10" fill="none" stroke="#546e51" stroke-width=".055"/></pattern>
  <g id="tree"><path d="M0 1.22Q-.39 1.48 -.65 1.12Q-1.16 1.16 -1.15 .68Q-1.6 .38 -1.26 .02Q-1.53 -.45 -1.03 -.68Q-1.12 -1.21 -.55 -1.15Q-.2 -1.53 .14 -1.23Q.61 -1.48 .82 -1.03Q1.37 -.99 1.22 -.52Q1.58 -.13 1.25 .17Q1.49 .62 1.02 .82Q.87 1.38 .44 1.14Z" stroke="#495f4a" stroke-width=".09" fill="#9eb18b"/><path d="M-1.05 .22Q-.72 .37 -.58 .8M.23 -1.06Q.61 -.76 .81 -.8M.73 .74Q.83 .45 1.1 .36M-.91 -.59l.28 .08M-.37 -.14q.16 .23 .37 .2m.16 .42q.16 -.18 .36 -.22" fill="none" stroke="#6d896a" stroke-width=".085"/></g>`;
}

function obstacle(r) {
  const base = `stroke="${ink}" stroke-width=".085"`;
  const x = r.x + .13, y = r.y + .13, w = Math.max(0,r.w-.26), h = Math.max(0,r.h-.26);
  let shape;
  if (r.kind === "planter") {
    shape = rect(r,`${base} fill="#cfcebb"`) + rect({x,y,w,h},'fill="url(#soil)" stroke="#65795e" stroke-width=".06"');
  } else if (r.kind === "crate" || r.kind === "bench") {
    shape = rect(r,`${base} fill="${r.material==="wood"?"#b29b79":"#829997"}"`);
    const vertical = r.h > r.w;
    for(let i=1;i<=3;i++) {
      const path = vertical ? `M${x+w*i/4} ${y}v${h}` : `M${x} ${y+h*i/4}h${w}`;
      shape += `<path d="${path}" stroke="#536461" stroke-width=".055"/>`;
    }
  } else {
    const finish = {teal:"#729290", orange:"#b28b6d", yellow:"#b7a16b", blue:"#7c939f", dark:"#636f6b"};
    shape = rect(r,`${base} fill="${finish[r.material] ?? (r.kind==="column"?"#738383":"#939c91")}"`);
  }
  return `<g><title>${esc(r.kind)} · ${esc(r.id)}</title>${shape}</g>`;
}

function flight(s, letter) {
  const acrossX = Math.abs(s.high[0]-s.low[0]) > Math.abs(s.high[1]-s.low[1]);
  // Draw the single nosing of each visible tread, not all four sides of both adjacent rectangles.
  const lines = s.treads.map(t=>acrossX ? `M${t.x} ${t.y}v${t.h}` : `M${t.x} ${t.y}h${t.w}`).join("");
  const dx=s.high[0]-s.low[0], dy=s.high[1]-s.low[1], angle=Math.atan2(dy,dx)*180/Math.PI;
  const arrow = `<g transform="translate(${(s.high[0]+s.low[0])/2} ${(s.high[1]+s.low[1])/2}) rotate(${angle})"><path d="M-.98 0H.9m-.54 .42L.9 0 .36 -.42" fill="none" stroke="#f6eee1" stroke-width=".42"/><path d="M-.98 0H.9m-.54 .42L.9 0 .36 -.42" fill="none" stroke="#80472e" stroke-width=".15"/></g>`;
  const tagX=s.x+s.w/2+(acrossX?0:.87), tagY=s.y+s.h/2+(acrossX?.87:0);
  const tag=`<g class="routes" transform="translate(${tagX} ${tagY}) scale(1 -1)"><circle r=".53" fill="#245650" stroke="#fcf6e5" stroke-width=".09"/>${label(0,.27,letter,.77,'fill="white" text-anchor="middle" font-family="monospace"')}</g>`;
  return `<g><title>Stair ${letter} · ${esc(s.name)} · arrow points uphill</title>${rect(s,'fill="#e6d2ad" stroke="#645d4e" stroke-width=".1"')}<path d="${lines}" stroke="#a18a65" stroke-width=".055"/>${arrow}${tag}</g>`;
}

function collar(id) {
  const {datum} = views[id];
  let ticks="";
  for (let coord=-32;coord<=32;coord+=4) {
    const long=coord%16===0, tick=long?.46:.25;
    ticks+=`<path d="M${coord} -32.65v-${tick}M-32.65 ${-coord}h-${tick}" stroke="#708078" stroke-width=".085"/>`;
    if(long) ticks+=label(coord,-33.57,coord,.7,'text-anchor="middle"')+label(-33.65,-coord+.23,coord,.7,'text-anchor="end"');
  }
  return `<g font-family="Consolas, monospace" fill="#536960">${ticks}
  ${label(-32,35.1,datum,.94)}<g transform="translate(17.5 34.35)"><path d="M0 0h5v.42H0zM5 0h5v.42H5z" fill="none" stroke="${ink}" stroke-width=".08"/><path d="M0 0h5v.42H0z" fill="${ink}"/>${label(10.45,.49,"10 m",.8)}</g>
  <path d="M32.2 -34.2v-1.75m-.44 .85.44-.85.44.85" stroke="${ink}" stroke-width=".13" fill="none"/>${label(31.2,-34.4,"N",.8)}</g>`;
}

// Labels sit over the surveyed solid blocks. Their leader dots mark the floor being described.
function annotations(id) {
  const notes=[];
  if(id==="court" || id==="composite") notes.push([-14.6,7.5,-21.2,6.2,"West court","−2.0 m"]);
  if(id==="upper" || id==="composite") {
    notes.push([-14.6,-7.5,-5.1,-5.3,"Upper hall","+3.5 m"]);
    notes.push([15,7.6,16.7,.8,"Footbridge","+3.5 m"]);
    notes.push([15.3,-7.5,25.1,-4.1,"East terrace","+3.5 m"]);
  }
  if(id==="street") notes.push([-14.6,-7.5,-5.5,-4.5,"Lower hall","±0.0 m"],[-14.6,7.5,-7.7,0,"Passage","under landing"]);
  if(id==="street" || id==="composite") notes.push([15.7,12.1,21.2,5.4,"East lane","under bridge"]);
  return `<g class="annotations" font-family="Segoe UI, sans-serif" text-anchor="middle" fill="${ink}">${notes.map(([x,y,tx,ty,name,datum])=>{
    const sign=Math.sign(tx-x), edge=x+sign*3;
    return `<path d="M${edge} ${-y}h${sign*.42}L${tx} ${-ty}" fill="none" stroke="#4e6159" stroke-width=".095"/><circle cx="${tx}" cy="${-ty}" r=".15" fill="#38554b"/>
    <rect x="${x-3.05}" y="${-y-1.07}" width="6.1" height="2.10" rx=".16" fill="#f5f3e9" stroke="#9baa9b" stroke-width=".07"/>
    ${label(x,-y-.1,name,.80,'font-weight="600"')}${label(x,-y+.68,datum,.57,'font-family="Consolas, monospace"')}`;
  }).join("")}</g>`;
}

export function drawPlan(survey, id, treatments) {
  const visible = survey.levels.filter(l => id==="composite" || id===l.id).sort((a,b)=>a.z-b.z);
  let defs=symbols()+sharedFloorDefinitions, content="";
  const city=footprint(survey.context);
  const allFloors=footprint(survey.levels.flatMap(l=>l.floors));
  const context=`<path d="${allFloors}" fill="#e6e9de" stroke="#bcc5b9" stroke-width=".12"/><path d="${city}" fill="none" stroke="#939e92" stroke-width=".19"/><path d="${city}" fill="url(#mass)"/>`;
  for(const level of visible){
    const treatment=treatments.get(level.id);
    const d=footprint(level.floors);
    defs+=treatment.defs+`<clipPath id="clip-${level.id}"><path d="${d}"/></clipPath>`;
    const overpass = id==="composite" && level.id==="upper";
    content+=`<g data-elevation="${level.id}">${overpass?`<path d="${d}" transform="translate(.27 -.35)" fill="#284c4a" opacity=".25"/>`:""}<path d="${d}" fill="#dde0d0" stroke="${overpass?"#375c58":ink}" stroke-width="${overpass?.31:.17}"/><path d="${d}" fill="#dde0d0"/>
    <g clip-path="url(#clip-${level.id})">${layer("treatment",treatment.surface+treatment.paint)}</g>`;
    for(const s of level.stairs) {
      if(id!=="composite" || level.id===s.to) content+=flight(s,String.fromCharCode(65+survey.stairs.indexOf(s)));
    }
    content+=level.obstacles.filter(o=>!["building","perimeter"].includes(o.kind)).map(obstacle).join("");
    content+=level.trees.map((t,i)=>`<use href="#tree" transform="translate(${t.x} ${t.y}) rotate(${i*67}) scale(${t.kind==="mature"?1:.74})"/>`).join("");
    content+=`<g class="routes" clip-path="url(#clip-${level.id})">${treatment.routes}</g></g>`;
  }
  return {svg:`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-36 -36.6 72 73.2" role="img" aria-label="Stoa, ${esc(views[id].title)}">
  <style>.routes{display:none}.show-routes .routes{display:inline}.survey-only .treatment,.survey-only .routes,.unlabelled .annotations{display:none}</style>
  <defs>${defs}</defs><rect x="-36" y="-36.6" width="72" height="73.2" fill="${paper}"/><rect x="-32.5" y="-32.5" width="65" height="65" fill="url(#site-grid)"/>
  <g transform="scale(1 -1)">${context}${content}</g>${annotations(id)}${collar(id)}</svg>`};
}
