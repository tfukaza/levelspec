import {
  add, defineLayer, div, featureDistance, footprint, max, min, mix, mul, normal, object, param,
  seed, select, smoothstep, sub, valueNoise, vec2, vec3, zoneCoord, zoneExtent, zoneSpan, abs, gt,
} from "@superspec/material/v1";

const runoffStrength = param.scalar({ default: 0.88, range: [0, 1], label: "Runoff deposits" });
const cornerStrength = param.scalar({ default: 0.73, range: [0, 1], label: "Corner weathering" });
const cornerWidth = param.scalar({ default: 0.17, range: [0.04, 0.35], unit: "m", label: "Corner weathering width" });

// Fixture drips take precedence over the broader wash from trim. Each source supplies downhill
// coordinates and its own depth and extent, so there is no residue above the source or across a bay.
const fixtureExtent = zoneExtent("fixture");
const fixture = gt(fixtureExtent.x, 0);
const zone = select(fixture, zoneCoord("fixture"), zoneCoord("ledge"));
const extent = select(fixture, fixtureExtent, zoneExtent("ledge"));
const span = select(fixture, zoneSpan("fixture"), zoneSpan("ledge"));
const station = add(zone.x, mul(zone.z, 33.7));
const drop = max(zone.y, 0);
const toEnd = min(sub(zone.x, span.x), sub(span.y, zone.x));
const onlyUnderSource = mul(extent.x, smoothstep(0, add(0.024, footprint), toEnd));

// Let the water collect in spaced runs. A wide dilute stain and several small trickles follow
// the same gravity direction but vary independently in width and length, with a little wandering.
const pooling = valueNoise(vec2(mul(station, 3.9), 2.3), seed("pooling"));
const outlet = mul(select(fixture, 1, 0), sub(1, smoothstep(0.045, 0.18, toEnd)));
const flow = smoothstep(0.37, 0.77, add(pooling, mul(outlet, 0.31)));
const lengthAlongEdge = valueNoise(vec2(mul(station, 6.7), 5.4), seed("drop-length"));
const reach = max(0.035, min(extent.y, mix(0.09, select(fixture, 0.96, 0.77), lengthAlongEdge)));
const trailEnd = sub(1, smoothstep(mul(reach, 0.29), reach, drop));
const drift = mul(sub(valueNoise(vec2(mul(station, 7), mul(drop, 3.1)), seed("drift")), 0.5),
  mul(0.035, smoothstep(0, 0.45, drop)));
const bent = add(station, drift);
const diffuse = valueNoise(vec2(mul(bent, 7), mul(drop, 2.8)), seed("wash"));
const threads = valueNoise(vec2(mul(bent, 37), mul(drop, 0.9)), seed("threads"));
const grain = valueNoise(vec2(mul(bent, 64), mul(drop, 37)), seed("deposit-grain"));
const inWash = smoothstep(0.21, 0.72, diffuse);
const inThreads = smoothstep(0.44, 0.84, threads);
const runoffDeposit = mul(mul(mul(mul(onlyUnderSource, runoffStrength), select(fixture, 1, 0.56)), flow),
  mul(trailEnd, mul(add(mul(inWash, 0.47), mul(inThreads, 0.53)), mix(0.66, 1, grain))));

// ItemSpec follows the real vertical corner of the envelope, including both faces at the turn.
// Object coordinates carry a patch around it. Panel joints supply no corner feature.
const locality = vec2(add(mul(object.x, 0.64), mul(object.y, 0.77)), object.z);
const lengthwise = valueNoise(mul(locality, vec2(3.2, 1.6)), seed("corner-wash"));
const fine = valueNoise(mul(locality, vec2(21, 8.5)), seed("corner-grain"));
const reachAroundCorner = mul(cornerWidth, mix(0.29, 1.35, lengthwise));
const corner = featureDistance("corner", add(mul(cornerWidth, 1.36), footprint));
const cornerBand = sub(1, smoothstep(mul(reachAroundCorner, 0.08), add(reachAroundCorner, footprint), corner));
const cornerBreaks = smoothstep(0.29, 0.85, add(mul(lengthwise, 0.72), mul(fine, 0.28)));
const upright = sub(1, smoothstep(0.38, 0.78, abs(normal.z)));
const cornerDeposit = mul(mul(mul(cornerStrength, cornerBand), cornerBreaks), upright);

export default defineLayer({
  name: "Kowloon wall deposits",
  coverage: min(1, add(runoffDeposit, cornerDeposit)),
  baseColor: mix(vec3(0.57, 0.49, 0.42), vec3(0.64, 0.62, 0.56), inWash),
  blend: { baseColor: "multiply" },
});
