import type { GraphicsPreset, LodSelectionPolicy } from "#render-engine/profiles";

export type LightingInputs = { lodPolicy?: LodSelectionPolicy; source: string; composition?: string; companions: Record<string, string> };
export type LightingBuild = { version: 1; generation: string; inputs: LightingInputs;
  tiers: Partial<Record<GraphicsPreset, string>>; warnings?: string[] };

export function isLightingSlot(slot: string): boolean {
  return /^(?:project|(?:world|world-composed|industrial-courtyard)\/[A-Za-z0-9_-]{1,128})$/.test(slot);
}

const publishedTiers: readonly GraphicsPreset[] = ["high", "medium", "low", "very-low", "ultra"];

/** This URL establishes the published generation. The active application profile resolves the final tier. */
export function initialLightingEntry(tiers: LightingBuild["tiers"]): string {
  for (const tier of publishedTiers) if (tiers[tier]) return tiers[tier]!;
  throw Error("The Studio lighting build has no published graphics tiers.");
}

export async function latestLighting(slot: string, signal?: AbortSignal): Promise<LightingBuild | undefined> {
  if (!isLightingSlot(slot)) throw Error("Invalid Studio project.");
  const response = await fetch(`/lighting-builds/${slot}/latest.json`, { cache: "no-store", signal });
  if (response.status === 404) return undefined;
  if (!response.ok) throw Error("Studio could not read the latest lighting build.");
  const build = await response.json() as LightingBuild;
  const validEntry = (entry: unknown) => typeof entry === "string" && /\.glb$/i.test(entry)
    && entry.split("/").every(part => part && part !== "." && part !== ".." && !/[\\:]/.test(part));
  if (build?.version !== 1 || !/^builds\/[a-f0-9-]+$/.test(build.generation) || !build.inputs || !build.tiers
    || !publishedTiers.some(tier => Object.hasOwn(build.tiers, tier))
    || !Object.entries(build.tiers).every(([tier, path]) => publishedTiers.includes(tier as GraphicsPreset) && validEntry(path)))
    throw Error("Invalid Studio lighting build.");
  return build;
}

/** Poll the small project record while visible. A transient read preserves the open generation. */
export function watchLatestLighting(refresh: (signal: AbortSignal) => Promise<void>): void {
  let pending: AbortController | undefined, timer: number | undefined, closed = false;
  const check = async () => {
    clearTimeout(timer);
    if (document.hidden) {
      pending?.abort();
      return;
    }
    if (pending || closed) return;
    pending = new AbortController();
    try { await refresh(pending.signal); } catch { /* Retry while the project is open. */ }
    finally {
      pending = undefined;
      if (!closed && !document.hidden) timer = window.setTimeout(check, 2000);
    }
  };
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
  window.addEventListener("pagehide", () => {
    closed = true;
    clearTimeout(timer);
    pending?.abort();
    window.removeEventListener("focus", check);
    document.removeEventListener("visibilitychange", check);
  }, { once: true });
  void check();
}
