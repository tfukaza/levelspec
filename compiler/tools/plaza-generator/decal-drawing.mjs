import { storageCorner } from "./metric-kit.mjs";

// Definitions are authored in meters. Rotations, extent, bay numbers and site
// coordinates belong to the instances and never affect a tile's identity.
export const safetyYellow = "#e5aa32";
const num = value => Number(value.toFixed(5));
const corner = "yard-paint-corner";
const hatch = "yard-paint-diagonal";
const grating = "yard-steel-grating";
const socket = "yard-shore-socket";

const definitions = {
  "storage-corners": `<path id="${corner}" d="M0 0h${storageCorner.reach}v.10H.10V${storageCorner.reach}H0Z" fill="${safetyYellow}" stroke="#9b742e" stroke-width=".013"/>`,
  "clearance-hatch": `<pattern id="${hatch}" width=".56" height=".56" patternUnits="userSpaceOnUse">
    <path d="M-.28 .28l.56-.56M0 .56L.56 0m-.28 .84l.56-.56" fill="none" stroke="${safetyYellow}" stroke-width=".077"/></pattern>`,
  "shore-socket": `<g id="${socket}"><rect x="-.24" y="-.24" width=".48" height=".48" rx=".025" fill="#b8bcb4" stroke="#606d64" stroke-width=".032"/>
    <path d="M-.16 -.16h.32v.32h-.32ZM.045 -.117l-.10 .124h.082l-.072 .12" fill="none" stroke="#59675f" stroke-width=".032"/></g>`,
  "bridge-grating": `<pattern id="${grating}" width=".72" height=".42" patternUnits="userSpaceOnUse">
    <rect width=".72" height=".42" fill="#c3c9c3"/><path d="M.09 0v.42m.18 0V0m.18 0v.42m.18 0V0" stroke="#737d76" stroke-width=".066"/>
    <path d="M0 .05h.72" stroke="#e4e7dd" stroke-width=".05"/></pattern>`,
};

export function decalDefinitions(decals) {
  return [...new Set(decals.map(decal => decal.asset))].map(asset => definitions[asset] ?? "").join("");
}

export function drawDecal({ asset, center: [x, y], rotationRadians, size: [w, h], number, label, corners }) {
  const degrees = -rotationRadians * 180 / Math.PI;
  const box = `x="${num(-w / 2)}" y="${num(-h / 2)}" width="${num(w)}" height="${num(h)}"`;
  let ink;
  if (asset === "storage-corners") {
    ink = storageCorner.signs.map(([dx, dy], index) => {
      if (corners && !corners.includes(index)) return "";
      return `<use href="#${corner}" transform="translate(${num(dx*w/2)} ${num(-dy*h/2)}) rotate(${270 - 90 * index})"/>`;
    }).join("");
  } else if (asset === "clearance-hatch") {
    ink = `<rect ${box} fill="#85877d" opacity=".18"/><rect ${box} fill="url(#${hatch})" stroke="${safetyYellow}" stroke-width=".05"/>`;
  } else if (asset === "shore-socket") {
    ink = `<use href="#${socket}"/>`;
  } else if (asset === "bridge-grating") {
    ink = `<rect ${box} fill="url(#${grating})" stroke="#56645f" stroke-width=".085"/>
      <path d="M${num(-w/2)} ${num(-h/2+.14)}h${num(w)}m0 ${num(h-.28)}h${num(-w)}" stroke="#edf0e6" stroke-width=".075" fill="none"/>`;
  } else if (asset === "bay-number") {
    // Face the near side of the drawing even when a bay was fitted in reverse.
    const turn = Math.cos(rotationRadians) < -1e-6 || Math.abs(Math.cos(rotationRadians)) <= 1e-6 && Math.sin(rotationRadians) < 0 ? 180 : 0;
    const text = String(label ?? String(number).padStart(2, "0")).replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    ink = `<g transform="rotate(${turn})"><path d="M-.56 -.25v.5" stroke="${safetyYellow}" stroke-width=".09"/>
      <text x=".06" y=".24" text-anchor="middle" font-family="monospace" font-size=".69" font-weight="bold" fill="#5a635c">${text}</text></g>`;
  } else return "";
  return `<g data-decal="${asset}" transform="translate(${num(x)} ${num(-y)}) rotate(${num(degrees)})">${ink}</g>`;
}
