// Compatibility entry for surveys held by existing inspection callers.
import { spawnSync } from "node:child_process";

export function maintenanceStations(layout) {
  const result = spawnSync(process.env.RUST_CLI ?? "superspec", ["city-maintenance"], {
    input: JSON.stringify(layout), encoding: "utf8", windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(result.stderr.trim() || "Native maintenance survey failed.");
  return JSON.parse(result.stdout);
}
