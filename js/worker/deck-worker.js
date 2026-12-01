// A deck's own thread: runs one Engine and feeds its audio to the hub worklet over a
// MessagePort. The hub says where playback is ("play at p, stay `lead` frames ahead");
// this renders up to there. One CPU core per FM-1 is what makes four or more possible.
import { Engine } from "./engine.js";
import { SR, BLOCK, alignBlock } from "../timeline.js";

const MAX_BLOCKS = 48;      // per request, so panel input is never held up for long
let frameMs = 45;           // between screen and LED reports (longer when there are many FM-1s)

let module = null, port = null, engine = null;
let live = false, powered = true, started = false;
let early = [];             // timeline messages that arrived while booting
let busy = 0, rendered = 0; // for the load figure
let lastFrame = 0, lcdRevision = -1;
let flashSeen = 0, flashSaved = 0, flashChangedAt = 0;
let starvedBase = 0;

const post = (message, transfer) => self.postMessage(message, transfer ?? []);
const pause = () => new Promise((ok) => setTimeout(ok, 0));

async function boot(m) {
  live = false;
  frameMs = m.frameMs || frameMs;
  engine = await Engine.boot(module, m);
  engine.setSync(m.mode, m.nudge);
  engine.setTransport(m.transport);
  // run the boot as fast as this core goes, showing the screen as it comes up
  const bootMs = m.bootMs ?? 3500;
  while (engine.ms < bootMs && !engine.halted) {
    const t = performance.now();
    while (performance.now() - t < 60 && engine.ms < bootMs && !engine.halted) engine.run();
    report(performance.now(), Math.min(1, engine.ms / bootMs));
    await pause();
  }
  for (const step of m.macro ?? []) {
    engine.macroStep(step);
    report(performance.now(), 1);
    await pause();
  }
  let slice = performance.now();
  for (const step of m.replay ?? []) {
    engine.replayStep(step);
    if (performance.now() - slice > 60) {
      report(performance.now(), 1);
      await pause();
      slice = performance.now();
    }
  }
  starvedBase = engine.starved;
  flashSeen = flashSaved = engine.flashRevision();
  if (m.macro?.length) flashSaved = -1; // keep what the macro set
  for (const message of early.splice(0)) handle(message);
  engine.live();
  started = false;
  live = true;
  post({ type: "booted", restored: engine.restored });
}

function report(now, booting) {
  lastFrame = now;
  const revision = engine.lcdRevision();
  const lcd = revision !== lcdRevision ? engine.lcd() : null;
  lcdRevision = revision;
  const leds = engine.leds();
  const load = rendered ? busy / ((rendered / SR) * 1000) : 0;
  busy = 0;
  rendered = 0;
  post({ type: "frame", lcd, leds, load, booting, halted: engine.halted, starved: engine.starved - starvedBase },
    lcd ? [lcd.buffer, leds.buffer] : [leds.buffer]);
}

function saveFlash(now, force = false) {
  const revision = engine.flashRevision();
  if (revision !== flashSeen) { flashSeen = revision; flashChangedAt = now; }
  if (flashSeen === flashSaved) return false;
  if (!force && (now - flashChangedAt < 1000 || engine.flashBusy())) return false;
  flashSaved = flashSeen;
  const sectors = engine.savedSectors();
  post({ type: "flash", sectors }, [sectors.buffer]);
  return true;
}

function onHub({ data }) {
  if (!engine || !live || !powered) { port.postMessage({ ack: true }); return; }
  const { p, lead } = data;
  // first request, or so far behind that catching up is hopeless: rejoin at the playhead
  if (!started || engine.pos < p - SR / 2) {
    if (started) post({ type: "resync" });
    engine.seek(alignBlock(p + lead));
    if (!started) post({ type: "live", pos: engine.pos });
    started = true;
  }
  const blocks = Math.min(MAX_BLOCKS, Math.ceil((p + lead - engine.pos) / BLOCK));
  const t0 = performance.now();
  if (blocks > 0) {
    const f = engine.pos;
    const l = new Float32Array(blocks * BLOCK);
    const r = new Float32Array(blocks * BLOCK);
    try {
      for (let i = 0; i < blocks; i++) engine.render(l, r, i * BLOCK);
    } catch (error) {
      live = false;
      post({ type: "error", message: `the emulator stopped: ${error.message}` });
      port.postMessage({ ack: true });
      return;
    }
    port.postMessage({ f, l, r }, [l.buffer, r.buffer]);
    rendered += blocks * BLOCK;
  } else port.postMessage({ ack: true });
  const now = performance.now();
  busy += now - t0;
  if (now - lastFrame >= frameMs) { report(now); saveFlash(now); }
}

function handle(m) {
  // before the machine exists, only the timeline matters; keys pressed during a boot are dropped
  if (!engine || (!live && ["transport", "tempo", "event", "sync"].includes(m.type))) {
    if (["transport", "tempo", "event", "sync"].includes(m.type)) early.push(m);
    return;
  }
  switch (m.type) {
    case "key": engine.key(m.id, m.down); break;
    case "enc": engine.encoder(m.enc, m.clicks); break;
    case "pot": engine.pot(m.value); break;
    case "midi": engine.midi(m.bytes); break;
    case "pace": frameMs = m.ms; break;
    case "macro": for (const step of m.steps) engine.macroStep(step); engine.live(); started = false; break;
    case "transport": engine.setTransport(m.state); break;
    case "tempo": engine.changeTempo(m); break;
    case "event": engine.schedule(m.event); break;
    case "sync": engine.setSync(m.mode, m.nudge); break;
  }
}

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === "init") {
      module = m.module;
      port = m.port;
      port.onmessage = onHub;
    } else if (m.type === "boot") await boot(m);
    else if (m.type === "power") { powered = m.on; started = false; }
    else if (m.type === "snapshot") {
      if (!engine || !live) return post({ type: "snapshot", id: m.id, sectors: null });
      // let a write in progress finish, so no sector is caught half written
      for (let i = 0; i < 100 && engine.flashBusy(); i++) await new Promise((ok) => setTimeout(ok, 10));
      const sectors = engine.savedSectors();
      post({ type: "snapshot", id: m.id, sectors }, [sectors.buffer]);
    } else if (m.type === "flush") {
      if (engine && live) saveFlash(performance.now(), !engine.flashBusy());
      post({ type: "flushed" });
    } else handle(m);
  } catch (error) {
    post({ type: "error", message: error.message || String(error) });
  }
};
