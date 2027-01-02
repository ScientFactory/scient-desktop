// Trial-only transform of a fresh, synthetic working copy. No account or browser operations.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
const base = "candidate/apps/web/";
const src = base + "src/scient/";
function replace(file, before, after) {
  const original = readFileSync(src + file, "utf8");
  if (original.split(before).length !== 2) throw Error("Unexpected input: " + file);
  writeFileSync(src + file, original.replace(before, () => after));
}
if (process.argv[2] === "split") {
  replace("cloud/ShareLinkDialog.tsx",
    'import { SnapshotConversationView } from "./SnapshotConversationView";',
    'import { lazyPanel } from "~/lib/lazyPanel";\nconst SnapshotConversationView = lazyPanel(async () => ({ default: (await import("./SnapshotConversationView")).SnapshotConversationView }));');
  replace("accounts/profileDataWatcher.ts",
    'import { refreshFromLink } from "./profileRefresh";',
    'const refreshFromLink = async (input) => (await import("./profileRefresh")).refreshFromLink(input);');
} else if (process.argv[2] === "icons") {
  mkdirSync(base + "public/entry-icons", {recursive:true});
  for (const name of ["accounts/accountIcons.json", "browser/browserHomeIcons.json"]) {
    const icons = JSON.parse(readFileSync(src+name, "utf8"));
    for (const [id, uri] of Object.entries(icons)) {
      const [, kind, data] = uri.match(/^data:image\/(png|svg\+xml);base64,(.+)$/);
      const bytes = Buffer.from(data, "base64");
      const hash = createHash("sha256").update(bytes).digest("hex");
      const url = "/entry-icons/"+hash+(kind === "png" ? ".png" : ".svg");
      writeFileSync(base + "public"+url,bytes);
      if (!readFileSync(base + "public"+url).equals(bytes)) throw Error("asset mismatch");
      icons[id] = url;
    }
    writeFileSync(src+name,JSON.stringify(icons));
  }
} else throw Error("Unknown trial");
