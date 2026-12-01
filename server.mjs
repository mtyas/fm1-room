// A small web server for the room. Needs Node 18 or later, nothing else.
//
//   node server.mjs                      this computer only: http://localhost:8431
//   node server.mjs --lan --cert c.pem --key k.pem
//                                        https for iPad / iPhone on your network
//   node server.mjs --port 9000 --firmware "D:\my builds"
//
// It also lists the .fwsc files in ./firmware, or in the folder given with --firmware (your
// own builds), so they appear under "Mine" and can be reloaded after a rebuild.
import http from "node:http";
import https from "node:https";
import os from "node:os";
import { createReadStream, readFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const PORT = Number(option("port", process.env.PORT || 8431));
const FIRMWARE = path.resolve(option("firmware", path.join(ROOT, "firmware")));
const LAN = args.includes("--lan");
const cert = option("cert"), key = option("key");

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png", ".fwsc": "application/octet-stream" };

async function findPackages(dir, depth = 0, out = []) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < 4 && !e.name.startsWith(".") && e.name !== "node_modules" && full !== ROOT) await findPackages(full, depth + 1, out);
    } else if (/\.fwsc$/i.test(e.name) && out.length < 200) {
      const s = await stat(full);
      out.push({ name: e.name.replace(/\.fwsc$/i, ""), path: path.relative(FIRMWARE, full).split(path.sep).join("/"), mtime: Math.round(s.mtimeMs) });
    }
  }
  return out;
}

/** `relative` inside `base`, or null when it would climb out. */
function inside(base, relative) {
  const full = path.resolve(base, `.${path.sep}${relative}`);
  return full.startsWith(base + path.sep) ? full : null;
}

async function handle(req, res) {
  const send = (code, type, body) => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" }); res.end(body); };
  if (req.method !== "GET" && req.method !== "HEAD") return send(405, "text/plain", "method not allowed");
  let name;
  try { name = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { return send(400, "text/plain", "bad address"); }
  if (name === "/local-firmware.json") return send(200, TYPES[".json"], JSON.stringify(await findPackages(FIRMWARE)));
  let file;
  if (name.startsWith("/local/")) file = /\.fwsc$/i.test(name) ? inside(FIRMWARE, name.slice(7)) : null;
  else file = inside(ROOT, name === "/" ? "index.html" : name.slice(1));
  if (!file) return send(404, "text/plain", "not found");
  try {
    const s = await stat(file);
    if (!s.isFile()) throw new Error("not a file");
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file).toLowerCase()] || "application/octet-stream", "Content-Length": s.size, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
    if (req.method === "HEAD") return res.end();
    createReadStream(file).on("error", () => res.destroy()).pipe(res);
  } catch { send(404, "text/plain", "not found"); }
}

const listener = (req, res) => handle(req, res).catch((e) => { console.error(e); res.destroy(); });
const secure = cert && key;
const server = secure ? https.createServer({ cert: readFileSync(cert), key: readFileSync(key) }, listener) : http.createServer(listener);
server.on("error", (e) => { console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is in use: try --port ${PORT + 1}` : e.message); process.exit(1); });
server.listen(PORT, LAN ? "0.0.0.0" : "127.0.0.1", async () => {
  const scheme = secure ? "https" : "http";
  console.log(`FM-1 Room:  ${scheme}://localhost:${PORT}`);
  if (LAN) {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) if (a.family === "IPv4" && !a.internal) console.log(`On your network:  ${scheme}://${a.address}:${PORT}`);
    }
    if (!secure) console.log("Note: other devices need https (--cert and --key); over plain http their browsers will not start the audio.");
  }
  console.log(`Your builds: ${(await findPackages(FIRMWARE)).length} .fwsc files under ${FIRMWARE}`);
  console.log("Press Ctrl+C to stop.");
});
