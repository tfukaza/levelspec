/**
 * Resolves every `three` import from this package, for Node runs that load the SuperSpec adapter.
 *
 *   node --import ./tools/one-three.mjs ...
 *
 * `adapters/three` links into the SuperSpec checkout, whose own node_modules holds another copy of
 * three. Node resolves a linked module from its real path, so the adapter would load that copy
 * while tests and tools load this package's, and `instanceof` checks between them fail.
 * `--preserve-symlinks` avoids that for the junction, but then modules reached through
 * `node_modules/superspec` count as packages and Node refuses to strip their types.
 */
import { registerHooks } from "node:module";

const here = new URL("../package.json", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "three" || specifier.startsWith("three/")) return nextResolve(specifier, { ...context, parentURL: here });
    return nextResolve(specifier, context);
  },
});
