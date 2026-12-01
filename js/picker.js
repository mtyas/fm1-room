// The firmware chooser.

const KINDS = [["all", "All"], ["mine", "Mine"], ["synth", "Synths"], ["drums", "Drums"], ["groove", "Grooveboxes"], ["chords", "Chords"], ["tracker", "Trackers"], ["other", "Other"]];
const el = (tag, className, ...kids) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  e.append(...kids);
  return e;
};

export class Picker {
  constructor(dialog, catalog, onPick) {
    this.catalog = catalog;
    this.onPick = onPick;
    this.dialog = dialog;
    this.kind = "all";
    this.deck = 0;
    const $ = (s) => dialog.querySelector(s);
    this.title = $("h2");
    this.search = $("input[type=search]");
    this.list = $(".results");
    this.note = $(".note");
    this.file = $("input[type=file]");
    const chips = $(".chips");
    for (const [id, name] of KINDS) {
      const b = el("button", "", name);
      b.type = "button";
      b.dataset.kind = id;
      b.addEventListener("click", () => { this.kind = id; this.render(); });
      chips.append(b);
    }
    this.chips = chips;
    this.search.addEventListener("input", () => this.render());
    $(".close").addEventListener("click", () => dialog.close());
    $(".open-file").addEventListener("click", () => this.file.click());
    this.file.addEventListener("change", async () => {
      const f = this.file.files[0];
      this.file.value = "";
      if (!f) return;
      try { this.choose(await this.catalog.addFile(f)); } catch (e) { this.note.textContent = e.message; }
    });
  }

  async open(deck) {
    this.deck = deck;
    this.title.textContent = `Firmware for FM-1 number ${deck + 1}`;
    this.search.value = "";
    this.dialog.showModal();
    this.render();
    await this.catalog.loadLocal(); // a build made since the last look
    this.render();
  }

  choose(entry) {
    this.dialog.close();
    this.onPick(this.deck, entry);
  }

  render() {
    for (const b of this.chips.children) b.setAttribute("aria-pressed", String(b.dataset.kind === this.kind));
    const words = this.search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const found = this.catalog.all()
      .filter((f) => this.kind === "all" || (this.kind === "mine" ? f.mine : !f.mine && (f.kind === this.kind || (this.kind === "other" && !KINDS.some(([k]) => k === f.kind)))))
      .filter((f) => { const text = `${f.name} ${f.author} ${f.about} ${f.kind}`.toLowerCase(); return words.every((w) => text.includes(w)); })
      .sort((a, b) => (b.mine ? 1 : 0) - (a.mine ? 1 : 0) || (b.mine ? b.mtime - a.mtime : 0) || b.installs - a.installs || a.name.localeCompare(b.name));
    this.note.textContent = this.catalog.error || `${found.length} firmware${found.length === 1 ? "" : "s"}, most installed first. "New" ones have not been run in the emulator yet.`;
    this.list.replaceChildren(...found.map((f) => this.row(f)));
    this.list.scrollTop = 0;
  }

  row(f) {
    const pick = el("button", "pick",
      el("span", "name", el("b", "", f.name), " ", el("small", "", [f.version, f.author].filter(Boolean).join(" · "))),
      el("span", "tags",
        el("i", `kind k-${f.kind}`, f.kind),
        ...(!f.tested && !f.mine ? [el("i", "new", "new")] : []),
        ...(f.minMhz > 120 ? [el("i", "heavy", `${f.minMhz} MHz`)] : [])),
      el("span", "about", f.about || ""));
    pick.type = "button";
    pick.addEventListener("click", () => this.choose(f));
    const row = el("li", "", pick);
    if (f.repo) {
      const a = el("a", "repo", "↗");
      Object.assign(a, { href: f.repo, target: "_blank", rel: "noopener", title: "The firmware's own page: manual and controls" });
      row.append(a);
    }
    return row;
  }
}
