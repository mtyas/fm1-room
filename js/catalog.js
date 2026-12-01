// Where firmwares come from:
//   * the fm1-emu list (firmwares it has run), and the FM-1 Firmware Hub's catalog (which
//     adds kinds, popularity and the newest releases);
//   * your own builds, listed by this room's server from the folders beside it;
//   * any .fwsc file opened or dropped on a deck, kept in this browser.
import { db } from "./db.js";

const EMU_LIST = "https://joakimeriksson.github.io/fm1-emu/firmwares.json";
const HUB = "https://thefirmwarehub.com/";
const MAX_PACKAGE = 8 << 20;

async function list(url, key) {
  try {
    const r = await fetch(url, { cache: "no-cache", signal: AbortSignal.timeout?.(12000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const json = await r.json();
    db.set(key, json);
    return json;
  } catch {
    return db.get(key); // the last copy that loaded
  }
}

const firstKind = (kind) => (Array.isArray(kind) ? kind[0] : kind) || "other";
const httpsUrl = (u, base) => {
  try { const url = new URL(u, base); return url.protocol === "https:" ? url.href : null; } catch { return null; }
};

function merge(emu, hub) {
  const hubList = Array.isArray(hub?.firmwares) ? hub.firmwares : [];
  const byHub = new Map(hubList.map((h) => [h.id, h]));
  const out = [];
  const known = new Set();
  for (const f of emu?.firmwares ?? []) {
    if (f.byo || !f.package) continue; // M-VAVE's own download cannot be fetched by a page
    const h = byHub.get(f.hub);
    known.add(f.id);
    if (f.hub) known.add(f.hub);
    out.push({
      id: f.id, name: f.name, version: f.version, author: f.author, license: f.license, about: f.about,
      repo: httpsUrl(f.repo), package: httpsUrl(f.package),
      fallback: h?.pkg ? httpsUrl(h.pkg, HUB) : null,
      minMhz: f.minMhz || 0, kind: firstKind(h?.kind), installs: h?.installs || 0, tested: true,
    });
  }
  const skipped = emu?.skipped || {};
  for (const h of hubList) {
    if (!h?.id || !h.pkg || known.has(h.id) || skipped[h.id]) continue;
    if (h.devices && !h.devices.includes("m-vave-fm-1")) continue;
    out.push({
      id: h.id, name: h.name, version: String(h.version ?? ""), author: h.author || "", license: h.lic || "",
      about: h.what || "", repo: h.repo ? `https://github.com/${h.repo}` : null,
      package: httpsUrl(h.pkg, HUB), kind: firstKind(h.kind), installs: h.installs || 0, tested: false,
    });
  }
  return out.filter((f) => f.package);
}

export class Catalog {
  constructor() {
    this.online = [];
    this.local = [];
    this.files = [];
    this.error = "";
  }

  async load() {
    const [emu, hub] = await Promise.all([list(EMU_LIST, "list:emu"), list(`${HUB}catalog.json`, "list:hub")]);
    this.online = merge(emu, hub);
    if (!this.online.length) this.error = "The online firmware lists did not load. Your own files still work.";
    await Promise.all([this.loadLocal(), this.loadFiles()]);
  }

  /** Builds found beside the room by server.mjs (absent on a plain web host). */
  async loadLocal() {
    try {
      const r = await fetch("local-firmware.json", { cache: "no-store" });
      this.local = r.ok ? (await r.json()).map((f) => ({
        id: `local:${f.path}`, name: f.name, version: "", author: "your build", about: f.path,
        package: `local/${f.path.split("/").map(encodeURIComponent).join("/")}`,
        kind: "mine", installs: 0, tested: false, mine: true, mtime: f.mtime,
      })) : [];
    } catch { this.local = []; }
  }

  async loadFiles() {
    const keys = await db.keys("file:");
    this.files = keys.map((k) => this.fileEntry(String(k).slice(5)));
  }

  fileEntry(name) {
    return { id: `file:${name}`, name: name.replace(/\.fwsc$/i, ""), version: "", author: "opened file",
      about: name, kind: "mine", installs: 0, tested: false, mine: true };
  }

  async addFile(file) {
    if (file.size > MAX_PACKAGE) throw new Error(`${file.name} is too large to be a firmware package`);
    await db.set(`file:${file.name}`, new Uint8Array(await file.arrayBuffer()));
    await this.loadFiles();
    return this.fileEntry(file.name);
  }

  all() { return [...this.local, ...this.files, ...this.online]; }
  find(id) { return this.all().find((f) => f.id === id); }

  /** A package's bytes: from this browser's cache when it has this URL already. */
  async fetchPackage(entry) {
    if (entry.id.startsWith("file:")) {
      const bytes = await db.get(entry.id);
      if (!bytes) throw new Error("that file is no longer kept in this browser: open it again");
      return bytes;
    }
    if (entry.mine) { // always the build on disk now
      const r = await fetch(entry.package, { cache: "no-store" });
      if (!r.ok) throw new Error(`${entry.about}: HTTP ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    }
    let failure;
    for (const url of [entry.package, entry.fallback]) {
      if (!url) continue;
      const cached = await db.get(`pkg:${url}`);
      if (cached) return cached;
      try {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const bytes = new Uint8Array(await r.arrayBuffer());
        if (bytes.length > MAX_PACKAGE) throw new Error("too large to be a firmware package");
        db.set(`pkg:${url}`, bytes);
        return bytes;
      } catch (e) { failure = e; }
    }
    throw new Error(`${entry.name} could not be downloaded (${failure?.message || "no address"})`);
  }
}
