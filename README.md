# FM-1 Room

A 3D room full of virtual **M-VAVE FM-1** pocket synths. Pick a firmware for each one, keep
them on one clock, mix them, and play them together in a browser on a computer, tablet,
phone or VR headset.

**Open the room: <https://mtyas.github.io/fm1-room/>**

![Four virtual FM-1s on a desk with a mixer](docs/room.jpg)

The firmware runs unchanged inside Joakim Eriksson's
[fm1-emu](https://github.com/joakimeriksson/fm1-emu), one copy per FM-1, each on its own
processor core.

## What it does

- **4 FM-1s, up to 16**, each loading any firmware from the
  [FM-1 Firmware Hub](https://thefirmwarehub.com/) and fm1-emu's tested list, a `.fwsc`
  file of yours, or your own builds found by the local server.
- **Mixer**: a strip per FM-1 (trim, three-band EQ with a sweepable mid, pan, fader, mute,
  solo), a reverb and a tempo delay on aux sends, master with limiter. As a 3D desk or a
  flat mixer.
- **Clock**: a box on the desk (tempo knob, ÷2, ×2, tap, play) driving a virtual MIDI clock
  from 1 to 999 BPM with launch on the bar, beat
  or at once, takeover by an external MIDI clock, and clock out to hardware.
- **Main keyboard** playable from chosen hardware inputs (**⇤ MIDI in** on its panel) and
  sending MIDI to any set of FM-1s and hardware outputs, with sustain, latch, octave,
  velocity, bend, mod and panic.
- **Hardware MIDI**: route each input port to FM-1s, the keyboard or the mixer, set
  channels, and map mixer controls, play and tap with MIDI learn.
- **Sessions**: save the whole room to a file or in the browser, including what each
  firmware has saved. Share a setup as a link or a file.
- **3D sound**: hear each FM-1 from where it sits in the room (best on headphones).
- **Unplug**: pull the cables out and listen to each FM-1's own very small speaker.
- **Jam together**: give someone a code and play the same room from anywhere. Each player's
  own device makes their sound.
- **VR** (WebXR): controllers or tracked hands.
- **Phones**: compact menus, and the keyboard zooms to the FM-1 you are playing.

## Running it

### In a browser

Use <https://mtyas.github.io/fm1-room/>. Nothing to install.

### On your own computer

With [Node.js](https://nodejs.org/) 18 or later:

```sh
node server.mjs
```

Then open <http://localhost:8431>. Put your own builds in a `firmware/` folder here, or point
the server at the folder you build in:

```sh
node server.mjs --firmware ../my-firmware
```

They appear under **Mine** in the firmware list. After rebuilding, press **Reboot / reload
build** in that FM-1's settings.

### iPad and iPhone

Open the published room in Safari. **Share → Add to Home Screen** removes the browser's bars.
Hardware MIDI is not available there (Safari has no Web MIDI).

To use your own computer's copy from another device, it has to be served over https, because
browsers only start the audio engine on secure pages:

```sh
node server.mjs --lan --cert cert.pem --key key.pem
```

A certificate the device trusts can be made with
[mkcert](https://github.com/FiloSottile/mkcert). `--lan` makes the room, and the `.fwsc`
files it lists, visible to everyone on your network.

### VR

- **Headset on its own** (Meta Quest, Pico and others with WebXR): open the published room in
  the headset's browser and press **Enter VR**.
- **PC headset** (SteamVR, Meta Link and others through OpenXR): open the room in Chrome or
  Edge on the PC and press **Enter VR**.

Point and pull the trigger on keys, knobs, faders and the floating panel. Turn knobs by
raising your hand or twisting your wrist. Tap keys with the controller tips or, with hand
tracking, your fingertips. Grip drags the room, the right stick turns and moves, the left
stick changes your height, **A / X** plays and **B / Y** hides the panel.

## Jamming together

Press **Jam → Start a jam** and give the code (or link) to the other player, who enters it on
the start screen. You are asked before anyone gets in. Up to sixteen can play, for instance one
for each of sixteen FM-1s.

- Every player runs their own copy of the FM-1s, so your own playing is instant however far
  apart you are. Only touches, mixer settings, firmware and the clock travel between you.
- The others' touches arrive after the network delay. Or set **Play the others' touches** to
  **one bar later**, so that what they play lands in time.
- The host keeps the tempo; anyone can press play, stop or change it.
- A knob, fader or the tempo belongs to whoever touched it first, until **3 seconds** after
  they let go. A ring in their colour shows who has it.
- A newcomer gets the host's firmware and saved data, then replays the knob turns and button
  presses made since. The copies can still drift apart (unsaved sequences, random generators):
  a guest can **Match the host again**.
- Master level, 3D sound, Unplug, latency, MIDI set-up and powering an FM-1 off are each
  player's own, so a smaller device can run only some of them. A guest's own room is left as it
  was.

The browsers find each other through the free [PeerJS](https://peerjs.com/) service and then
talk directly (or through its relay).

## Keeping time

Each FM-1 follows the room in one of three ways, chosen in its ⚙ settings:

| Mode | What the room does | For |
| --- | --- | --- |
| MIDI clock (default) | Sends clock, Start and Stop to its TRS MIDI IN | Every FM-1 unless you change it |
| PLAY button | Presses PLAY on the bar line; you set its tempo to match | Firmware that ignores external clock |
| Free | Nothing | Playing live |

The emulator exposes only the TRS jack, so a firmware whose clock source is set to USB cannot receive the room's clock; choose TRS in its menu.

Felucca is switched to external (TRS) clock for you, and X0X and AMB-1 follow by themselves.
Other firmwares may have a clock-source setting in a menu: choose TRS, then pick MIDI clock.
Many start with empty patterns, so program or load something before expecting sound from
Play.

Teaching the room another firmware is a few lines in [`js/recipes.js`](js/recipes.js): which
mode suits it, which MIDI channel it listens on, and the panel presses that set its clock
source. Pull requests welcome.

## How many FM-1s, and dropouts

Each one is a whole processor being emulated, on its own core, and it works much harder while
it is being played than while it idles: from about a fifth of a fast core at rest to most of
one for the heaviest firmware playing big chords.

The room protects the sound by rendering ahead. An FM-1 nobody is touching runs about 0.2
seconds ahead, where a stall cannot be heard; the ones you are playing run close to the
present, and any that runs short is given more room automatically. Screens are redrawn less
often for a while after a gap.

Measured in a Chromium browser on an Intel i5-14600KF, with every FM-1 hit by ten-note chords
four times a second:

| FM-1s | Result |
| --- | --- |
| 4 | A few very short gaps in the first five seconds, then none for the rest of a minute |
| 8 | No gaps for 40 seconds, then the two heaviest firmwares fell behind |

Ordinary playing asks much less than that. Tablets, phones and standalone headsets manage
fewer FM-1s; they have not been measured. If the sound breaks up:

- power down or remove an FM-1 you are not using (it matters most);
- choose **Latency: safe** under **⋯**;
- close other busy tabs and programs, and keep the room in a visible window;
- press a card's red **⚠** if it shows one. A firmware short of its own (emulated) processor
  is offered a higher clock; a device that cannot keep up is offered a lower one. The change
  restarts that FM-1 with what it has saved. Tick **Change clocks for me** to have it done
  while an FM-1 is stopped and untouched (an FM-1 not yet touched is changed anyway).

## Saved data

What a firmware saves to its flash (settings, patterns, presets) is kept in your browser for
each FM-1 and firmware, and goes into session files. Edits you have not saved on the FM-1 are
lost on a reboot, as on the real thing. A link cannot carry firmware, so send a session file
when you use your own builds.

## Privacy

The page has no server of its own and no tracking. It loads three.js from jsDelivr, the
firmware lists from fm1-emu's site and the Firmware Hub, and each firmware package from the
address in those lists. Sessions and saved data stay on your device unless you share them.
A shared link keeps its setup after the `#`, which browsers do not send to a server.

Jamming is the exception, and only when you start or join one: PeerJS (loaded from jsDelivr)
introduces the browsers and so sees their network addresses, and the other players receive the
room's firmware packages (including your own builds), saved data and everything you play.
Only give a code to people you want in your room.

## Development

No build step and no dependencies to install.

```sh
node --test tests/*.test.mjs
```

Tests that boot real firmware look for packages in `tests/packages/` (or the folder in
`FM1_PACKAGES`) and are skipped without them.

| Path | What |
| --- | --- |
| `js/worker/` | One emulated FM-1 on its own thread |
| `js/worklet/hub-worklet.js` | Where every FM-1 meets the audio clock |
| `js/transport.js`, `js/clock.js` | Tempo, and MIDI clock in and out |
| `js/audio.js` | Mixer, effects, 3D sound and tiny speakers (Web Audio) |
| `js/midi.js` | Main keyboard, routing, MIDI learn |
| `js/session.js` | Session files and shared links |
| `js/jam/` | Playing together: the connection, knob holds, what may travel |
| `js/scene/` | The 3D room, the FM-1 and desk models, VR |

## Credits and licences

- This project: [MIT](LICENSE).
- [fm1-emu](https://github.com/joakimeriksson/fm1-emu) by Joakim Eriksson, MIT. Its compiled
  `fm1_web.wasm` is included, unmodified, in [`vendor/fm1-emu/`](vendor/fm1-emu/LICENSE); the
  front panel layout and a small part of the host code are adapted from it.
- [three.js](https://threejs.org/), MIT, loaded from a CDN.
- The GitHub mark is from [Octicons](https://github.com/primer/octicons), MIT.
- **No firmware is included.** Each belongs to its author, under its own licence, and is
  downloaded when you choose it.

This is an unofficial hobby project, not affiliated with or endorsed by M-VAVE.
