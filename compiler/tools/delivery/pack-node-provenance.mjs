// Preserve the native v1 wire format when a delivery transform rewrites nodes.
// The viewer and delivery reader share its decoder in nodeProvenance.ts.
export function packNodeProvenance(document) {
  const namespace = document.extras?.superspec;
  if (!namespace || namespace.nodeProvenance || !document.nodes) return document;

  const strings = new Map(), sources = new Map(), rows = [];
  const intern = (dictionary, value) => {
    if (!dictionary.has(value)) dictionary.set(value, dictionary.size);
    return dictionary.get(value);
  };
  let savings = 0;
  const nodes = document.nodes.map((node, index) => {
    if (!node?.extras || !Number.isSafeInteger(node.mesh) || node.mesh < 0) return node;
    const { objectId, meshId, source, meshArtifactId, collidable, ...extras } = node.extras;
    if (typeof objectId !== "string" || typeof meshId !== "string" || typeof meshArtifactId !== "string"
      || node.name !== meshId || !meshId.startsWith(`${objectId}/`) || collidable !== false
      || !source || typeof source !== "object" || Array.isArray(source)) return node;

    const { name, extras: _inline, ...packed } = node;
    if (Object.keys(extras).length) packed.extras = extras;
    rows.push([index, intern(strings, objectId), intern(strings, meshId.slice(objectId.length + 1)),
      intern(sources, JSON.stringify(source)), intern(strings, meshArtifactId)]);
    savings += Buffer.byteLength(JSON.stringify(node)) - Buffer.byteLength(JSON.stringify(packed));
    return packed;
  });
  if (!rows.length) return document;
  const table = { version: 1, strings: [...strings.keys()], sources: [...sources.keys()].map(value => JSON.parse(value)), nodes: rows };
  if (Buffer.byteLength(JSON.stringify({ nodeProvenance: table })) >= savings) return document;
  return { ...document, nodes, extras: { ...document.extras, superspec: { ...namespace, nodeProvenance: table } } };
}
