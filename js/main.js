// Puts the room together: the start screen, the decks, the 3D view and the panels around it.
import { Audio } from "./audio.js";
import { Catalog } from "./catalog.js";
import { Deck, MHZ, savedFirmware, hash, guestStorage } from "./deck.js";
import { SR } from "./timeline.js";
import { Transport } from "./transport.js";
import { ClockSync, ClockOut } from "./clock.js";
import { Sessions } from "./session-ui.js";
import { Jam, controlOf, mixKeys } from "./jam/ui.js";
import { readCode } from "./jam/net.js";
import { TapTempo } from "./tap.js";
import { decode, decodeLink } from "./session.js";
import { db } from "./db.js";
import { ClockDialog, showBpm } from "./clock-ui.js";
import { Picker } from "./picker.js";
import { MixerUI } from "./mixer-ui.js";
import { Room3D } from "./scene/room.js";
import { FM1Model } from "./scene/fm1.js";
import { VR } from "./scene/vr.js";
import { params, definition, MAX_DECKS, DECK_COLOURS } from "./params.js";
import { recipeFor } from "./recipes.js";
import { MainKeyboard, MidiRouter, describeTarget, describeSource, portKey } from "./midi.js";
import { KeyboardUI, MidiDialog, NOTE_KEYS } from "./midi-ui.js";

const $ = (s) => document.querySelector(s);
const el = (tag, className, ...kids) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  e.append(...kids);
  return e;
};
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(`fm1room.${key}`)); } catch { return null; } },
  set(key, v) { try { localStorage.setItem(`fm1room.${key}`, JSON.stringify(v)); } catch { /* private mode */ } },
};

// a first visit's rack
const DEFAULTS = ["felucca", "x0x", "amb", "melodee"];
const THEMES = [0, 2, 3, 4, 5, 6, 1];
// how far ahead a deck being played renders: the delay you feel (resting ones render further)
const LEADS = { lowest: 768, low: 1792, normal: 3328, safe: 7168 };

const catalog = new Catalog();
const room = { catalog, audio: null, transport: null, module: null, changed };
const decks = new Map(); // index -> Deck
const models = new Map();
let view3d = null, picker = null, mixerUI = null, keysUI = null, midiDialog = null;
let clockSync = null, clockOut = null, clockDialog = null, vr = null, sessions = null;
let selected = 0;

// ------------------------------------------------------------------ MIDI

const deckIndices = () => [...decks.keys()].sort((a, b) => a - b);
const defaultChannel = (i) => { const entry = decks.get(i)?.entry; return entry ? recipeFor(entry).channel : 0; };
const midiRoom = {
  decks: deckIndices,
  selected: () => selected,
  deckName: (i) => decks.get(i)?.entry?.name,
  defaultChannel,
  // 0: leave the channel as it was played
  deckChannel(i) { const { send } = router.deckSettings(i); return send === "auto" ? defaultChannel(i) : send; },
  sendDeck(i, bytes) { decks.get(i)?.midi(bytes); },
  sendOutput(key, bytes) { router.sendOutput(key, bytes); },
  play() { room.transport?.toggle(); },
  tap() { tapTempo(); },
  clock(port, status, time) { clockSync?.message(port, status, time); },
};
const keyboard = (midiRoom.keyboard = new MainKeyboard(midiRoom));
// a phone: one-row menus, and the keyboard zooms to what it plays
const compact = matchMedia("(max-width: 720px), (max-height: 520px)");
Object.assign(midiRoom, {
  compact: () => compact.matches,
  choose(i) { focus({ type: "deck", index: i }); },
  resized: () => measure(),
});
const router = new MidiRouter(midiRoom);

// ------------------------------------------------------------------ loading

const catalogReady = catalog.load();
const moduleReady = fetch("vendor/fm1-emu/fm1_web.wasm")
  .then((r) => { if (!r.ok) throw new Error(`the emulator did not load (HTTP ${r.status})`); return r.arrayBuffer(); })
  .then((bytes) => WebAssembly.compile(bytes));
moduleReady.catch((e) => { $("#start-note").textContent = e.message; });

{
  const cores = navigator.hardwareConcurrency || 4;
  // (half of a processor's "cores" are often shared threads or small ones)
  const suggested = Math.max(2, Math.min(MAX_DECKS, Math.floor(cores * 0.5)));
  const count = $("#start-count");
  for (let n = 1; n <= MAX_DECKS; n++) count.add(new Option(`${n}`, n));
  const saved = store.get("decks");
  count.value = saved?.length || Math.min(4, suggested);
  $("#start-note").textContent = `This device reports ${cores} processor cores: about ${suggested} FM-1s should be comfortable. You can add or remove them later.`;
  $("#start-latency").value = store.get("latency") || (matchMedia("(pointer: coarse)").matches ? "safe" : "normal");
}

// ------------------------------------------------------------------ jamming

const jam = new Jam(room, {
  decks, models,
  view: () => view3d,
  toast: (text) => toast(text),
  capture: (name) => captureSession(name),
  apply: (session) => applySession(session),
  addDeck: (index) => addDeck(false, index),
  removeDeck: (index) => removeDeck(index),
  // what this player has hold of at this moment
  holding: () => [
    ...(view3d?.holding().map(controlOf) ?? []),
    ...(mixerUI?.holding ?? []),
    ...(vr?.hands.map((h) => h.grab && h.grab.mode !== "key" ? controlOf(h.grab.control) : null) ?? []),
  ].filter(Boolean),
});
Object.assign(room, {
  local: (name, deck, ...args) => jam.local(name, deck, ...args),
  jamming: () => !!jam.link,
  deckCount: () => decks.size,
  touched: (i) => touched(i),
  toast: (text) => toast(text),
});

const invited = readCode(location.hash.match(/^#jam=([A-Za-z0-9-]+)/)?.[1] ?? "");
if (invited) {
  $("#join-code").value = invited;
  $("#shared-note").textContent = `You are invited to the jam ${invited}. Press "Join a jam".`;
  $("#shared-note").hidden = false;
}

$("#join").addEventListener("click", async () => {
  const code = readCode($("#join-code").value);
  const button = $("#join");
  if (!code) { $("#start-note").textContent = "A jam code is eight letters and numbers."; return; }
  button.disabled = $("#enter").disabled = true;
  button.textContent = "Joining… the host has to let you in";
  try {
    room.audio = await Audio.create(LEADS[$("#start-latency").value]); // within the click, so iOS lets it play
    room.module = await moduleReady;
    const hello = await jam.join(code);
    history.replaceState(null, "", location.pathname);
    document.body.classList.add("guest");
    // this browser's own room is left as it was
    room.prefix = "jam:";
    params.volatile = true;
    guestStorage();
    await open(0, hello);
  } catch (error) {
    console.error(error);
    $("#start-note").textContent = `Could not join: ${error.message}.`;
    button.disabled = $("#enter").disabled = false;
    button.textContent = "Join a jam";
  }
});

// ------------------------------------------------------------------ a shared setup

/** What the address asks to open: "#s=…" (a link's setup) or "?session=https://…" (a file). */
async function readShared() {
  const code = location.hash.match(/^#s=(.*)$/)?.[1];
  const from = new URLSearchParams(location.search).get("session");
  if (!code && !from) return null;
  if (code) return { kind: "link", setup: await decodeLink(code), where: "a link" };
  const url = new URL(from, location.href);
  if (url.protocol !== "https:" && url.origin !== location.origin) throw new Error("a shared session file must be on an https address");
  const r = await fetch(url, { signal: AbortSignal.timeout?.(30000) });
  if (!r.ok) throw new Error(`the shared session did not load (HTTP ${r.status})`);
  if (Number(r.headers.get("content-length")) > 100 << 20) throw new Error("that file is far larger than a session");
  return { kind: "file", setup: await decode(new Uint8Array(await r.arrayBuffer())), where: url.host };
}

let shared = null;
function lookForShared() {
  shared = readShared().then((found) => {
    if (found && !view3d) {
      const note = $("#shared-note");
      note.textContent = `A shared setup, "${found.setup.name}", from ${found.where}: ${found.setup.decks.length} FM-1s at ${found.setup.bpm} BPM. Enter the room to open it.`;
      note.hidden = false;
    }
    return found;
  }).catch((error) => {
    if (view3d) toast(error.message);
    else Object.assign($("#shared-note"), { textContent: `The shared setup cannot be opened: ${error.message}.`, hidden: false });
    return null;
  });
  return shared;
}
lookForShared();

/** Turn a link's firmware names into this browser's firmwares, with saved data where it fits. */
async function resolveLink(setup) {
  const notes = [];
  const rack = await Promise.all(setup.decks.map(async (d) => {
    const entry = d.id ? catalog.find(d.id) : null;
    const n = d.index + 1;
    if (!entry) {
      if (d.own) notes.push(`FM-1 ${n} had the sharer's own firmware "${d.own}", which a link cannot carry.`);
      else if (d.id) notes.push(`FM-1 ${n}: the firmware "${d.id}" is not in the lists now.`);
    }
    const out = { ...d, entry, pkg: null, keepSaves: true };
    if (entry && d.flash) {
      try {
        const pkg = await catalog.fetchPackage(entry);
        if ((await hash(pkg)) === d.hash) Object.assign(out, { pkg, keepSaves: false });
        else { notes.push(`FM-1 ${n}: ${entry.name} has a newer version, so the shared saved data was left out.`); out.flash = null; }
      } catch { out.flash = null; notes.push(`FM-1 ${n}: ${entry.name} did not download.`); }
    } else out.flash = null;
    return out;
  }));
  return { session: { ...setup, decks: rack }, notes };
}

async function openShared(found) {
  if (!found) return false;
  const done = () => history.replaceState(null, "", location.pathname);
  const returning = !!store.get("visited");
  if (returning && !confirm(`Open the shared setup "${found.setup.name}"?\n\nThe room you have here is kept first, under Session, as "Before a shared setup".`)) { done(); return false; }
  await catalogReady;
  if (returning && [...decks.values()].some((d) => d.entry)) await sessions.keep("Before a shared setup");
  let session = found.setup, notes = [];
  if (found.kind === "link") ({ session, notes } = await resolveLink(found.setup));
  await applySession(session);
  store.set("visited", true);
  done();
  toast(notes.length ? notes.join(" ") : `Opened the shared setup "${session.name}".`);
  return true;
}

addEventListener("hashchange", async () => {
  if (!location.hash.startsWith("#s=")) return;
  const found = await lookForShared();
  if (view3d && found) openShared(found).catch((error) => toast(error.message));
});

$("#enter").addEventListener("click", async () => {
  const button = $("#enter");
  button.disabled = true;
  button.textContent = "Opening the room…";
  try {
    if (!window.isSecureContext) throw new Error("Open the room over https, or as http://localhost on this computer: browsers only allow its audio engine there.");
    const latency = $("#start-latency").value;
    store.set("latency", latency);
    $("#latency").value = latency;
    room.audio = await Audio.create(LEADS[latency]); // within the click, so iOS lets it play
    room.module = await moduleReady;
    await open(Number($("#start-count").value));
  } catch (error) {
    console.error(error);
    $("#start-note").textContent = error.message;
    button.disabled = false;
    button.textContent = "Enter the room";
  }
});

/** `hello`: given when joining someone's jam, whose room is then built here. */
async function open(count, hello = null) {
  const guest = !!hello;
  room.transport = new Transport(room.audio, () => decks.values());
  room.transport.volatile = guest;
  room.transport.onchange = drawTransport;
  const time = { now: () => performance.now(), frameAt: (ms) => room.audio.frameAt(ms), timeOf: (f) => room.audio.timeOf(f) };
  clockSync = new ClockSync(room.transport, time);
  clockOut = new ClockOut(room.transport, time, clockSync, (key, bytes, when) => router.sendOutput(key, bytes, when));
  room.transport.onstart = (frame, status) => clockOut.message(status, frame);
  clockDialog = new ClockDialog($("#clock-dialog"), { transport: room.transport, sync: clockSync, router, decks: () => [...decks.values()] });
  if (!guest) setInterval(() => { clockOut.pump(); }, 25);
  setInterval(() => { clockSync.watch(); clockDialog.render(); }, 250);
  view3d = new Room3D($("#room"), hooks);
  mixerUI = new MixerUI($("#mixer-panel .strips"), (key) => router.pick(key), (key) => jam.claim(key));
  keysUI = new KeyboardUI($("#keys-panel"), keyboard, router, midiRoom);
  midiDialog = new MidiDialog($("#midi-dialog"), router, midiRoom, () => { router.setLearning(true); toggleMixer(true); });
  router.subscribe(drawMidi);
  // ports allowed on an earlier visit come straight back
  if (router.state.enabled && navigator.requestMIDIAccess) router.enable().catch(() => {});
  picker = new Picker($("#picker"), catalog, (index, entry) => decks.get(index)?.choose(entry));
  sessions = new Sessions($("#session-dialog"), { capture: captureSession, apply: applySession, toast });
  room.audio.onStats = stats;
  if (!guest) params.set("room.unplugged", 0, "system"); // every visit starts plugged in
  params.subscribe((key) => { if (key.startsWith("room.")) drawRoomSwitches(true); });

  const saved = guest ? [] : store.get("decks") || [];
  const indices = saved.slice(0, count);
  for (let i = 0; indices.length < count && i < MAX_DECKS; i++) if (!indices.includes(i)) indices.push(i);
  for (const i of indices.sort((a, b) => a - b)) createDeck(i);
  $("#start").hidden = true;
  $("#bar").hidden = $("#strip").hidden = false;
  rebuild();
  drawRoomSwitches();
  drawTransport();
  // the renderer's loop runs on the screen and, in VR, at the headset's pace
  view3d.renderer.setAnimationLoop(animate);
  offerVR();
  if (guest) {
    await catalogReady;
    toast("Joining the jam: your FM-1s are starting…");
    await jam.enter(hello);
    toast("You are in. Your device makes your sound.");
    return;
  }

  await catalogReady;
  if (catalog.error) toast(catalog.error);
  const found = await shared;
  if (found) {
    // someone who has been here keeps their room first, so it has to be running
    if (!store.get("visited")) { if (await openShared(found)) return; }
  }
  // boot a few at a time: each boot keeps a core busy for a second or two
  const queue = [...decks.values()];
  const next = async () => {
    for (let deck = queue.shift(); deck; deck = queue.shift()) {
      const wanted = savedFirmware(deck.index);
      // null: emptied by hand; undefined or unknown: the defaults
      const first = store.get("visited") ? wanted : wanted || DEFAULTS[deck.index];
      // (a firmware that came with a session is kept with this FM-1)
      const pin = first && (await db.get(`pin:${deck.index}`));
      const entry = first && (catalog.find(first) || (pin?.id === first ? pin.entry : null));
      if (entry) await deck.load(entry);
    }
    store.set("visited", true);
  };
  // as many boots at once as there are cores to spare
  const atOnce = Math.max(2, Math.min(6, Math.floor((navigator.hardwareConcurrency || 4) / 3)));
  await Promise.all(Array.from({ length: atOnce }, next));
  if (found) await openShared(found).catch((error) => toast(error.message));
}

// ------------------------------------------------------------------ decks

function createDeck(index) {
  const deck = new Deck(index, room);
  decks.set(index, deck);
  const model = new FM1Model(index, THEMES[index % THEMES.length], DECK_COLOURS[index]);
  models.set(index, model);
  room.audio.addChannel(index);
  showScreen(deck);
  return deck;
}

function rebuild() {
  const order = [...decks.keys()].sort((a, b) => a - b);
  const strips = order.map((index) => ({ index, name: decks.get(index).entry?.name }));
  view3d.setDecks(order.map((i) => models.get(i)), strips);
  mixerUI.build(strips);
  $("#cards").replaceChildren(...order.map((i) => card(decks.get(i))));
  keysUI.refresh();
  $("#add").disabled = decks.size >= MAX_DECKS;
  if (!jam.guest) store.set("decks", order);
  measure();
}

/** A new FM-1. `index`: the number another player gave it. Returns its number. */
function addDeck(choose = true, index = null) {
  // a guest asks the host, who numbers it and tells everyone
  if (jam.guest && index === null) { jam.link.send({ t: "act", name: "add", deck: null, args: [null] }); return; }
  let i = index ?? 0;
  if (index === null) while (decks.has(i)) i++;
  if (i >= MAX_DECKS || decks.has(i)) return;
  createDeck(i);
  rebuild();
  if (choose) { select(i); picker.open(i); }
  jam.local("add", null, i);
  return i;
}

async function removeDeck(index) {
  const deck = decks.get(index);
  if (!deck || decks.size < 2) return;
  jam.local("remove", null, index);
  decks.delete(index);
  await deck.unload();
  room.audio.removeChannel(index);
  models.delete(index);
  if (view3d.view.index === index) focus({ type: "room" });
  if (selected === index) selected = [...decks.keys()][0];
  rebuild();
}

function showScreen(deck) {
  const model = models.get(deck.index);
  if (!model) return;
  if (!deck.entry) model.setMessage("EMPTY", "Tap this screen to choose a firmware");
  else if (deck.status === "error") model.setMessage("STOPPED", deck.message);
  else if (!deck.powered) model.setMessage("OFF", "Powered down to save processor time");
  else if (deck.lcd) model.setScreen(deck.lcd);
  else model.setMessage(deck.entry.name, deck.message, deck.status === "booting" ? deck.progress || 0 : null);
}

function changed(deck, what) {
  if (decks.get(deck.index) !== deck) return;
  const model = models.get(deck.index);
  if (what === "screen") showScreen(deck);
  if (what === "screen" || what === "leds" || what === "input") model.setLeds(deck.leds, deck.held);
  if (what === "firmware") {
    model.setTitle(deck.entry?.name, deck.entry ? [deck.entry.version, deck.entry.author].filter(Boolean).join(" · ") : "");
    model.setLeds(deck.leds, deck.held);
    showScreen(deck);
    rebuild();
  }
  if (what === "status") {
    showScreen(deck);
    if (deck.status === "error") toast(`FM-1 ${deck.index + 1}: ${deck.message}`);
  }
  if (what !== "leds" && what !== "screen" && what !== "input") updateCard(deck);
}

// ------------------------------------------------------------------ sessions

/** The room as it is now. */
async function captureSession(name) {
  const rack = await Promise.all(deckIndices().map(async (index) => {
    const d = decks.get(index);
    return {
      index, entry: d.entry, pkg: d.entry ? d.pkg : null, flash: await d.snapshot(), hash: d.packageHash,
      mode: d.mode, nudge: d.nudgeMs, mhz: d.mhz, powered: d.powered, pot: d.pot,
    };
  }));
  const { quantize, source, outputs, offsetMs } = clockSync.state;
  const { routes, decks: channels, mappings } = router.state;
  return {
    name, saved: new Date().toISOString(), bpm: room.transport.bpm,
    mix: Object.fromEntries(mixKeys().map((k) => [k, params.get(k)])),
    clock: { quantize, source, outputs, offsetMs }, keyboard: keyboard.state,
    midi: { routes, decks: channels, mappings }, decks: rack,
  };
}

/** Make the room into a (checked) session. */
function applySession(s) { return jam.quietly(() => buildSession(s)); }

async function buildSession(s) {
  room.transport.stop("system");
  keyboard.panic();
  view3d.releaseLatched();
  router.setLearning(false);
  for (const k of mixKeys()) params.set(k, s.mix[k] ?? definition(k).def, "system");
  // MIDI routing: the session's ports are added to the ones this computer knows
  const visiting = jam.guest; // in someone else's jam, MIDI, keyboard and clock set-up stay mine
  if (s.midi && !visiting) {
    Object.assign(router.state, { routes: { ...router.state.routes, ...s.midi.routes }, decks: s.midi.decks, mappings: s.midi.mappings });
    router.last.clear();
    router.save();
  }
  if (s.keyboard && !visiting) keyboard.set(s.keyboard);
  clockSync.set(visiting ? { quantize: s.clock.quantize, source: "internal", outputs: [] } : s.clock);
  room.transport.setBpm(s.bpm, "system");
  drawTransport();

  const wanted = new Set(s.decks.map((d) => d.index));
  for (const d of s.decks) if (!decks.has(d.index)) createDeck(d.index);
  for (const index of deckIndices()) if (!wanted.has(index)) await removeDeck(index);
  if (!wanted.has(selected)) selected = deckIndices()[0];
  rebuild();
  select(deckIndices()[0]);
  focus({ type: "room" });
  const queue = [...s.decks];
  const next = async () => {
    for (let d = queue.shift(); d; d = queue.shift()) {
      const deck = decks.get(d.index);
      models.get(d.index).setPot(d.pot);
      await deck.restore(d);
    }
  };
  await Promise.all([next(), next()]);
  jam.resendAll(); // hosting: the others start again from the new room
}

// ------------------------------------------------------------------ deck cards

function card(deck) {
  const i = deck.index;
  const name = el("button", "fw", deck.entry?.name || "Choose firmware…");
  name.type = "button";
  name.title = "Choose firmware";
  name.addEventListener("click", () => picker.open(i));
  const badge = el("button", "badge", String(i + 1));
  badge.type = "button";
  badge.title = "Look at this FM-1";
  badge.addEventListener("click", () => focus(view3d.view.type === "deck" && view3d.view.index === i ? { type: "room" } : { type: "deck", index: i }));
  const run = el("button", "run");
  run.type = "button";
  run.addEventListener("click", () => { if (deck.running) deck.stopOnBar(); else deck.startOnBar(); });
  const more = el("button", "more", "⚙");
  more.type = "button";
  more.title = "Settings for this FM-1";
  more.addEventListener("click", () => settings(i));
  const state = el("button", "state");
  state.type = "button";
  state.addEventListener("click", () => { if (decks.get(i)?.advice) showAdvice(i, true); else settings(i); });
  const node = el("li", "card", badge, name, state, run, more);
  node.style.setProperty("--deck", DECK_COLOURS[i]);
  node.dataset.deck = i;
  node.addEventListener("pointerdown", () => select(i));
  deck.card = { node, run, state };
  updateCard(deck);
  return node;
}

function updateCard(deck) {
  const c = deck.card;
  if (!c) return;
  c.node.classList.toggle("selected", deck.index === selected);
  c.run.disabled = !deck.entry || deck.status !== "live" || deck.mode === "off";
  c.run.textContent = deck.running ? "■" : "▶";
  c.run.title = deck.running ? "Stop on the next bar" : "Start on the next bar";
  c.run.classList.toggle("on", deck.running);
  const advice = deck.status === "live" && deck.powered ? deck.advice : null;
  const warn = !!advice;
  c.state.textContent = !deck.entry ? "" : deck.status === "live"
    ? (deck.powered ? (advice ? `⚠ ${advice.to ? `${advice.to}?` : `${Math.round(deck.load_ * 100)}%`}` : `${Math.round(deck.load_ * 100)}%`) : "off")
    : deck.status === "booting" ? "boot…" : deck.status === "error" ? "error" : "…";
  c.state.classList.toggle("warn", warn || deck.status === "error");
  c.node.classList.toggle("struggling", warn);
  c.state.title = advice ? advice.text : "Share of one processor core this FM-1 uses (over 100% it cannot keep up)";
}

function select(i) {
  const moved = i !== selected;
  selected = i;
  for (const d of decks.values()) d.card?.node.classList.toggle("selected", d.index === i);
  if (!moved) return;
  sendActive();
  keysUI?.refresh();
  if (compact.matches) decks.get(i)?.card?.node.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function settings(i) {
  const deck = decks.get(i);
  const dialog = $("#settings");
  const f = deck.entry;
  const q = (s) => dialog.querySelector(s);
  const sync = q(".sync-mode");
  sync.value = deck.mode;
  sync.onchange = () => deck.setSync(sync.value);
  q("h2").textContent = `FM-1 number ${i + 1}${f ? `: ${f.name}` : ""}`;
  q(".about").textContent = f ? f.about : "No firmware loaded.";
  q(".recipe").textContent = f ? recipeFor(f).note : "";
  q(".advice-text").hidden = !deck.advice;
  q(".advice-text").textContent = deck.advice?.text || "";
  const auto = q(".auto-clock");
  auto.checked = autoClock();
  auto.onchange = () => store.set("autoclock", auto.checked);
  drawDeckMidi(i, q(".deck-midi"));
  const repo = q(".repo");
  repo.hidden = !f?.repo;
  if (f?.repo) repo.href = f.repo;
  const mhz = q(".mhz");
  mhz.replaceChildren(...MHZ.map((m) => new Option(`${m} MHz${f?.minMhz === m ? " (needs this)" : ""}`, m)));
  mhz.value = deck.mhz;
  mhz.onchange = () => { deck.mhz = Number(mhz.value); deck.mhzChosen = true; deck.remember(); deck.reload(); };
  const nudge = q(".nudge"), nudgeValue = q(".nudge-value");
  nudge.value = deck.nudgeMs;
  nudgeValue.textContent = `${deck.nudgeMs} ms`;
  nudge.oninput = () => { deck.setSync(deck.mode, Number(nudge.value)); nudgeValue.textContent = `${nudge.value} ms`; };
  for (const b of dialog.querySelectorAll("[data-tempo]")) b.onclick = () => deck.nudgeTempo(Number(b.dataset.tempo));
  const power = q(".power");
  power.textContent = deck.powered ? "Power off" : "Power on";
  power.onclick = () => { deck.setPower(!deck.powered); power.textContent = deck.powered ? "Power off" : "Power on"; };
  q(".reload").onclick = async () => {
    dialog.close();
    await catalog.loadLocal();
    deck.reload();
  };
  q(".reset").hidden = !!jam.link; // it would restart only this player's FM-1
  q(".reset").onclick = () => {
    if (!confirm(`Erase the settings and patterns FM-1 ${i + 1} has saved for ${f.name}, and reboot it?`)) return;
    dialog.close();
    deck.factoryReset();
  };
  q(".eject").onclick = () => { dialog.close(); jam.local("eject", i); deck.unload(); };
  q(".remove").onclick = () => { dialog.close(); removeDeck(i); };
  q(".remove").disabled = decks.size < 2;
  for (const s of [".sync-mode", ".mhz", ".nudge", ".power", ".reload", ".reset", ".eject"]) q(s).disabled = !f;
  dialog.showModal();
}

/** Which hardware ports play this FM-1, and on which channels. */
function drawDeckMidi(i, box) {
  if (!router.access) {
    if (!navigator.requestMIDIAccess) { box.replaceChildren(el("p", "small", "This browser has no Web MIDI.")); return; }
    const enable = el("button", "", "Enable hardware MIDI");
    enable.type = "button";
    enable.addEventListener("click", () => router.enable().then(() => drawDeckMidi(i, box)).catch((e) => toast(`MIDI was not allowed: ${e.message}`)));
    box.replaceChildren(enable);
    return;
  }
  const ports = router.inputs().map(portKey);
  const list = el("div", "port-list", ...ports.map((port) => {
    const tick = el("input");
    tick.type = "checkbox";
    tick.checked = router.routes(port).has(i);
    tick.addEventListener("change", () => {
      router.setRoute(port, i, tick.checked);
      // played straight into this FM-1, a port leaves the main keyboard (or its notes would double)
      if (tick.checked) router.setRoute(port, "keys", false);
    });
    return el("label", "", tick, ` ${port}`);
  }));
  const s = router.deckSettings(i);
  const channels = [...Array(16).keys()].map((n) => [n + 1, `Ch ${n + 1}`]);
  const pick = (options, value, change) => {
    const select = el("select");
    for (const [v, t] of options) select.add(new Option(t, v));
    select.value = value;
    select.addEventListener("change", () => change(select.value));
    return select;
  };
  const auto = defaultChannel(i);
  box.replaceChildren(
    ports.length ? list : el("p", "small", "No MIDI inputs found: plug one in and open this again."),
    el("label", "", "Takes ", pick([[0, "all channels"], ...channels], s.accept, (v) => router.setDeck(i, { accept: Number(v) })),
      " sends it on ", pick([["auto", auto ? `auto (ch ${auto})` : "as played"], [0, "as played"], ...channels], s.send, (v) => router.setDeck(i, { send: v === "auto" ? v : Number(v) }))),
    el("p", "small", "A port ticked here stops playing the main keyboard. The MIDI panel (⋯) shows every port at once."));
}

// ------------------------------------------------------------------ clock advice

const autoClock = () => !!store.get("autoclock");
const dismissed = new Map(); // deck -> advice already waved away
let advising = null;

function showAdvice(i, asked = false) {
  const deck = decks.get(i);
  const advice = deck?.advice;
  if (!advice) return;
  if (asked) dismissed.delete(i);
  advising = i;
  const bar = $("#advice");
  bar.querySelector("span").textContent = `FM-1 ${i + 1}: ${advice.text}`;
  const act = bar.querySelector(".do");
  act.hidden = !advice.to;
  act.textContent = `Change to ${advice.to} MHz`;
  act.onclick = () => { bar.hidden = true; deck.changeClock(advice.to); };
  const always = bar.querySelector(".always");
  always.hidden = !advice.to || autoClock();
  always.onclick = () => { store.set("autoclock", true); bar.hidden = true; toast("Clocks will be changed for you when an FM-1 is stopped and untouched."); };
  bar.querySelector(".no").onclick = () => { bar.hidden = true; dismissed.set(i, `${advice.kind}${advice.to}`); };
  bar.hidden = false;
}

/** A few times a second: act where that is safe, otherwise say what would help. */
function advise() {
  const bar = $("#advice");
  let waiting = null;
  for (const [i, deck] of decks) {
    const a = deck.status === "live" && deck.powered ? deck.advice : null;
    if (!a) continue;
    // untouched since it started, there is nothing to lose; later, only if asked to
    const safe = a.to && deck.idle() && !jam.link && (!deck.used || autoClock());
    if (safe) {
      toast(`FM-1 ${i + 1}: ${deck.entry.name} restarted at ${a.to} MHz so that it keeps up.`);
      deck.changeClock(a.to);
    } else if (dismissed.get(i) !== `${a.kind}${a.to}` && waiting === null) waiting = i;
  }
  if (waiting !== null && (bar.hidden || advising === waiting)) showAdvice(waiting);
  else if (!bar.hidden && !decks.get(advising)?.advice) bar.hidden = true;
}

// ------------------------------------------------------------------ hooks from the 3D view

const hooks = {
  key(i, id, down) { if (down) select(i); decks.get(i)?.key(id, down); },
  touch(hit) { return jam.claim(controlOf(hit)); },
  /** The clock box's knob: bigger steps at faster tempos. */
  tempo(steps) {
    const t = room.transport;
    if (t.external) return toast("The tempo is coming from an external clock.");
    const size = t.bpm >= 300 ? 5 : t.bpm >= 200 ? 2 : 1;
    t.setBpm(Math.max(1, Math.round(t.bpm) + steps * size));
  },
  clockAction(action) {
    const t = room.transport;
    view3d.clockBox.press(action);
    if (action === "play") t.toggle();
    else if (action === "tap") tapTempo();
    else if (action === "more") clockDialog.open();
    else if (action === "quantize") clockSync.set({ quantize: { bar: "beat", beat: "now", now: "bar" }[clockSync.state.quantize] });
    else if (t.external) toast("The tempo is coming from an external clock.");
    else t.setBpm({ half: t.bpm / 2, double: t.bpm * 2, minus: t.bpm - 1, plus: t.bpm + 1, reset: 120 }[action]);
  },
  enc(i, enc, clicks) {
    if (!jam.claim(`d${i}.e${enc}`)) return;
    select(i);
    models.get(i)?.turn(enc, clicks);
    decks.get(i)?.encoder(enc, clicks);
    if (jam.hosting) jam.link.broadcast({ t: "turn", deck: i, enc, clicks });
  },
  pot(i, d) {
    const deck = decks.get(i);
    if (!deck || !jam.claim(`d${i}.pot`)) return;
    select(i);
    deck.setPot(deck.pot + d);
    models.get(i).setPot(deck.pot);
    if (jam.hosting) jam.link.broadcast({ t: "pot", deck: i, v: deck.pot });
  },
  screen(i) {
    select(i);
    if (!decks.get(i)?.entry) picker.open(i);
    else focus(view3d.view.type === "deck" && view3d.view.index === i ? { type: "room" } : { type: "deck", index: i });
  },
  focus(view) { focus(view); },
  learn(param) { return router.pick(param); },
  hover(hit, x, y) {
    if (!hit || ["body", "desk", "clock"].includes(hit.kind) || (hit.kind === "key" && hit.note)) return tip(null);
    if (hit.param) return hooks.value(hit.param, x, y);
    if (hit.kind === "screen") return tip(decks.get(hit.deck)?.entry ? "Click to zoom" : "Choose firmware", x, y);
    tip(hit.label, x, y);
  },
  value(param, x, y, brief) {
    if (!param) return tip(null);
    const d = definition(param);
    const channel = param.match(/^ch\.(\d+)\./);
    const where = channel ? `${Number(channel[1]) + 1} · ` : param.startsWith("rev") ? "Reverb · " : param.startsWith("dly") ? "Delay · " : "";
    const v = params.get(param);
    tip(`${where}${d.label}${d.fmt ? `: ${d.fmt(v)}` : `: ${v ? "on" : "off"}`}`, x, y);
    if (brief) { clearTimeout(tip.timer); tip.timer = setTimeout(() => tip(null), 900); }
  },
};

function tip(text, x, y) {
  const t = $("#tip");
  clearTimeout(tip.timer);
  if (!text) { t.hidden = true; return; }
  t.textContent = text;
  t.hidden = false;
  t.style.left = `${Math.min(x + 14, innerWidth - t.offsetWidth - 6)}px`;
  t.style.top = `${Math.max(6, y - 36)}px`;
}

function toast(text) {
  const t = $("#toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 6000);
}

// ------------------------------------------------------------------ views and top bar

function focus(view) {
  if (view.type === "deck") select(view.index);
  view3d.setView(view);
  $("#view-room").setAttribute("aria-pressed", String(view.type === "room"));
}

/** Tell the camera how much of the window the bars cover. */
function measure() {
  if (!view3d) return;
  const panel = $("#mixer-panel"), keys = $("#keys-panel");
  document.documentElement.style.setProperty("--strip", `${$("#strip").offsetHeight}px`);
  document.documentElement.style.setProperty("--keys", `${keys.hidden ? 0 : keys.offsetHeight}px`);
  const bottom = $("#strip").offsetHeight + (keys.hidden ? 0 : keys.offsetHeight) + (panel.hidden ? 0 : panel.offsetHeight) + 4;
  const top = $("#bar").offsetHeight + 4;
  document.documentElement.style.setProperty("--bar", `${$("#bar").offsetHeight}px`);
  // never leave the room less than a sliver to be framed in
  view3d.setInsets({ top, bottom: Math.min(bottom, innerHeight - top - 90) });
}

function toggleKeys(show = $("#keys-panel").hidden) {
  if (show && compact.matches) {
    toggleMixer(false);
    keysUI.more = false;
  }
  document.body.classList.toggle("keys-open", show);
  keysUI.show(show);
  $("#view-keys").setAttribute("aria-pressed", String(show));
  measure();
  if (compact.matches) focus(show ? { type: "deck", index: selected } : { type: "room" });
}

/** The menus out of the way, or back. */
function setClean(on) {
  document.body.classList.toggle("clean", on);
  $("#unclean").hidden = !on;
  openMenu(false);
  measure();
}

function openMenu(on) {
  $("#more").hidden = !on;
  $("#menu").setAttribute("aria-expanded", String(on));
}

/** On a phone the less urgent buttons live in the ⋯ menu too. */
function arrangeBar() {
  const home = compact.matches ? $("#more .moved") : null;
  for (const [id, back] of [["#add", "#bar nav.tools"], ["#session", "#bar nav.tools"], ["#jam", "#bar nav.tools"]]) (home || $(back)).append($(id));
  if (compact.matches) $("#more .moved").prepend($("#tap"));
  else $("#bar .transport").insertBefore($("#tap"), $("#clock"));
}
arrangeBar();

function drawMidi() {
  $("#midi").setAttribute("aria-pressed", String(!!router.access));
  document.body.classList.toggle("learning", router.learning);
  $("#learn-bar").hidden = !router.learning;
  for (const node of document.querySelectorAll("[data-param]")) node.classList.toggle("learn-target", router.learning && node.dataset.param === router.target);
  if (!router.learning) { router.learned = null; return; }
  const done = router.learned;
  $("#learn-bar span").textContent = router.target
    ? `${describeTarget(router.target)}: now move a control on your hardware.`
    : `${done ? `Mapped ${describeTarget(done.target)} to ${describeSource(done)}. ` : ""}Touch a mixer control to map it.`;
}
addEventListener("resize", measure);

function toggleMixer(show = $("#mixer-panel").hidden) {
  if (show && compact.matches && !$("#keys-panel").hidden) toggleKeys(false);
  $("#mixer-panel").hidden = !show;
  $("#view-mixer").setAttribute("aria-pressed", String(show));
  measure();
}

const taps = new TapTempo();
function tapTempo() {
  const t = room.transport;
  if (!t) return;
  if (t.external) return toast("The tempo is coming from an external clock.");
  const bpm = taps.tap(performance.now());
  if (bpm) t.setBpm(bpm);
  $("#tap-pad").textContent = bpm ? `Tap  ·  ${showBpm(t.bpm)} BPM` : "Tap again…";
  for (const b of [$("#tap"), $("#tap-pad")]) {
    b.classList.add("hit");
    setTimeout(() => b.classList.remove("hit"), 90);
  }
  clockDialog.render();
}

function drawRoomSwitches(announce = false) {
  const out = !!params.get("room.unplugged");
  $("#spatial").setAttribute("aria-pressed", String(!!params.get("room.spatial")));
  $("#unplug").setAttribute("aria-pressed", String(out));
  $("#unplug").textContent = out ? "🔌 Plug in" : "🔌 Unplug";
  if (view3d.cables.target === (out ? 1 : 0)) return;
  view3d.cables.setUnplugged(out);
  if (!announce) return;
  room.audio.thunk();
  toast(out ? "Cables out. Please enjoy the full majesty of a speaker the size of a coin." : "Plugged back in. Your ears may now relax.");
}

function drawTransport() {
  const t = room.transport;
  $("#play").textContent = t.playing ? "■" : "▶";
  $("#play").classList.toggle("on", t.playing);
  $("#play").title = t.playing ? "Stop everything (space)" : "Start everything (space)";
  if (document.activeElement !== $("#bpm")) $("#bpm").value = showBpm(t.bpm);
  for (const s of ["#bpm", "#tap", "#tap-pad"]) $(s).disabled = t.external;
  $("#clock").textContent = t.external ? "EXT clock" : "Clock";
  $("#clock").classList.toggle("external", t.external);
}

$("#play").addEventListener("click", () => room.transport.toggle());
$("#bpm").addEventListener("change", () => { room.transport.setBpm(Number($("#bpm").value) || room.transport.bpm); $("#bpm").value = showBpm(room.transport.bpm); });
$("#clock").addEventListener("click", () => clockDialog.open());
$("#clock-dialog").addEventListener("keydown", (e) => { if (e.code === "Backquote" && !e.repeat) { e.preventDefault(); tapTempo(); } });
$("#bpm").addEventListener("wheel", (e) => {
  e.preventDefault();
  room.transport.setBpm(Math.round(room.transport.bpm) + (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 10 : 1));
}, { passive: false });
$("#jam").addEventListener("click", () => jam.open());
// on the way down, where the beat is felt (and Enter or Space on a focused button)
for (const b of [$("#tap"), $("#tap-pad")]) {
  b.addEventListener("pointerdown", (e) => { e.preventDefault(); tapTempo(); });
  b.addEventListener("click", (e) => { if (e.detail === 0) tapTempo(); });
}
$("#add").addEventListener("click", () => addDeck());
$("#session").addEventListener("click", () => sessions.open());
for (const [id, key] of [["#spatial", "room.spatial"], ["#unplug", "room.unplugged"]]) {
  $(id).addEventListener("click", () => { if (!router.pick(key)) params.set(key, params.get(key) ? 0 : 1); });
}
$("#view-room").addEventListener("click", () => focus({ type: "room" }));
$("#view-mixer").addEventListener("click", () => toggleMixer());
$("#view-desk").addEventListener("click", () => { toggleMixer(false); focus(view3d.view.type === "mixer" ? { type: "room" } : { type: "mixer" }); });
$("#mixer-close").addEventListener("click", () => toggleMixer(false));
$("#view-keys").addEventListener("click", (e) => { toggleKeys(); e.currentTarget.blur(); });
$("#clean").addEventListener("click", () => setClean(true));
$("#unclean").addEventListener("click", () => setClean(false));
$("#menu").addEventListener("click", () => openMenu($("#more").hidden));
// the menu closes once something in it has been used (but not Tap), or on a touch elsewhere
$("#more").addEventListener("click", (e) => { if (e.target.closest("button, a") && !e.target.closest("#tap")) openMenu(false); });
addEventListener("pointerdown", (e) => { if (!$("#more").hidden && !e.target.closest("#more, #menu")) openMenu(false); }, true);
compact.addEventListener("change", () => {
  openMenu(false);
  arrangeBar();
  if (keysUI) { keysUI.signature = ""; keysUI.refresh(); }
  measure();
});
$("#keys-close").addEventListener("click", () => toggleKeys(false));
$("#midi").addEventListener("click", () => midiDialog.open());
$("#learn-done").addEventListener("click", () => router.setLearning(false));
$("#learn-play").addEventListener("click", () => router.pick("transport.play"));
$("#learn-tap").addEventListener("click", () => router.pick("transport.tap"));
function setLatch(on) {
  view3d.latchMode = on;
  if (!on) view3d.releaseLatched();
  $("#latch").setAttribute("aria-pressed", String(on));
}
$("#latch").addEventListener("click", () => setLatch(!view3d.latchMode));
$("#latency").addEventListener("change", () => {
  store.set("latency", $("#latency").value);
  room.audio.setLead(LEADS[$("#latency").value]);
});
$("#help-button").addEventListener("click", () => $("#help").showModal());
for (const d of document.querySelectorAll("dialog")) {
  d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
  d.querySelector(".close")?.addEventListener("click", () => d.close());
}

// ------------------------------------------------------------------ computer keyboard, files

const typing = (e) => e.target.closest?.('input:not([type="range"]), select, textarea, dialog');
const computerKeys = new Map(); // code -> [deck, id]

addEventListener("keydown", (e) => {
  if (view3d && (e.ctrlKey || e.metaKey) && e.code === "KeyS") {
    e.preventDefault();
    if (jam.guest) return;
    if (!document.querySelector("dialog[open]")) sessions.open();
    return;
  }
  if (!view3d || e.metaKey || e.ctrlKey || e.altKey || typing(e)) return;
  // with the main keyboard open, the letter keys are its keys
  if (keysUI.open && keysUI.key(e, true)) { e.preventDefault(); return; }
  const note = NOTE_KEYS.indexOf(e.code);
  const id = note >= 0 ? 21 + note : e.code === "KeyZ" ? 0 : e.code === "KeyX" ? 1 : null;
  if (id !== null && !keysUI.open) { // the selected FM-1's own keys, C4 upwards (F3 is matrix id 14)
    e.preventDefault();
    if (e.repeat || computerKeys.has(e.code)) return;
    computerKeys.set(e.code, [selected, id]);
    decks.get(selected)?.key(id, true);
    return;
  }
  const digit = e.code.match(/^Digit([0-9])$/);
  if (e.code === "Space") { e.preventDefault(); if (!e.repeat) room.transport.toggle(); }
  else if (e.code === "Enter") { const d = decks.get(selected); if (d && !e.target.closest("button")) { if (d.running) d.stopOnBar(); else d.startOnBar(); } }
  else if (digit) {
    const index = deckIndices()[Number(digit[1]) - 1];
    focus(index === undefined ? { type: "room" } : { type: "deck", index });
  } else if (e.code === "KeyM") toggleMixer();
  else if (e.code === "Backquote") { if (!e.repeat) tapTempo(); }
  else if (e.code === "KeyQ") toggleKeys();
  else if (e.code === "Escape") { view3d.releaseLatched(); router.setLearning(false); setClean(false); toggleMixer(false); focus({ type: "room" }); }
});
addEventListener("keyup", (e) => {
  if (keysUI?.open) keysUI.key(e, false);
  const held = computerKeys.get(e.code);
  if (!held) return;
  computerKeys.delete(e.code);
  decks.get(held[0])?.key(held[1], false);
});
addEventListener("blur", () => {
  for (const [i, id] of computerKeys.values()) decks.get(i)?.key(id, false);
  computerKeys.clear();
  keysUI?.releaseComputer();
});

addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", async (e) => {
  e.preventDefault();
  if (jam.guest) return;
  const dropped = [...(e.dataTransfer?.files || [])];
  const session = dropped.find((f) => /\.fm1room$/i.test(f.name));
  if (session && sessions) return sessions.openFile(session);
  const file = dropped.find((f) => /\.fwsc$/i.test(f.name));
  if (!file || !view3d) return;
  const over = e.target === $("#room") ? view3d.pick(e) : null;
  const card = e.target.closest?.(".card");
  const index = over?.deck ?? (card ? Number(card.dataset.deck) : selected);
  try { decks.get(index)?.choose(await catalog.addFile(file)); } catch (error) { toast(error.message); }
});

// iOS suspends audio when the app is left; any touch brings it back
addEventListener("pointerdown", () => { if (room.audio && room.audio.ctx.state !== "running") room.audio.ctx.resume(); }, true);

// ------------------------------------------------------------------ VR

/** What the panel inside the headset can do. */
const vrApp = {
  get transport() { return room.transport; },
  showBpm,
  decks: () => deckIndices().map((i) => decks.get(i)),
  selected: () => selected,
  select,
  empty: (i) => !decks.get(i)?.entry,
  firmwares: (kind) => catalog.all()
    .filter((f) => kind === "all" || (kind === "mine" ? f.mine : !f.mine && (f.kind === kind || (kind === "other" && !["synth", "drums", "groove", "chords", "tracker"].includes(f.kind)))))
    .sort((a, b) => (b.mine ? 1 : 0) - (a.mine ? 1 : 0) || b.installs - a.installs || a.name.localeCompare(b.name)),
  load: (i, entry) => decks.get(i)?.load(entry),
  canAdd: () => decks.size < MAX_DECKS,
  addDeck: () => addDeck(false),
  removeDeck,
  latch: () => !!view3d.latchMode,
  setLatch,
  panic: () => { view3d.releaseLatched(); keyboard.panic(); },
  recentre: () => vr.recentre(),
  leave: () => vr.leave(),
  tap: () => tapTempo(),
  toggle: (key) => params.set(key, params.get(key) ? 0 : 1),
  value: (key) => params.get(key),
  sessions: () => sessions.saved(),
  saveSession: () => sessions.keep(`VR ${new Date().toLocaleString()}`),
  loadSession: (name) => sessions.loadKept(name, { ask: false }),
  left: () => measure(),
};

async function offerVR() {
  if (!(await VR.supported())) return;
  vr = new VR(view3d, vrApp);
  $("#vr").hidden = false;
  measure();
}

$("#vr").addEventListener("click", async () => {
  try {
    await room.audio.ctx.resume();
    await vr.enter();
  } catch (error) { toast(`VR did not start: ${error.message}`); }
});

// ------------------------------------------------------------------ every frame

let lastDraw = 0, lastCards = 0, soundPlaced = "";
const levels = new Map();

// the FM-1s being played run close to the present; the others render well ahead, where a
// stall cannot be heard
const lastTouch = new Map();
let activeSent = "";
function touched(i) {
  const was = lastTouch.get(i) || 0;
  lastTouch.set(i, performance.now());
  if (performance.now() - was > 500) sendActive();
}
function sendActive() {
  if (!room.audio) return;
  const active = new Set([selected]);
  const now = performance.now();
  for (const [i, at] of lastTouch) if (now - at < 12_000) active.add(i);
  if (keysUI?.open) for (const d of keyboard.destinations()) if (d.target.deck !== undefined) active.add(d.target.deck);
  const slots = [...active].sort((a, b) => a - b);
  if (slots.join() === activeSent) return;
  activeSent = slots.join();
  room.audio.setActive(slots);
}

// after any gap in the sound, the pictures are drawn less often for a while
let easeUntil = 0, eased = false;

function stats(under, full) {
  const now = performance.now();
  for (const d of decks.values()) {
    d.dropoutRate = under[d.index] || 0;
    if (d.status === "live" && d.dropoutRate) easeUntil = now + 30_000;
    // still missing its audio with the longest cushion there is: this device has too much to do
    const settled = d.status === "live" && performance.now() - d.liveSince > 12_000;
    d.bad = settled && d.powered && d.dropoutRate > 4 && full[d.index] ? (d.bad || 0) + 1 : 0;
    if (d.bad === 4) toast(`This device cannot run this many FM-1s: power one off (⚙) or remove one. FM-1 ${d.index + 1} is falling behind.`);
  }
  const ease = now < easeUntil;
  if (ease !== eased) {
    eased = ease;
    for (const d of decks.values()) d.send({ type: "pace", ms: ease ? 150 : decks.size > 6 ? 90 : 45 });
  }
}

function meterLevel(id, analyser) {
  const peak = room.audio.level(analyser);
  const target = Math.max(0, Math.min(1, (20 * Math.log10(peak + 1e-5) + 48) / 48));
  const level = Math.max(target, (levels.get(id) || 0) * 0.86);
  levels.set(id, level);
  view3d.mixer.setMeter(id, level, peak);
  if (!$("#mixer-panel").hidden) mixerUI.setMeter(id, level, peak);
  return level;
}

function animate(now) {
  const dt = (now - lastDraw) / 1000;
  // leave the processor to the FM-1s: full speed only while something moves (30 on touch screens)
  if (!view3d.immersive && dt < (eased ? 1 / 21 : view3d.busy() && !view3d.touch ? 1 / 75 : 1 / 33)) return;
  lastDraw = now;
  for (const [i, c] of room.audio.channels) meterLevel(i, c.meter);
  const master = meterLevel("master", room.audio.masterMeter);
  const beat = room.transport.position();
  vr?.update(Math.min(0.1, dt));
  const unplugged = !!params.get("room.unplugged");
  let bounce = null;
  if (unplugged) {
    bounce = new Map();
    for (const [i, c] of room.audio.channels) if (c.tiny) bounce.set(i, Math.min(1, room.audio.level(c.tiny.meter) * 4));
  }
  view3d.frame(Math.min(0.1, dt), {
    level: master, beat, bounce,
    clock: { bpm: room.transport.bpm, playing: room.transport.playing, external: room.transport.external, quantize: clockSync.state.quantize },
  });
  if (unplugged || params.get("room.spatial")) {
    const scene = view3d.soundScene();
    const signature = [scene.at, scene.forward, scene.up, ...scene.sources.map((s) => s[1])].flat().map((v) => v.toFixed(2)).join() + unplugged + scene.sources.length;
    if (signature !== soundPlaced) { soundPlaced = signature; room.audio.setScene(scene); } // only when something moved
  }
  $("#position").textContent = beat.running ? `${beat.bar}.${beat.beat}` : "–.–";
  $("#position").classList.toggle("down", beat.running && beat.phase < 0.25);
  if (now - lastCards > 500) {
    lastCards = now;
    sendActive();
    advise();
    let total = 0;
    for (const d of decks.values()) { updateCard(d); if (d.status === "live" && d.powered) total += d.load_; }
    $("#cpu").textContent = `${total.toFixed(1)} / ${navigator.hardwareConcurrency || "?"} cores`;
    // from a key to the sound: the FM-1 is kept this far ahead, then the browser's own output
    const a = room.audio;
    if (a) {
      const out = (a.ctx.outputLatency || a.ctx.baseLatency || 0) * 1000, buffer = (a.baseLead / SR) * 1000;
      $("#delay").textContent = `≈ ${Math.round(out + buffer)} ms`;
      $("#delay").title = `Key to sound, not counting your MIDI keyboard's own delay: the room's buffer ${Math.round(buffer)} ms + the browser and sound card ${Math.round(out)} ms`;
    }
  }
}

// for the console and the browser tests
window.fm1room = { room, decks, models, params, keyboard, router, get view() { return view3d; }, get clock() { return clockSync; }, get vr() { return vr; }, jam };
