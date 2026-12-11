// Lossless delivery steps. Every graphics tier takes them; a publish may skip one only to diagnose it
// (`--skip-lossless`). Lossy choices are on the fidelity ladder (fidelity-ladder.mjs).

export const LOSSLESS_STEPS = Object.freeze(["drawPlan", "materialTables", "lightmapPageArrays", "lightmapCompression", "meshopt"]);

/** A step's record: applied, opted out for diagnosis, or not applicable with the reason the step gave. */
const valid = value => value === "applied" || value === "opted-out" || /^not-applicable: \S/.test(value ?? "");

/**
 * Fails when a tier's packing report does not account for every lossless step.
 * @param {{ lossless?: Record<string, string> } | undefined} techniques a packing report's `techniques`
 * @param {string} label the tier, for the message
 */
export function checkLosslessTechniques(techniques, label) {
  const missing = LOSSLESS_STEPS.filter(step => !valid(techniques?.lossless?.[step]));
  if (missing.length)
    throw Error(`${label} skipped the lossless ${missing.join(", ")} ${missing.length === 1 ? "step" : "steps"} without an opt-out.`);
}
