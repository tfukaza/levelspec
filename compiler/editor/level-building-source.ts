import { architectureAttribute } from "../browser/model/aml-root.ts";

type Range = { start: number; openEnd: number; closeStart: number; end: number };
type Attributes = Record<string, string>;

export type AmlElement = Range & { element: Element; key: string };
export type AmlBuildingSource = {
  source: string;
  root: AmlElement;
  nodes: AmlElement[];
  byElement: Map<Element, AmlElement>;
};

const xmlTokens = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\/(\w[\w-]*)\s*>|<(\w[\w-]*)(?=\s|\/?>)(?:[^"'<>]|"[^"]*"|'[^']*')*>/g;

/** Pair DOM nodes with their source ranges so edits can retain the original AML around them. */
export function readBuildingSource(source: string): AmlBuildingSource | undefined {
  const document = new DOMParser().parseFromString(source, "application/xml");
  const root = document.documentElement;
  if (root.tagName !== "architecture" || root.namespaceURI || document.doctype || document.querySelector("parsererror")) return;
  const elements = [...document.getElementsByTagName("*")];
  const nodes: AmlElement[] = [];
  const byElement = new Map<Element, AmlElement>();
  const stack: { node: AmlElement; children: number }[] = [];
  for (const token of source.matchAll(xmlTokens)) {
    if (!token[1] && !token[2]) continue;
    const start = token.index!;
    const end = start + token[0].length;
    if (token[1]) {
      const { node } = stack.pop() ?? {};
      if (!node || node.element.tagName !== token[1]) return;
      node.closeStart = start;
      node.end = end;
      continue;
    }
    const element = elements[nodes.length];
    if (element?.tagName !== token[2]) return;
    const parent = stack.at(-1);
    const key = parent ? `${parent.node.key}/${parent.children++}` : "";
    const node = { element, key, start, openEnd: end, closeStart: end, end };
    nodes.push(node);
    byElement.set(element, node);
    if (!token[0].endsWith("/>")) stack.push({ node, children: 0 });
  }
  if (nodes.length !== elements.length || stack.length) return;
  return { source, root: nodes[0], nodes, byElement };
}

const quote = (value: string, delimiter = '"') => value.replaceAll("&", "&amp;")
  .replaceAll(delimiter, delimiter === '"' ? "&quot;" : "&apos;")
  .replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;");

export function editBuildingAttributes(source: string, node: AmlElement, changes: Attributes): string {
  let opening = source.slice(node.start, node.openEnd);
  for (const [name, value] of Object.entries(changes)) {
    if (value === (node.element.getAttribute(name) ?? "")) continue;
    const attribute = architectureAttribute(opening, name);
    if (attribute) {
      const end = attribute.index! + attribute[0].length;
      if (!value) opening = opening.slice(0, attribute.index) + opening.slice(end);
      else {
        const valueStart = end - (attribute[2] ?? attribute[3]).length - 1;
        opening = opening.slice(0, valueStart) + quote(value, opening[end - 1]) + opening.slice(end - 1);
      }
    } else if (value) opening = opening.replace(/\s*\/?>$/, end => ` ${name}="${quote(value)}"${end}`);
  }
  return source.slice(0, node.start) + opening + source.slice(node.openEnd);
}

export function buildingTag(tag: string, attributes: Attributes, children: string[] = []): string {
  const opening = "<" + tag + Object.entries(attributes).filter(([, value]) => value !== "")
    .map(([name, value]) => ` ${name}="${quote(value)}"`).join("");
  if (!children.length) return opening + "/>";
  return `${opening}>\n${children.map(child => "  " + child).join("\n")}\n</${tag}>`;
}

export function appendBuildingElement(source: string, parent: AmlElement, markup: string): string {
  const before = source.slice(0, parent.start);
  const indent = /(?:^|\n)([\t ]*)$/.exec(before)?.[1] ?? "";
  const content = markup.split("\n").map(line => indent + "  " + line).join("\n");
  if (parent.closeStart === parent.openEnd && parent.openEnd === parent.end) {
    const opened = source.slice(0, parent.openEnd).replace(/\s*\/>$/, ">");
    return `${opened}\n${content}\n${indent}</${parent.element.tagName}>${source.slice(parent.end)}`;
  }
  const beforeClose = source.slice(0, parent.closeStart);
  const closingIndent = /\n([\t ]*)$/.exec(beforeClose);
  const insertAt = closingIndent ? parent.closeStart - closingIndent[1].length : parent.closeStart;
  return source.slice(0, insertAt) + (closingIndent ? "" : "\n") + content + "\n"
    + (closingIndent ? "" : indent) + source.slice(insertAt);
}

export function removeBuildingElement(source: string, node: AmlElement): string {
  const before = source.slice(0, node.start);
  const after = source.slice(node.end);
  const leading = /(?:^|\n)[\t ]*$/.exec(before);
  const trailing = /^[\t ]*\n/.exec(after);
  return leading && trailing
    ? source.slice(0, node.start - leading[0].length + (leading[0].startsWith("\n") ? 1 : 0)) + after.slice(trailing[0].length)
    : before + after;
}
