/** Hash content consistently on secure origins and plain HTTP Studio hosts. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  const digest = subtle
    ? new Uint8Array(await subtle.digest("SHA-256", bytes.buffer instanceof ArrayBuffer ? bytes as Uint8Array<ArrayBuffer> : bytes.slice()))
    : (await import("@noble/hashes/sha2.js")).sha256(bytes);
  return Array.from(digest, value => value.toString(16).padStart(2, "0")).join("");
}
