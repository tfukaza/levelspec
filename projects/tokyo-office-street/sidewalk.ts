export const prefix = '@standard/tokyo-office/';
export const tactile = `${prefix}frontage/tactile-paving.geometry.json`;
export const cover = `${prefix}street/utility-cover.geometry.json`;
export const bollard = `${prefix}street/stainless-bollard.geometry.json`;

type Item = { id: string; entry: string; transform: number[][]; parameters?: Record<string, string> };

/** Fit the tactile crossings, ramps, utility covers and bollards to the authored Tokyo street. */
export function buildSidewalk(source: string) {
  let aml = source.replaceAll("\r\n", "\n");
  const items: Item[] = [];
  function replace(match: RegExp, replacement: string | ((match: string, ...groups: string[]) => string)) {
    if (!new RegExp(match.source, match.flags).test(aml)) throw Error(`Expected the Tokyo street AML to match ${match}`);
    aml = typeof replacement === "string" ? aml.replace(match, replacement) : aml.replace(match, replacement);
  }

  function place(id: string, entry: string, position: number[], parameters?: Record<string, string>) {
    items.push({ id, entry, transform: [[1, 0, 0], [0, 1, 0], [0, 0, 1], position], ...(parameters && {parameters}) });
  }

  const paint = `${prefix}road-paint.material.ts`;
  replace(/<material id="street-paint"[^\n]+/, `<material id="street-paint" recipe="${paint}" recipe-mapping="metric" recipe-texel-density="160"/>`);
  replace(/(<profile id="street-surface-plan"[^\n]+)>\n(?: +<hole[^\n]+\n)+ +<\/profile>/, '$1/>');
  replace(/(<slab id="(?:crosswalk-stripe|lane-marking)-\d+"[^\n]+)elevation="-0\.12" thickness="0\.001"/g,
    '$1elevation="-0.118" thickness="0.001"');

  // Both ramps share a clear line west of the Screened Service and Dark Ribbon corners.
  const crossing = { left: 0.55, right: 3.15, center: 1.85, road: 5.83, curb: 6.13, top: 7.63 };
  replace(/(<profile id="crosswalk-stripe-\d+-plan" points=")([^"]+)("\/>)/g,
    (_, opening, outline, close) => opening + outline.replace(/\b(3\.500|6\.800) /g,
      x => `${x.startsWith('3') ? crossing.left : crossing.right} `) + close);
  // The new round cover takes the place of the rectangular cover inside the north ramp.
  replace(/^    <hole points="1\.150 7\.170; 1\.870 7\.170; 1\.870 6\.580; 1\.150 6\.580"\/>\n/m, '');
  replace(/^  <profile id="screened-corner-utilities-rim-plan"[\s\S]+?^  <slab id="screened-corner-utilities-seated-cover"[^\n]+\n/m, '');
  const pitch = 0.3;
  const warningColumns = 5;
  const warningRows = 2;
  const guideRows = 3;
  const tileLeft = crossing.center - warningColumns * pitch / 2;
  const coverRadius = 0.32;
  const fixed = (n: number) => String(Number(n.toFixed(7)));
  const point = (coordinates: number[]) => coordinates.map(fixed).join(' ');
  const points = (outline: number[][]) => outline.map(point).join('; ');
  const street = [];

  for (const [side, sign, material] of [['north', 1, 'honed-walk'], ['south', -1, 'station-setts']] as const) {
    const y = (distance: number) => sign * distance;
    const crossingNotch = [[-3, y(crossing.curb)], [crossing.left, y(crossing.curb)],
      [crossing.left, y(crossing.top)], [crossing.right, y(crossing.top)],
      [crossing.right, y(crossing.curb)], [18 - (sign > 0 ? 1 : 0), y(crossing.curb)]];
    const warningStart = 7.81;
    const guideStart = warningStart + warningRows * pitch;
    const end = guideStart + guideRows * pitch;
    const right = tileLeft + warningColumns * pitch;
    const guideLeft = crossing.center - pitch / 2;
    const guideRight = guideLeft + pitch;
    const tactileOutline = [[tileLeft, y(warningStart)], [right, y(warningStart)],
      [right, y(guideStart)], [guideRight, y(guideStart)], [guideRight, y(end)],
      [guideLeft, y(end)], [guideLeft, y(guideStart)], [tileLeft, y(guideStart)]];
    const center = sign > 0 ? [4.42, 7.14] : [4.38, -6.91];
    const manhole = Array.from({ length: 64 }, (_, i) => {
      const angle = -i * 2 * Math.PI / 64;
      return [center[0] + coverRadius * Math.cos(angle), center[1] + coverRadius * Math.sin(angle)];
    });
    replace(new RegExp(String.raw`  <profile id="${side}-approach-1-plan" points="([^"\n]+)">\n([\s\S]*?)  </profile>`),
      (_, original, existingHoles) => {
        const bounds = original.split('; ').slice(sign > 0 ? 2 : 0, sign > 0 ? 4 : 2);
        if (sign < 0) bounds.reverse();
        const outline = `${points(crossingNotch)}; ${bounds.join('; ')}`;
        return `  <profile id="${side}-approach-1-plan" points="${outline}">\n${existingHoles}  </profile>\n` +
          `  <profile id="${side}-approach-1-paving-plan" points="${outline}">\n${existingHoles}` +
          `    <hole points="${points(tactileOutline)}"/>\n    <hole points="${points(manhole)}"/>\n  </profile>`;
      });
    // Surface insets leave a single continuous collision receiver for the approach.
    replace(new RegExp(`  <slab id="${side}-approach-1"[^\n]+`),
      `  <slab id="${side}-approach-1" profile="${side}-approach-1-plan" elevation="0" thickness="0.22" visible="false"/>\n` +
      `  <slab id="${side}-approach-1-paving" profile="${side}-approach-1-paving-plan" elevation="0" thickness="0.22" material="${material}" collidable="false"/>`);

    replace(new RegExp(`  <box id="${side}-curb"[^\n]+`),
      [[-26, crossing.left], [crossing.right, 224]].map(([left, right], i) =>
        `  <box id="${side}-curb-${i}" position="${point([left, sign > 0 ? crossing.road : y(crossing.curb), -0.12])}" width="${fixed(right - left)}" depth="0.30" height="0.12" material="street-curb"/>`).join('\n'));

    street.push(
      `  <path id="${side}-curb-ramp-axis" points="${point([crossing.center, y(crossing.road), -0.12])}; ${point([crossing.center, y(crossing.top), 0])}"/>`,
      `  <ramp id="${side}-curb-ramp" path="${side}-curb-ramp-axis" width="${fixed(crossing.right - crossing.left)}" thickness="0.18" material="${material}"/>`,
      `  <profile id="${side}-tactile-seat-plan" points="${points(tactileOutline)}"/>`,
      `  <slab id="${side}-tactile-bedding" profile="${side}-tactile-seat-plan" elevation="-0.018" thickness="0.202" material="street-concrete" collidable="false"/>`,
    );
    for (let row = 0; row < warningRows + guideRows; row++) {
      const warning = row < warningRows;
      const columns = warning ? warningColumns : 1;
      const start = warning ? tileLeft : guideLeft;
      const bottom = y(warningStart + (row + (sign < 0 ? 1 : 0)) * pitch);
      for (let column = 0; column < columns; column++) {
        place(`${side}-tactile-${row}-${column}`, tactile, [start + column * pitch, bottom, 0],
          { pattern: warning ? 'warning' : 'directional' });
      }
    }
    place(`${side}-round-utility-cover`, cover, [...center, 0]);
    for (const [i, x] of [0.12, 3.58].entries()) {
      place(`${side}-crossing-bollard-${i}`, bollard, [x, y(6.42), 0]);
    }
  }
  replace(/<\/architecture>/, `${street.join('\n')}\n</architecture>`);
  return {aml, items};
}
