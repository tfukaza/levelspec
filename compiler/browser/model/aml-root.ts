export const architectureTag = /^((?:\s|<!--[\s\S]*?-->|<\?[\s\S]*?\?>)*)(<architecture(?=\s|>)(?:[^"'<>]|"[^"]*"|'[^']*')*>)/;

export function architectureAttribute(tag: string, attribute: string) {
  return [...tag.matchAll(/\s+([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    .find(([, name]) => name === attribute);
}
