// Run from a package after vp pack. Only built root APIs belong in the portable tarball.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const { name, version } = JSON.parse(NodeFS.readFileSync("package.json", "utf8"));
const adapter = name === "@scientfactory/scientex-integration";
if (!adapter && name !== "@scientfactory/scientex" && name !== "@scientfactory/ink") {
  throw new Error("Expected a Scientex or Ink package");
}
const manifest = {
  name,
  version,
  type: "module",
  exports: { ".": { types: "./index.d.ts", import: "./index.js" } },
  files: ["index.js", "index.d.ts"],
  ...(adapter ? { dependencies: { "@scientfactory/scientex": version } } : {}),
};
NodeFS.writeFileSync(
  NodePath.join("dist", "package.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
NodeFS.copyFileSync("README.md", NodePath.join("dist", "README.md"));
