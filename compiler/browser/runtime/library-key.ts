import inventory from "../../crates/catalog/libraries.json";

/** The public catalog key for a source file in a declared library root. */
export function libraryKey(path: string): string {
  for (const [library, roots] of inventory as [string, string[]][]) {
    for (const root of roots) {
      const prefix = `/engine/src/${root}/`;
      const start = path.indexOf(prefix);
      if (start !== -1) return `@${library}/${path.slice(start + prefix.length)}`;
    }
  }
  throw new Error(`Not a library file: ${path}.`);
}
