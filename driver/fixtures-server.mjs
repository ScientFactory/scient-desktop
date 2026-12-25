// Serves ../fixtures on two ports: 127.0.0.1:PORT for the pages, localhost:PORT+1 for the inner
// frame, which makes that frame cross-site as well as cross-origin.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const root = path.join(import.meta.dirname, "..", "fixtures");
const port = Number(process.argv[2] ?? 47811);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript" };
const serve = (req, res) => {
  const name = path.basename(new URL(req.url, "http://x").pathname);
  const file = path.join(root, name);
  if (!name || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[path.extname(name)] ?? "text/plain", "cache-control": "no-store" }).end(fs.readFileSync(file));
};
http.createServer(serve).listen(port, "127.0.0.1");
http.createServer(serve).listen(port + 1, "localhost");
