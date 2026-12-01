// The session dialog, and the sessions kept in this browser.
import { db } from "./db.js";
import { encode, decode, encodeLink, fileName, EXTENSION, PUBLIC_URL } from "./session.js";

const el = (tag, className, ...kids) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  e.append(...kids);
  return e;
};
const button = (text, onClick, title = "") => {
  const b = el("button", "", text);
  b.type = "button";
  if (title) { b.title = title; b.setAttribute("aria-label", title); }
  b.addEventListener("click", onClick);
  return b;
};
const defaultName = () => {
  const d = new Date(), two = (n) => String(n).padStart(2, "0");
  return `Session ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;
};

/** The address others can open: this one, unless the room runs on your own computer or network. */
export function shareBase(here = location) {
  const own = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])|\.local$/.test(here.hostname) || here.protocol === "file:";
  return own ? PUBLIC_URL : `${here.origin}${here.pathname}`;
}

export class Sessions {
  /** room: { capture(name) -> session, apply(session), toast(text) } */
  constructor(dialog, room) {
    this.dialog = dialog;
    this.room = room;
    this.busy = false;
    const q = (s) => dialog.querySelector(s);
    this.name = q(".session-name");
    this.list = q(".session-list");
    this.status = q(".session-status");
    this.file = q('input[type="file"]');
    this.wireShare();
    q(".save-here").addEventListener("click", () => this.keep(this.title()));
    q(".save-file").addEventListener("click", () => this.download(this.title()));
    q(".open-session").addEventListener("click", () => this.file.click());
    this.file.addEventListener("change", () => {
      const f = this.file.files[0];
      this.file.value = "";
      if (f) this.openFile(f);
    });
  }

  title() { return this.name.value.trim() || defaultName(); }

  wireShare() {
    const q = (s) => this.dialog.querySelector(s);
    const box = q(".share-link"), field = q(".link-text"), note = q(".link-note"), data = q(".link-data");
    q(".make-link").addEventListener("click", () => this.work("Making the link…", async () => {
      const session = await this.room.capture(this.title());
      const base = shareBase();
      field.value = `${base}#s=${await encodeLink(session, { data: data.checked })}`;
      const own = session.decks.filter((d) => d.entry && (d.entry.mine || /^(local|file):/.test(d.entry.id))).map((d) => d.index + 1);
      note.textContent = [
        `${field.value.length.toLocaleString()} characters.`,
        field.value.length > 4000 ? "Some chat apps cut long links: if it arrives broken, send the session file instead." : "",
        own.length ? `FM-1 ${own.join(", ")} runs your own firmware, which a link cannot carry: send the session file for that.` : "",
        base === PUBLIC_URL && !location.href.startsWith(PUBLIC_URL) ? `The link opens the published room at ${PUBLIC_URL}` : "",
      ].filter(Boolean).join(" ");
      box.hidden = false;
      this.say("");
    }));
    data.addEventListener("change", () => { box.hidden = true; });
    q(".copy-link").addEventListener("click", async () => {
      field.select();
      try { await navigator.clipboard.writeText(field.value); } catch { document.execCommand("copy"); }
      this.say("Link copied.");
    });
    const send = q(".send-link");
    send.hidden = !navigator.share;
    send.addEventListener("click", () => navigator.share({ title: `FM-1 Room: ${this.title()}`, url: field.value }).catch(() => {}));
    // phones and some desktops can hand a file straight to another app
    const file = q(".make-file");
    const test = () => new File([new Uint8Array(1)], `x${EXTENSION}`, { type: "application/octet-stream" });
    file.hidden = !navigator.canShare?.({ files: [test()] });
    file.addEventListener("click", () => {
      if (this.prepared) { // a second click: the share sheet needs a fresh one
        navigator.share({ files: [this.prepared], title: this.title() }).catch(() => {});
        this.prepared = null;
        file.textContent = "Send the session file…";
        return;
      }
      this.work("Preparing the file…", async () => {
        const name = this.title();
        this.prepared = new File([await encode(await this.room.capture(name))], fileName(name), { type: "application/octet-stream" });
        file.textContent = `Send ${this.prepared.name}`;
        this.say("Ready: press Send.");
      });
    });
  }

  open() {
    if (!this.name.value) this.name.value = this.current || defaultName();
    this.status.textContent = "";
    this.dialog.querySelector(".share-link").hidden = true; // the room may have changed since
    this.prepared = null;
    this.dialog.querySelector(".make-file").textContent = "Send the session file…";
    this.dialog.showModal();
    this.render();
  }

  say(text) {
    this.status.textContent = text;
    if (!this.dialog.open) this.room.toast(text);
  }

  /** One save or load at a time; failures are said, not thrown. */
  async work(doing, action) {
    if (this.busy) return this.say("Still busy with the last one.");
    this.busy = true;
    this.say(doing);
    try { await action(); } catch (error) {
      if (error.name === "AbortError") this.say("");
      else { console.error(error); this.say(`That did not work: ${error.message}`); }
    } finally { this.busy = false; }
  }

  /** The names kept here, newest first. */
  async saved() {
    const keys = await db.keys("session:");
    const all = await Promise.all(keys.map(async (k) => {
      const v = await db.get(k);
      return v && { name: String(k).slice(8), saved: v.saved, summary: v.summary };
    }));
    return all.filter(Boolean).sort((a, b) => b.saved - a.saved);
  }

  keep(name) {
    return this.work("Saving…", async () => {
      const session = await this.room.capture(name);
      const bytes = await encode(session);
      const summary = session.decks.map((d) => d.entry?.name || "empty").join(", ");
      await db.set(`session:${name}`, { bytes, saved: Date.now(), summary });
      if (!(await db.get(`session:${name}`))) throw new Error("this browser would not store it: save it to a file instead");
      this.current = name;
      await this.render();
      this.say(`Saved "${name}" in this browser.`);
    });
  }

  download(name, kept = null) {
    return this.work("Preparing the file…", async () => {
      const file = fileName(name);
      // desktop Chrome and Edge can ask where to put it (asked first, while the click still counts)
      const handle = window.showSaveFilePicker
        ? await window.showSaveFilePicker({ suggestedName: file, types: [{ description: "FM-1 Room session", accept: { "application/octet-stream": [EXTENSION] } }] })
        : null;
      const bytes = kept ? (await db.get(`session:${kept}`)).bytes : await encode(await this.room.capture(name));
      if (handle) {
        const out = await handle.createWritable();
        await out.write(bytes);
        await out.close();
      } else {
        const a = el("a");
        a.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
        a.download = file;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      }
      this.say(`Saved ${handle?.name || file}.`);
    });
  }

  openFile(file) {
    return this.work(`Reading ${file.name}…`, async () => {
      if (file.size > 100 << 20) throw new Error("that file is far larger than a session");
      await this.load(await decode(new Uint8Array(await file.arrayBuffer())));
    });
  }

  loadKept(name, { ask = true } = {}) {
    return this.work(`Opening "${name}"…`, async () => {
      const kept = await db.get(`session:${name}`);
      if (!kept) throw new Error("it is no longer here");
      await this.load(await decode(kept.bytes), ask);
    });
  }

  async load(session, ask = true) {
    const question = `Replace the room with "${session.name}"?\n\nThe FM-1s take the firmware and saved data from the session. Anything unsaved in the room now is lost.`;
    if (ask && !confirm(question)) return this.say("");
    await this.room.apply(session);
    this.current = session.name;
    this.name.value = session.name;
    this.dialog.close();
    this.room.toast(`Opened "${session.name}".`);
  }

  async render() {
    const all = await this.saved();
    this.list.replaceChildren(...all.map((s) => el("li", "",
      el("span", "what", el("b", "", s.name), el("small", "", `${new Date(s.saved).toLocaleString()} · ${s.summary || ""}`)),
      button("Load", () => this.loadKept(s.name)),
      button("⇩", () => this.download(s.name, s.name), `Save "${s.name}" to a file`),
      button("✕", async () => {
        if (!confirm(`Delete the saved session "${s.name}"?`)) return;
        await db.del(`session:${s.name}`);
        this.render();
      }, `Delete "${s.name}"`))));
    if (!all.length) this.list.replaceChildren(el("li", "small", "No sessions kept in this browser yet."));
  }
}
