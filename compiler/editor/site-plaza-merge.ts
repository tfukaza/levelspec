/** Preserve explicit AML changes when a fitted parcel is regenerated with different controls. */
export function mergeFittedAml(previous: string, edited: string, generated: string): string {
  if (previous === edited) return generated;
  if (previous === generated) return edited;
  const parse = (aml: string) => {
    const document = new DOMParser().parseFromString("<parcel>" + aml + "</parcel>", "application/xml");
    if (document.querySelector("parsererror")) throw Error("Correct the fitted parcel's AML before refitting.");
    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
    const whitespace: Node[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.textContent?.trim()) whitespace.push(node);
    for (const node of whitespace) node.parentNode!.removeChild(node);
    return document.documentElement;
  };
  const output = merge(parse(previous), parse(edited), parse(generated));
  const writer = new XMLSerializer();
  return [...output.childNodes].map(node => writer.serializeToString(node)).join("\n");
}

/** Merge by placement ID, retaining manually edited attributes and children or reporting the conflicting placement. */
function merge(base: Element, author: Element, next: Element): Element {
  if (base.isEqualNode(author)) return next;
  if (base.isEqualNode(next)) return author.cloneNode(true) as Element;
  if (base.tagName !== author.tagName || base.tagName !== next.tagName) throw Error("Refit conflict at " + base.id + ": its element type changed.");
  for (const name of new Set([...base.getAttributeNames(), ...author.getAttributeNames()])) {
    const old = base.getAttribute(name), current = author.getAttribute(name);
    if (current === old) continue;
    if (current === null) next.removeAttribute(name);
    else next.setAttribute(name,current);
  }
  const childKey = (child: Element) => child.id || child.tagName;
  const indexed = (parent: Element) => {
    const entries = new Map<string,Element>();
    for (const child of parent.children) {
      const key = childKey(child);
      if (entries.has(key)) throw Error("Refit conflict at " + (parent.id || parent.tagName) + ": repeated edited children need distinct IDs.");
      entries.set(key, child);
    }
    return entries;
  };
  const previous = indexed(base), current = indexed(author), generated = indexed(next);
  for (const [key, before] of previous) {
    const edited = current.get(key), after = generated.get(key);
    if (!edited) { after?.remove(); continue; }
    if (!after) {
      if (!before.isEqualNode(edited)) throw Error("Refit would remove the manually edited " + key + ". Keep its source or choose a compatible fit.");
      continue;
    }
    const merged = merge(before, edited, after);
    if (merged !== after) after.replaceWith(merged);
  }
  // Preserve explicit additions at the same location relative to surviving siblings.
  for (const child of [...author.childNodes].reverse()) {
    if (child instanceof Element && previous.has(childKey(child))) continue;
    if (child instanceof Element && generated.has(childKey(child))) throw Error("The fitted result and authored AML both add " + childKey(child) + ".");
    let anchor = child.nextSibling;
    while (anchor && !(anchor instanceof Element && [...next.children].some(el => childKey(el) === childKey(anchor as Element)))) anchor = anchor.nextSibling;
    const target = anchor instanceof Element ? [...next.children].find(el => childKey(el) === childKey(anchor as Element)) : undefined;
    const added = child.cloneNode(true);
    next.insertBefore(added,target ?? null);
    if (added instanceof Element) generated.set(childKey(added), added);
  }
  return next;
}
