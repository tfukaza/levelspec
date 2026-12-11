import { decodeNativeReport } from "../../generated/headless/core.js";
import { nativeBytes, projectArchive, studio } from "../headless/host.mjs";
import { nativeDeliveryLane } from "../delivery/native-delivery-lane.mjs";

/** Keep a prepared native project alive across serial receiver atlas draws. */
export function preparedProjectFields(project, layouts) {
  let lane, fieldBytes, fieldCount;
  async function open() {
    if (lane) return;
    const archive = await projectArchive(project);
    lane = nativeDeliveryLane(studio, "project-fields-lane", "project fields");
    const { response } = await lane.exchange({ action: "open", bytes: archive.length, withOcclusion: true }, [archive], 0);
    if (![response.fieldBytes, response.fieldCount].every(value => Number.isSafeInteger(value) && value > 0))
      throw Error("Native project field allowance is missing.");
    ({ fieldBytes, fieldCount } = response);
  }
  return {
    async read(requests) {
      if (requests.length !== 1) throw Error("A prepared field request needs one receiver.");
      await open();
      const [{ mesh, names }] = requests;
      const layout = layouts.get(mesh);
      if (!layout) throw Error("Missing atlas for native field receiver " + mesh);
      const { width, height } = layout;
      const bytesPerField = width * height * 4 * Float32Array.BYTES_PER_ELEMENT;
      const count = Math.min(fieldCount, Math.floor(fieldBytes / bytesPerField));
      if (!count) throw Error("A field exceeds the native atlas allowance on " + mesh);
      const fields = [];
      for (let at = 0; at < names.length; at += count) {
        const wanted = names.slice(at, at + count);
        const { response, payload } = await lane.exchange({ action: "read", mesh, names: wanted },
          [], Math.max(fieldBytes, bytesPerField * wanted.length + 16384));
        if (response.error) return new Map([[mesh, { error: payload.toString("utf8") }]]);
        const decoded = decodeNativeReport(nativeBytes(payload), 1).fields;
        if (decoded?.width !== width || decoded.height !== height || decoded.fields.length !== wanted.length)
          throw Error("Native fields do not match the atlas for " + mesh);
        fields.push(...decoded.fields);
      }
      return new Map([[mesh, { width, height, fields }]]);
    },
    async normal(mesh) {
      await open();
      if (!layouts.has(mesh)) throw Error("Missing atlas for native normal receiver " + mesh);
      const { response, payload } = await lane.exchange({ action: "normal", mesh }, [], fieldBytes);
      if (response.error) throw Error(payload.toString("utf8"));
      return payload;
    },
    close(abort = false) { return lane?.close(abort); },
  };
}
