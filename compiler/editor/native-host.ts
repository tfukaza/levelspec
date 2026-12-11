import { NativeCompiler } from "./studio/native-compiler.ts";
import { NativeRecipe } from "./studio/native-recipe.ts";
import { NativeWorldCompiler } from "./world-compiler.ts";
import type { BrowserCompiler } from "../browser/runtime/compiler.ts";
import { NativeSession } from "../browser/runtime/native-session.ts";
import type { FoliageCompiler } from "../browser/runtime/foliage-compiler.ts";
import { FoliageWorker } from "../browser/runtime/foliage-worker-client.ts";
import type { GrassTuftInput } from "../plugins/treespec/tufts.ts";

export const authoringCompiler = () => new NativeCompiler();
export const recipeTools = () => new NativeRecipe();
export const worldCompiler = (...args: ConstructorParameters<typeof BrowserCompiler>) => new NativeWorldCompiler(args[0]);

export function foliageCompiler(): FoliageCompiler {
  const session = new NativeSession();
  const grass = new FoliageWorker<GrassTuftInput>(() =>
    new Worker(new URL("../browser/runtime/grass-worker.ts", import.meta.url), { type: "module" }));
  return {
    async prepare({ kind, input }, signal) {
      signal.throwIfAborted();
      if (kind === "grass") return grass.prepare(input, signal);
      const cancel = () => session.cancel();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const response = await session.request(`prepare-${kind}`, new Blob([JSON.stringify(input)]));
        if (!response.ok) {
          const result = await response.json();
          throw Error(result.diagnostics?.[0]?.message || result.error || `Foliage preparation failed (${response.status}).`);
        }
        return await response.arrayBuffer();
      } finally { signal.removeEventListener("abort", cancel); }
    },
    close: () => { grass.close(); session.close(); },
  };
}
