import {
  abs, add, defineLayer, div, footprint, gt, max, min, mix, mul, normal, sampleData,
  seed, select, smoothstep, sub, valueNoise, vec2, vec3, zoneCoord, zoneExtent, zoneSpan,
} from "@superspec/material/v1";

// Prefer a sill drip or fixing when it overlaps a ledge. The owner's zone has
// the correct origin, plane, and downhill stops through openings.
const fixture = gt(zoneExtent("fixture").x, 0);
const zone = select(fixture, zoneCoord("fixture"), zoneCoord("ledge"));
const extent = select(fixture, zoneExtent("fixture"), zoneExtent("ledge"));
const span = select(fixture, zoneSpan("fixture"), zoneSpan("ledge"));
const drop = max(zone.y, 0);
const along = add(zone.x, mul(zone.z, 11.73));
const position = vec2(along, drop);
const toEnd = min(sub(zone.x, span.x), sub(span.y, zone.x));
const nearEnd = sub(1, smoothstep(0.045, 0.23, toEnd));

// A few irregular strips lose paint where water begins. Their lengths and
// the branching fractures vary independently. The brush tile only frays
// the perimeter and varies exposed mortar, leaving intact paint quiet.
const site = valueNoise(mul(vec2(along, zone.z), vec2(2.35, 27)), seed("spall-sites"));
const activeSite = add(site, mul(select(fixture, 0.23, 0.05), nearEnd));
const sheltered = sub(1, smoothstep(0.35, 0.77,
  valueNoise(mul(vec2(along, zone.z), vec2(0.48, 17)), seed("spall-shelter"))));
const siteThreshold = add(0.77, mul(0.16, sheltered));
const lobe = valueNoise(mul(position, vec2(10.2, 6.8)), seed("spall-lobes"));
const tornStart = mix(0, 0.053, valueNoise(mul(vec2(along, zone.z), vec2(18.7, 31)), seed("spall-origin")));
const reach = min(extent.y, mix(0.07, 0.37, valueNoise(vec2(mul(position.x, 4.8), zone.z), seed("spall-reach"))));
const margin = min(min(sub(drop, tornStart), sub(reach, drop)),
  add(mul(sub(activeSite, siteThreshold), 0.72), mul(sub(lobe, 0.5), 0.12)));
const mask = sampleData("textures/brush-field-soft.png", div(position, 0.62)).x;
const tooth = valueNoise(mul(position, 45), seed("fracture-teeth"));
const lipPatch = sub(1, smoothstep(0.008, 0.047, abs(margin)));
const fracture = add(margin, mul(lipPatch, add(mul(sub(mask, 0.5), 0.072), mul(sub(tooth, 0.5), 0.023))));
const filter = max(0.006, mul(footprint, 0.82));
const primerWidth = mix(0.007, 0.023, lobe);
const exposed = smoothstep(0, filter, fracture);
const peel = smoothstep(sub(0, primerWidth), add(sub(0, primerWidth), filter), fracture);
const wall = sub(1, smoothstep(0.35, 0.75, abs(normal.z)));
// Keep the coat on the zone's end bevel and give the primer an irregular lip.
const coverage = mul(mul(extent.x, wall), mul(smoothstep(0.002, add(0.033, filter), toEnd), peel));
const grit = valueNoise(mul(position, 106), seed("exposed-grains"));
const cement = mul(vec3(0.277, 0.263, 0.238), add(0.92, add(mul(grit, 0.112), mul(mask, 0.044))));
const primer = mul(vec3(0.495, 0.459, 0.372), add(0.86, mul(tooth, 0.25)));
const gritRelief = mul(sub(grit, 0.5), mul(0.00009, sub(1, smoothstep(0.006, 0.018, footprint))));

export default defineLayer({
  name: "Courtyard paint chips and primer lips",
  coverage,
  baseColor: mix(primer, cement, exposed),
  roughness: mix(0.91, mix(0.93, 0.98, grit), exposed),
  height: mix(mul(tooth, 0.00008), add(-0.00055, gritRelief), exposed),
  blend: { height: "add" },
});
