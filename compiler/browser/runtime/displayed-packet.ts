import type { ScenePacket } from "../model/packet.ts";

/**
 * The packet the editor shows, with every revision in the editor's numbering. The compiler numbers packets on its own
 * (a draft and its refinement are two packets of one edit), while the viewer keys what it shows by the editor revision
 * written into the manifest. A reference to the packet on screen (`retainedFrom`, `batchRows.base`) becomes the
 * displayed editor revision; one to any other packet is dropped, so nothing is kept from a packet that is not shown.
 */
export function displayedPacket(transport: ScenePacket, sourceRevision: number,
  displayed: { packet: number | undefined; revision: number }): ScenePacket {
  const shown = (revision: number | undefined) => revision !== undefined && revision === displayed.packet;
  return {
    ...transport,
    manifest: { ...transport.manifest, revision: sourceRevision },
    retainedFrom: shown(transport.retainedFrom) ? displayed.revision : undefined,
    batchRows: transport.batchRows && shown(transport.batchRows.base) ? { ...transport.batchRows, base: displayed.revision } : undefined,
  };
}
