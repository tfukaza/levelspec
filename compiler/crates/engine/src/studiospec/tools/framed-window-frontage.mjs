const kit = '@standard/tokyo-office/framed-kit';
const recessedDrain = '@standard/tokyo-office/frontage/recessed-linear-drain.geometry.json';
const stockDrainWidth = 9.56;

function place(id, origin, { entry = `${kit}/${id}.geometry.json`, parameters } = {}) {
  return {
    id,
    entry,
    ...(parameters && { parameters }),
    transform: [[1, 0, 0], [0, 1, 0], [0, 0, 1], origin],
  };
}

// The lobby and stair keep their own datums when the upper floor plate changes.
export function framedFrontage({ drain = 'original' } = {}) {
  const frontage = [
    place('entry-cast-stair', [-6.51, -5.756, -0.02]),
    place('entry-wearing-course', [-6.51, -5.756, 0.132]),
    place('entry-threshold', [-6.432, -4.821, 0.358]),
    place('storefront-fixed-glazing', [-6.435, -4.821, 0.374]),
    place('storefront-pivot-leaves', [-2.34, -4.76, 0.386]),
    place('entry-lobby', [-6.37, -4.792, 0.371]),
    place('entry-lobby-fittings', [-6.37, -4.792, 0.371]),
    place('entry-intercom', [3.23, -5.224, 1.32]),
    place('entry-directory', [4.341, -5.201, 1.26]),
    place('entry-planter', [5.118, -5.659, 0.002]),
    place('entry-rainwater-return', [6.975, -5.082, 0.38]),
  ];

  switch (drain) {
    case 'original':
      frontage.push(place('entry-slot-drain', [-6.432, -5.432, 0.331]));
      break;
    case 'recessed':
      frontage.push(
        place('entry-drain-adapter', [-6.429, -5.429, 0.1775], { parameters: { width: stockDrainWidth } }),
        place('entry-recessed-drain', [-6.43, -5.43, 0.331], { entry: recessedDrain, parameters: { width: stockDrainWidth } }),
      );
      break;
    default:
      throw new Error(`Unknown Framed Window entry drain ${drain}`);
  }

  return frontage;
}
