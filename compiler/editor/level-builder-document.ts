import { architectureAttribute, architectureTag } from "../browser/model/aml-root.ts";
import { initialPlan, printLevelPlan, readLevelPlan, type LevelPlan } from "./level-plan-source.ts";

type BuilderDocument = {
  plan: LevelPlan;
  write(plan: LevelPlan): string;
  owns(offset: number): boolean;
};

// Keep the printable subset of AML isolated from the rest of an imported document.
const additions = /^  <!-- Level Builder additions ([a-z0-9-]+) -->\n([\s\S]*?)^  <!-- End Level Builder additions -->\n/gm;
const references = /\b(id|path|profile|host|opening|material|from|to)="([^"]+)"/g;
const starterRoot = printLevelPlan(initialPlan).split("\n")[0];

function namespace(body: string, prefix: string, remove = false): string {
  return body.replace(references, (match, attribute: string, value: string) => {
    if ((attribute === "to" || attribute === "from") && !value.startsWith(`${remove ? prefix : ""}marker-`)) return match;
    if (remove && !value.startsWith(prefix)) return match;
    return `${attribute}="${remove ? value.slice(prefix.length) : prefix + value}"`;
  });
}

export function readBuilderDocument(source: string): BuilderDocument | undefined {
  const standalone = readLevelPlan(source);
  if (standalone) return { plan: standalone, write: printLevelPlan, owns: () => true };
  const opening = architectureTag.exec(source);
  const id = opening && architectureAttribute(opening[2], "id");
  if (opening && (id?.[2] ?? id?.[3]) === "level-builder-yard") {
    // Studio owns the document header settings, including the selected lighting profile.
    const plan = readLevelPlan(starterRoot + source.slice(opening[0].length));
    if (plan) return {
      plan,
      write: next => opening[0] + printLevelPlan(next).slice(starterRoot.length),
      owns: () => true,
    };
  }
  const root = new DOMParser().parseFromString(source, "application/xml").documentElement;
  if (root.tagName !== "architecture" || root.namespaceURI || root.querySelector("parsererror")) return;
  const latest = [...source.matchAll(additions)].at(-1);
  const parsed = latest && readLevelPlan(`${starterRoot}\n${namespace(latest[2], latest[1], true)}</architecture>\n`);
  // If source edits go beyond the drawing tools, retain that section as AML.
  const block = parsed ? latest : undefined;
  const plan: LevelPlan = parsed ?? { pads: [] };
  let prefix = block?.[1] ?? "lb-";
  if (!block) {
    const ids = [root.id, ...[...root.querySelectorAll("[id]")].map(element => element.id)];
    for (let index = 2; ids.some(id => id.startsWith(prefix)); index++) prefix = `lb${index}-`;
  }

  let base = block ? source.slice(0, block.index) + source.slice(block.index! + block[0].length) : source;
  const close = [...base.matchAll(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|(<\/architecture\s*>)/g)]
    .filter(match => match[1]).at(-1);
  let insertAt = block?.index ?? close?.index ?? -1;
  if (insertAt < 0) {
    // The XML reader verified the root. Expand its self-closing tag in place.
    const tag = architectureTag.exec(base) ?? /^([\s\S]*?)(<architecture\b(?:[^"'<>]|"[^"]*"|'[^']*')*\/\s*>)/.exec(base);
    if (!tag || !/\/\s*>$/.test(tag[2])) return;
    const opening = tag[2].replace(/\/\s*>$/, ">");
    insertAt = tag[1].length + opening.length;
    base = tag[1] + opening + "</architecture>" + base.slice(tag[0].length);
  }
  if (!block && !/^\s*<\/architecture\s*>/.test(base.slice(insertAt))) return;
  return {
    plan,
    owns: offset => !!block && offset >= block.index! && offset < block.index! + block[0].length,
    write(next) {
      if (!(next.pads.length || next.platforms?.length || next.runs?.length || next.parcels?.length ||
          next.markers?.length || next.props?.length || next.plants?.length || next.lights?.length || next.waters?.length)) return block ? base : source;
      const body = printLevelPlan(next).split("\n").slice(1, -2).join("\n");
      const breakBefore = insertAt && base[insertAt - 1] !== "\n" ? "\n" : "";
      const section = `${breakBefore}  <!-- Level Builder additions ${prefix} -->\n${namespace(body, prefix)}\n  <!-- End Level Builder additions -->\n`;
      return base.slice(0, insertAt) + section + base.slice(insertAt);
    },
  };
}
