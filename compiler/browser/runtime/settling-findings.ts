import type { ScenePacket } from "../model/packet.ts";
import type { Compilation } from "./compiler.ts";

/** What the editor does with a settle update. */
export interface SettlingHost {
  /** Decodes a settle update against the accepted transport base; throws when that base is another. */
  decode(result: Compilation): ScenePacket;
  /** Makes the decoded update the transport base the next update is made against. */
  accept(transport: ScenePacket): void;
  /** Shows the settled findings and context; `shown` is false when a newer edit has started since. */
  settle(transport: ScenePacket, sourceRevision: number, shown: boolean): void;
  /** Whether the source revision is still the one being edited. */
  current(sourceRevision: number): boolean;
  /** The displayed preview's settle failed: its findings stay pending until the next edit settles. */
  failed(sourceRevision: number, message: string): void;
}

/**
 * Orders a settling preview's settle update (`superspec_model::updates::chunks` `keptTail`) after the preview itself. The
 * engine sends a compact Draft preview before its findings and architecture context; the settle update for the same
 * packet revision follows. It is applied only to the transport base it was made for: one that arrives while its preview
 * is still being applied waits for it, and one for any other base is dropped. A settle for the displayed base is always
 * accepted, even after a newer edit has started, because the compiler encodes the next update against it.
 */
export class SettlingFindings {
  private host?: SettlingHost;
  /** The packet revision of a settling preview being applied. */
  private inFlight?: number;
  /** Its settle update, arrived before the preview was accepted. */
  private held?: Compilation;
  /** The displayed transport base: its packet and source revisions, and whether its findings are still pending. */
  private base?: { packet: number; source: number; settling: boolean };

  connect(host: SettlingHost): void { this.host = host; }

  /** A settling preview has been decoded and is being applied. */
  applying(packetRevision: number): void {
    this.inFlight = packetRevision;
    if (this.held?.revision !== packetRevision) this.held = undefined;
  }

  /** A preview became the displayed transport base. */
  displayed(packetRevision: number, sourceRevision: number, settling: boolean): void {
    this.base = { packet: packetRevision, source: sourceRevision, settling };
  }

  /** The preview's apply ended, accepted or not; a settle that waited for it is applied now. */
  applied(packetRevision: number): void {
    if (this.inFlight !== packetRevision) return;
    this.inFlight = undefined;
    const held = this.held;
    this.held = undefined;
    if (held?.revision === packetRevision) this.arrive(held);
  }

  /** A settle result from the compiler. */
  arrive(result: Compilation): void {
    if (!this.host) return;
    if (this.inFlight === result.revision) { this.held = result; return; }
    const base = this.base;
    if (!base?.settling || base.packet !== result.revision) return;
    // A settling base whose settle brought nothing would otherwise stay pending without a word.
    if (!result.buffer) { this.host.failed(base.source, result.error ?? "The findings of this revision could not be settled."); return; }
    let transport: ScenePacket;
    try {
      transport = this.host.decode(result);
    } catch {
      // Another base: the next update decides, and resynchronizes if it must.
      return;
    }
    this.host.accept(transport);
    base.settling = false;
    this.host.settle(transport, base.source, this.host.current(base.source));
  }

  /** Whether the findings and context shown for this source revision are still an earlier revision's. */
  pending(sourceRevision: number): boolean {
    return this.base?.settling === true && this.base.source === sourceRevision;
  }
}
