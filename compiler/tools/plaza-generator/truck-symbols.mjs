// The rear bumper is at x=0, the cab faces +X, and the chassis centreline is y=0.
// The two trucks share full-size cab and axle parts; drawing units are metres.
const truckParts = `<g id="yard-truck-axle" stroke="#35433f" stroke-width=".045">
    <path d="M0 -1.07v2.14" fill="none" stroke-width=".12"/>
    <rect x="-.46" y="-1.215" width=".92" height=".30" rx=".09" fill="#4a5350"/>
    <rect x="-.46" y=".915" width=".92" height=".30" rx=".09" fill="#4a5350"/>
    <path d="M-.31 -1.14h.62M-.31 1.14h.62" fill="none" stroke="#78807a" stroke-width=".035"/>
  </g>
  <g id="yard-truck-cab" stroke="#34473f" stroke-width=".045" stroke-linejoin="round">
    <path d="M.08 -.96Q.08 -1.09 .24 -1.09H1.87Q2.23 -1.07 2.31 -.83V.83Q2.23 1.07 1.87 1.09H.24Q.08 1.09 .08 .96Z" fill="currentColor"/>
    <path d="M.24 -.91H1.57L1.70 -.77V.77l-.13 .14H.24Z" fill="#c6c9b7"/>
    <path d="M1.64 -.89L1.97 -.94Q2.12 -.86 2.15 -.67V.67Q2.12 .86 1.97 .94L1.64 .89Q1.83 0 1.64 -.89Z" fill="#516966"/>
    <path d="M1.80 -.72Q1.93 0 1.80 .72" stroke="#b1c6bb" stroke-width=".04" fill="none"/>
    <path d="M2.24 -.79V.79M.24 -1.02H1.42M.24 1.02H1.42" stroke-width=".035" fill="none"/>
    <path d="M.70 -.42h.52v.84H.70Z" fill="#abb5a6" stroke-width=".035"/>
    <path d="M.79 -.29h.33m-.33 .15h.33m-.33 .15h.33m-.33 .15h.33" fill="none" stroke-width=".025"/>
    <path d="M1.72 -1.05l-.03 -.12h-.18m.21 2.22-.03 .12h-.18" fill="none"/>
    <path d="M1.45 -1.18h.22M1.45 1.18h.22" stroke-width=".105" stroke-linecap="round"/>
    <path d="M2.18 -.83v.18m0 1.30v.18" stroke="#e3d9ac" stroke-width=".075"/>
  </g>`;

const axle = station => `<use href="#yard-truck-axle" x="${station}"/>`;

const rigid = `<symbol id="yard-rigid-truck" viewBox="0 -1.25 10 2.5" preserveAspectRatio="none">
  <g stroke="#3c4d47" stroke-width=".055" stroke-linejoin="round">
    <rect x=".08" y="-.68" width="9.74" height="1.36" rx=".12" fill="#5c6962"/>
    ${axle(1.71)}${axle(3.02)}${axle(9.03)}
    <rect x=".11" y="-1.105" width="7.12" height="2.21" rx=".045" fill="#d3d1bf"/>
    <path d="M.28 -1.00h6.78v2.00H.28Z" fill="#c6c9ba" stroke-width=".035"/>
    <path d="M1.65 -.96V.96M3.00 -.96V.96M4.34 -.96V.96M5.70 -.96V.96" stroke="#9baba1" stroke-width=".027"/>
    <path d="M.30 -.86H7M.30 .86H7" stroke="#e0e2d2" stroke-width=".045"/>
    <path d="M.09 -.98V.98M.06 -.74h.16m-.16 1.48h.16" fill="none" stroke-width=".055"/>
    <rect x="7.33" y="-.85" width=".34" height="1.7" rx=".045" fill="#88988e"/>
    <use href="#yard-truck-cab" x="7.64" color="#818f7a"/>
  </g></symbol>`;

// A 40-foot intermodal box rides on the skeletal trailer. Its four castings
// and close-spaced roof flutes distinguish it from the rigid truck's box body.
const ribs = Array.from({length: 39}, (_, i) => `M${(.64 + i * .297).toFixed(3)} -.92v1.84`).join("");
const castings = [.40, 12.27].flatMap(x => [-1.06, 1.06].map(y =>
  `<rect x="${x - .07}" y="${y - .06}" width=".14" height=".12" rx=".015" fill="#c0b8a1"/>`)).join("");
const articulated = `<symbol id="yard-articulated-truck" viewBox="0 -1.275 16.5 2.55" preserveAspectRatio="none">
  <g stroke="#394942" stroke-width=".05" stroke-linejoin="round">
    <rect x=".06" y="-.91" width="12.68" height="1.82" rx=".08" fill="#616c65"/>
    ${axle(1.37)}${axle(2.52)}${axle(3.67)}${axle(11.89)}${axle(13.11)}${axle(15.54)}
    <path d="M10.94 -.64h4.49V.64h-4.49Z" fill="#69766d"/>
    <path d="M12.02 -.73q.77 -.22 .96 .43l-.24 .30 .24 .30q-.19 .65-.96 .43Z" fill="#43524e"/>
    <rect x="13.26" y="-.96" width=".62" height=".48" rx=".07" fill="#b1b7a9"/>
    <rect x="13.23" y=".48" width=".69" height=".48" rx=".07" fill="#95a49b"/>
    <path d="M13.43 -.95v.46m.25 -.46v.46M13.39 .50v.42m.34 -.42v.42" stroke-width=".035"/>
    <path d="M.22 -1.14h12.19v2.28H.22Z" fill="#a37360"/>
    <path d="M.38 -1h11.88v2H.38Z" fill="#b98970"/>
    <path d="${ribs}" fill="none" stroke="#956953" stroke-width=".057"/>
    <path d="M.52 -1.075h11.58M.52 1.075h11.58" stroke="#d3a98b" stroke-width=".04"/>
    ${castings}
    <use href="#yard-truck-cab" x="14.13" color="#7e9999"/>
  </g></symbol>`;

const symbols = new Map([["rigid-truck", rigid], ["articulated-truck", articulated]]);

export function truckDefinitions(props) {
  const roles = new Set(props.map(prop => prop.role));
  const drawings = [...symbols].filter(([role]) => roles.has(role)).map(([, symbol]) => symbol);
  return drawings.length ? truckParts + drawings.join("") : "";
}

export function truckSymbolId(role) {
  return symbols.has(role) ? `yard-${role}` : undefined;
}
