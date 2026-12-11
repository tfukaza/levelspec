// Compatibility entry for the existing LevelSpec survey tests.
import { spawnSync } from "node:child_process";

export function growthSites(layout = {}) {
  const result = spawnSync(process.env.RUST_CLI ?? "superspec", ["city-vines"], {
    input: JSON.stringify(layout), encoding: "utf8", windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(result.stderr.trim() || "Native vine survey failed.");
  const sites = JSON.parse(result.stdout);
  // Restore shared point references across each root and its branching paths.
  for (const { paths } of sites) {
    const roots = new Map(paths.filter(path => path.role === "root")
      .flatMap(path => path.points.map(({ p }) => [p.join(","), p])));
    for (const path of paths) {
      if (path.role !== "root") {
        const first = path.points[0];
        first.p = roots.get(first.p.join(",")) ?? first.p;
      }
    }
  }
  return sites;
}
