import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { launchBrowser } from "../../../superspec/tools/browser.mjs";
import { readFloorSurvey } from "./floor-survey.mjs";
import { floorParcelManifest } from "./floor-parcels.mjs";
import { drawPlan, views } from "./floor-drawing.mjs";
import { floorTreatment } from "./floor-treatment.mjs";

const {positionals,values}=parseArgs({allowPositionals:true,options:{
  "before-paving":{type:"string"}, "freight-study":{type:"string"}, "previous-freight-study":{type:"string"},
}});
const [outputPath,seedText,reference,previousStreetPath]=positionals;
const out = outputPath ? resolve(outputPath) : fileURLToPath(new URL("../../generated/stoa-floor-atlas/", import.meta.url));
const seed = Number(seedText ?? 17);
const previousStreet = previousStreetPath ? await readFile(previousStreetPath,"utf8") : null;
const previousPaving = values["before-paving"] ? await readFile(values["before-paving"],"utf8") : null;
const artPath=values["freight-study"];
if (!Number.isSafeInteger(seed)) throw Error("Supply an integer floor-layout seed.");
const survey = readFloorSurvey();
const treatments = new Map(survey.levels.map(level=>{
  const floor=floorTreatment(level,{seed});
  if(floor.stats.missing.length) throw Error(`Stoa ${level.name}: disconnected plan links ${JSON.stringify(floor.stats.missing)}`);
  return [level.id,floor];
}));
const plates = Object.fromEntries(Object.keys(views).map(id=>[id,drawPlan(survey,id,treatments)]));
await mkdir(out,{recursive:true});
await writeFile(join(out,"parcels.json"),JSON.stringify(floorParcelManifest(survey),null,2)+"\n");
for(const [id,plan] of Object.entries(plates)) await writeFile(join(out,id+".svg"),plan.svg);

const names = {composite:"All levels",street:"Street",upper:"Upper deck",court:"Sunken court"};
const tabs = Object.keys(views).map(id=>`<button type="button" data-view="${id}" aria-pressed="${id==="composite"}">${names[id]}</button>`).join("");
const templates = Object.entries(plates).map(([id,plan])=>`<template id="plate-${id}">${plan.svg}</template>`).join("");
const css = `
*{box-sizing:border-box}body{margin:0;color:#273d3a;background:#e4e6dc;font:16px/1.45 "DM Sans","Segoe UI",sans-serif}
header{background:#203c39;color:#f8f4e8;border-bottom:5px solid #cdae63;padding:22px clamp(18px,4vw,74px) 20px;display:flex;align-items:baseline;justify-content:space-between;gap:20px}
h1,h2,p{margin:0}h1,h2{font:normal clamp(26px,2.8vw,48px)/1.1 Baskervville,Georgia,serif}h1 span{color:#bcc8b7}
header p,.mono,dt{font:13px/1.5 "IBM Plex Mono",Consolas,monospace}.mono{letter-spacing:.065em;text-transform:uppercase}
main{max-width:1580px;margin:auto;padding:24px clamp(14px,3vw,50px) 36px}.toolbar,.tabs,.toggles{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.toolbar{justify-content:space-between;gap:12px;margin-bottom:14px}
button,.download,a{color:inherit}button{cursor:pointer;font:600 14px "Segoe UI",sans-serif;border:1px solid #adb8aa;background:#f7f7ee;padding:8px 13px;border-radius:3px}
button[aria-pressed=true]{background:#355950;color:white;border-color:#355950}button:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid #ae722b;outline-offset:2px}
.toggles{gap:14px;font-size:14px}.toggles label{display:flex;gap:5px;align-items:center;cursor:pointer}input{accent-color:#325b50}
.layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(234px,28%);background:#f6f3e9;border:1px solid #b5beaf}
.drawing{position:relative;min-width:0;align-self:start;background:#f6f3e9}.scroll{max-height:88vh;overflow:auto;text-align:center}.plot{width:min(100%,calc(88vh * .984));margin:auto}.plot.enlarged{width:max(1100px,145%);margin:0}.plot svg{display:block;width:100%;height:auto}
aside{border-left:1px solid #b6c0b4;padding:clamp(16px,2.2vw,36px);background:#f0f1e7}aside h2{font-size:clamp(24px,2.3vw,40px);margin:6px 0 14px}aside p.note{max-width:35ch;color:#40564e}aside section{border-top:1px solid #c5cec0;margin-top:23px;padding-top:14px}aside h3{font-size:15px;margin:0 0 8px}
.key{display:grid;grid-template-columns:25px 1fr;gap:7px 10px;font-size:14px;align-items:center}.swatch{display:inline-block;width:23px;height:12px;border:1px solid #677b6c}
.swatch.structure{background:repeating-linear-gradient(135deg,#e3e5da 0 3px,#9eac9f 3px 4px)}
.swatch.stair{background:repeating-linear-gradient(to right,#e5d0ae 0 3px,#ac8a5f 3px 4px)}
.swatch.plant{background:#9bad8d}.swatch.datum{background:#e4e8dc}.download{display:inline-block;margin:6px 12px 0 0;font-size:14px;text-underline-offset:3px}
.metric{display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:1px solid #d5dacd;padding:6px 0}.metric span:first-child{font-size:14px}.metric span:last-child{font:14px Consolas,monospace}
.zoom{position:absolute;right:10px;bottom:9px;padding:6px 9px;background:#f6f3e9}
@media(max-width:800px){header{padding:16px}header p{font-size:11px}.layout{grid-template-columns:1fr}aside{border:0;border-top:1px solid #b6c0b4}aside p.note{max-width:65ch}.plot{width:100%}.scroll{max-height:80vh}.toggles{gap:8px}.toolbar{align-items:start}button{padding:7px 9px}.plot.enlarged{width:850px}.zoom{position:static;margin:4px 12px 12px}}
`;
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stoa · Industrial floor atlas</title><style>${css}</style>
<header><h1>Stoa <span>/</span> Industrial floor atlas</h1><p>64 × 64 m &nbsp;·&nbsp; North up</p></header>
<main><div class="toolbar"><nav class="tabs" aria-label="Plan elevation">${tabs}</nav><div class="toggles">
<label><input id="survey" type="checkbox">Survey only</label><label><input id="route" type="checkbox">Circulation overlay</label><label><input id="labels" type="checkbox" checked>Place names</label></div></div>
<div class="layout"><div class="drawing"><div class="scroll"><div class="plot"></div></div><button class="zoom" aria-pressed="false">Enlarge plan</button></div>
<aside><p class="mono" id="datum"></p><h2 id="title"></h2><p class="note" id="note"></p>
<section><h3>Surveyed geometry</h3><div id="metrics"></div></section>
<section><h3>Reading the plan</h3><div class="key"><i class="swatch structure"></i><span>Solid building or boundary</span><i class="swatch stair"></i><span>Stairs · arrow points uphill</span><i class="swatch plant"></i><span>Planted bed</span><i class="swatch datum"></i><span>Other floor in this projection</span></div></section>
<section><a class="download" id="download" download>Download this SVG</a><a class="download" href="parcels.json" download>Download plaza pieces for the editor</a><a class="download" href="connections.png">Trace all seven stairs</a><a class="download" href="comparison.png">Compare with survey</a>${reference?'<a class="download" href="forecourt-study.png">Compare with port concept</a>':''}${reference&&previousStreet?'<a class="download" href="road-revision.png">See the road revision</a>':''}${reference&&previousPaving?'<a class="download" href="paving-study.png">Inspect the striped paving</a>':''}${artPath?'<a class="download" href="freight-style-study.png">See the AI freight study</a>':''}</section></aside></div></main>
${templates}<script>
const views=${JSON.stringify(views)}, facts=${JSON.stringify(Object.fromEntries(Object.keys(views).map(id=>{
 const lv=survey.levels.filter(l=>id==="composite"||id===l.id);
 return [id,[lv.flatMap(l=>l.floors).length,id==="composite"?survey.stairs.length:lv[0].stairs.length]];})))};
const q=s=>document.querySelector(s);
function updateLayers(){const svg=q(".plot svg");svg.classList.toggle("survey-only",q("#survey").checked);svg.classList.toggle("show-routes",q("#route").checked);svg.classList.toggle("unlabelled",!q("#labels").checked);q("#route").disabled=q("#survey").checked;}
function choose(id){const v=views[id];q(".plot").replaceChildren(q("#plate-"+id).content.cloneNode(true));q("#title").textContent=v.title;q("#datum").textContent=v.datum;q("#note").textContent=v.note;
q("#metrics").innerHTML=[["Floor plates",facts[id][0]],["Stair flights",facts[id][1]]].map(([k,v])=>'<div class="metric"><span>'+k+'</span><span>'+v+'</span></div>').join("");q("#download").href=id+".svg";
document.querySelectorAll("[data-view]").forEach(b=>b.setAttribute("aria-pressed",b.dataset.view===id));updateLayers();}
document.querySelectorAll("[data-view]").forEach(b=>b.onclick=()=>choose(b.dataset.view));q("#survey").onchange=q("#route").onchange=q("#labels").onchange=updateLayers;
q(".zoom").onclick=()=>{let large=q(".plot").classList.toggle("enlarged");q(".zoom").setAttribute("aria-pressed",large);q(".zoom").textContent=large?"Fit plan":"Enlarge plan";if(!large)q(".scroll").scrollTo(0,0)};
choose("composite");</script></html>`;
await writeFile(join(out,"index.html"),html);

const browser=await launchBrowser();
try{
  const page=await browser.newPage({viewport:{width:1440,height:1120}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(pathToFileURL(join(out,"index.html")).href);
  // Exercise every elevation and both comparison layers through the delivered viewer.
  for(const id of Object.keys(views)){
    await page.locator(`[data-view="${id}"]`).click();
    await page.locator("#survey").check();
    if(!await page.locator(".plot svg.survey-only").count()) throw Error("Survey switch failed");
    await page.locator("#survey").uncheck();
    await page.locator("#route").check();
    if(!await page.locator(".plot svg.show-routes .routes").first().isVisible()) throw Error("Route switch failed for "+id);
    await page.locator("#route").uncheck();
  }
  await page.locator("[data-view=composite]").click();
  await page.locator(".zoom").click();
  await page.locator(".plot.enlarged").waitFor();
  await page.locator(".zoom").click();
  if(errors.length) throw Error(errors.join("\n"));
  // Each plate lives in its own image document so SVG ids and pattern origins are independent.
  const image = (svg,alt) => `<img alt="${alt}" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}">`;
  const sheet = async (name,title,caption,panels,size) => {
    await page.setViewportSize({width:size,height:940});
    await page.setContent(`<!doctype html><style>*{box-sizing:border-box}body{margin:0;background:#f6f3e9;color:#293f3b;font:16px "Segoe UI",sans-serif}main{border-top:8px solid #294640;padding:22px 24px 16px}header,footer,figcaption{display:flex;justify-content:space-between;align-items:baseline;gap:14px}h1{font:42px Georgia,serif;margin:0}header span,footer{font:16px Consolas,monospace}section{display:grid;grid-template-columns:repeat(${panels.length},minmax(0,1fr));margin-top:14px;border-top:1px solid #86988a}figure{margin:0;padding:9px 0 0}figure+figure{border-left:1px solid #c6cec0}figcaption{padding:0 16px;font-weight:600}img{width:100%;display:block}footer{border-top:1px solid #acb8a9;padding-top:9px}</style><main><header><h1>${title}</h1><span>Stoa · 64 × 64 m</span></header><section>${panels.map(([label,svg])=>`<figure><figcaption>${label}</figcaption>${image(svg,label)}</figure>`).join("")}</section><footer>${caption}</footer></main>`);
    await page.locator("img").evaluateAll(imgs=>Promise.all(imgs.map(img=>img.decode())));
    await page.locator("main").screenshot({path:join(out,name)});
  };
  await sheet("whole-map.png","Industrial floor plan","Composite cutaway · Stair arrows point uphill.",[["All elevations",plates.composite.svg]],1370);
  await sheet("levels.png","Stoa by elevation","North up · Common scale across all three drawings.",["court","street","upper"].map(id=>[views[id].title+"  /  "+views[id].datum,plates[id].svg]),2440);
  await sheet("connections.png","How the floors connect","Teal lines trace walking connections · Match stair letters across levels · Brown arrows point uphill.",["court","street","upper"].map(id=>[
    views[id].title+"  /  "+views[id].datum,plates[id].svg.replace("<svg ",'<svg class="show-routes unlabelled" '),
  ]),2500);
  await sheet("comparison.png","Street level","Registered to the same survey · ±0.0 m",[
    ["Surveyed floor & obstacles",plates.street.svg.replace("<svg ",'<svg class="survey-only" ')],
    ["Procedural port floor",plates.street.svg]
  ],1820);
  if(reference){
    const bytes=await readFile(reference);
    const w=bytes.readUInt32BE(16), h=bytes.readUInt32BE(20);
    const referenceCrop=(x,y,width,height)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${w*x} ${h*y} ${w*width} ${h*height}"><image width="${w}" height="${h}" href="data:image/png;base64,${bytes.toString("base64")}"/></svg>`;
    const concept=referenceCrop(.058,.17,.885,.70);
    const forecourt=svg=>svg.replace('viewBox="-36 -36.6 72 73.2"','class="unlabelled" viewBox="-32 -32 64 23"');
    const crop=forecourt(plates.street.svg);
    await sheet("forecourt-study.png","North freight yard","Concept and measured layout · North up · Existing walls and stair landings retained.",[
      ["AI freight-apron reference",concept],["Generated on the Stoa survey",crop],
    ],1860);
    if(previousStreet) await sheet("road-revision.png","Freight road and loading yard","The two Stoa plans share the same scale, survey and orientation.",[
      ["Port concept",concept],["Previous procedural plan",forecourt(previousStreet)],["Revised procedural plan",crop],
    ],2550);
    if(previousPaving) {
      const detail=svg=>svg.replace('viewBox="-36 -36.6 72 73.2"','class="unlabelled" viewBox="-12 -19 23 17"');
      await sheet("paving-study.png","North hall frontage","The measured plans share the same scale. The center doorway meets the north forecourt.",[
        ["Freight concept · paving detail",referenceCrop(.39,.274,.52,.31)],
        ["Previous Stoa paving",detail(previousPaving)],["Revised entrance paving",detail(plates.street.svg)],
      ],2160);
    }
  }
  if(artPath) {
    const conceptImage=async path=>{
      const art=await readFile(path);
      const w=art.readUInt32BE(16),h=art.readUInt32BE(20);
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><image width="${w}" height="${h}" href="data:image/png;base64,${art.toString("base64")}"/></svg>`;
    };
    const image=await conceptImage(artPath);
    const plan=plates.composite.svg.replace('viewBox="-36 -36.6 72 73.2"','class="unlabelled" viewBox="-33 -33 66 66"');
    await sheet("freight-style-study.png","Stoa as a freight yard","North up · The concept can move minor walls. The surveyed plan retains their measured positions.",[
      ["AI freight-road proposal",image],["Procedural plan on the Stoa survey",plan],
    ],2080);
    if(values["previous-freight-study"]) await sheet("road-and-ground-comparison.png","Freight road alignment","Follow the northern loading apron around the east side to the southern service yard.",[
      ["Earlier AI study",await conceptImage(values["previous-freight-study"])],["Revised AI study",image],
    ],2080);
  }
}finally{await browser.close();}
console.log(out);
