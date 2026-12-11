/** Reads a label from one edited attribute of an already admitted opening tag. */
function renamed(source: string, draft: string, offset: number): { original: string; value: string } | undefined {
  const element = /<[\w:-]+/y;
  element.lastIndex = offset;
  if (!element.test(source)) return;
  const field = /\s+([\w:.-]+)\s*=\s*(["'])(.*?)\2/gsy;
  field.lastIndex = element.lastIndex;
  let match;
  while ((match = field.exec(source))) {
    if (match[1] !== "id") continue;
    const original = match[3];
    const end = field.lastIndex - 1, start = end - original.length;
    const nextEnd = end + draft.length - source.length;
    if (nextEnd <= start || !draft.startsWith(source.slice(0, start)) || !draft.endsWith(source.slice(end))) return;
    const value = draft.slice(start, nextEnd);
    // Match the AML source-id alphabet. Escaped values defer to the authoritative reader.
    if (value !== original && /^[a-zA-Z_][a-zA-Z0-9_.:/-]*$/.test(value)) return { original, value };
  }
}

/** Keep selection on the same draw after an edit to its source ID. */
export function renamedSelection(source: string, draft: string, selected?: { id: string; objectId: string; source: { offset: number } }) {
  if (!selected) return;
  const { id, objectId, source: location } = selected;
  if (id !== objectId && !id.startsWith(objectId + "/")) return;
  const change = renamed(source, draft, location.offset);
  if (!change || (objectId !== change.original && !objectId.endsWith("/" + change.original))) return;
  return objectId.slice(0, -change.original.length) + change.value + id.slice(objectId.length);
}
