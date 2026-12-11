// Sample smaller reflectors around recessed storefronts and balcony undersides. The upper
// arcade's bounced sky comes from the record's sky, which the baker traces through the court.
export const ultraCityBounce = {
  origin: [-48, -48, -4],
  dimensions: [97, 97, 25],
  spacing: 1,
  minimumReflectorArea: 0.25,
  strength: 1.26,
};

const shopTube = { color: 0xebf1e6, candela: 52, range: 5.2, angle: Math.PI * 0.445, penumbra: 0.45 };

function tubeLight(position, tubeAccents) {
  const [x, y, z] = position;
  const accent = tubeAccents.find(({ station: { axis, center, tolerance }, ranges }) =>
    Math.abs(position[axis] - center) < tolerance && Object.entries(ranges).every(([axis, range]) => {
      const coordinate = position[axis];
      return coordinate >= (range.from ?? -Infinity) && coordinate < (range.below ?? Infinity)
        && coordinate <= (range.through ?? Infinity);
    }));
  return {
    kind: "shop-fixture",
    position,
    target: [x, y - 1, z],
    ...shopTube,
    ...(accent ? { accentColor: accent.color } : {}),
  };
}

/** Fixture instances and accent selections occupy the published scene's Y-up frame. */
export function shopFixtureLights(positions, layout) {
  const { version, tubeAccents, spotlights } = layout;
  if (version !== 1 || !Array.isArray(tubeAccents) || !Array.isArray(spotlights)) {
    throw new Error("Expected a version 1 shop fixture layout with tube accents and spotlights.");
  }
  return [
    ...positions.map(light => Array.isArray(light) ? tubeLight(light, tubeAccents) : light),
    ...spotlights.map(light => ({ kind: "shop-fixture", accent: true, ...light })),
  ];
}

// Local -Y faces out of the opal lens. Aim back at the plaster below it.
export function passageLampLight({ position: [x, y, z], heading, scale = 1 }) {
  const angle = (heading * Math.PI) / 180;
  const outward = 0.115 * scale;
  return {
    kind: "passage-lamp",
    position: [x + Math.sin(angle) * outward, z - 0.05 * scale, -y + Math.cos(angle) * outward],
    target: [x, z - 0.50 * scale, -y],
    color: 0xffe1c2,
    candela: 0.48,
    range: 1.15,
    angle: 1.02,
    penumbra: 0.96,
  };
}

// Ceiling mounts are Z-up in AML. Exported fixture and floor targets are Y-up.
export function arcadeBattenLight({ position: [x, y, z], scale = 1 }) {
  return {
    kind: "arcade-batten",
    position: [x, z - 0.11 * scale, -y],
    target: [x, 0, -y],
    color: 0xffe8ca,
    candela: 34,
    range: 5.4,
    angle: 0.89,
    penumbra: 0.90,
  };
}

const planterOptics = {
  "ceiling-twin-strip": { offset: 0.12, color: 0xe8f0e9, candela: 896, angle: 0.94, penumbra: 0.86 },
  "ceiling-bulkhead": { offset: 0.16, color: 0xffdfb2, candela: 728, angle: 0.83, penumbra: 0.88 },
};

export function planterCeilingLight({ position: [x, y, z], scale = 1, planterLight }) {
  const {fixture, floorY, undersideY} = planterLight;
  const {offset, ...profile} = planterOptics[fixture];
  const lensY = z - offset * scale;
  return {
    kind: "planter-ceiling", fixture, position: [x, lensY, -y], target: [x, floorY, -y],
    floorY, ceilingY: z,
    // Reach the upper floor but extinguish inside its slab, before the lower room.
    range: lensY - undersideY - 0.025, ...profile,
  };
}
