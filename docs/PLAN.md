# iDraw H SE plotter app: plan (draft for discussion)

Status: **built as a browser-only app** (decision: no Tauri, no Rust). The sections below
are the original proposal. Where the browser-only build differs, the "Decision" notes say how.

> **Decision (browser-only):** The app is a static site on GitHub Pages. It talks to the
> plotter with Web Serial (Chrome, Edge, Arc, Brave). The core is TypeScript instead of Rust:
> SVG import, layout, ordering, motion planning and EBB generation are in `src/core`, the
> device layer is in `src/device`, and the UI is Svelte in `src/ui`. There is no native
> driver step: the EBB is USB CDC, so macOS has the driver built in.

## 1. What we know about the hardware

| Item | Finding | Confidence |
|---|---|---|
| Controller | DrawCore V1.3 board | Vendor listing (one UUNA TEK page says "DrawCore V3.0") |
| Firmware / protocol | **EBB** (EiBotBoard), the AxiDraw command set, over USB serial | Vendor + one user report of the stock AxiDraw CLI working |
| Kinematics | CoreXY | Vendor |
| Resolution | 0.0125 mm, so 80 steps/mm at 16× microstepping (same as AxiDraw) | Vendor |
| Max speed | 12,000 mm/min (200 mm/s) | Vendor |
| Work area | A3 base plate, A5 to A3 positions (an A2 variant exists) | Vendor |
| USB chip | Unknown: native USB CDC (no driver needed) or a CH340/CP210x bridge | **Must check on the real unit** |
| Limit switches / homing | Unknown | **Must check** |

The older iDraw 2.0 and iDraw H (non-SE) are GRBL machines. The H SE is the
EBB one. We design the protocol as a swappable layer, so GRBL support can be
added later if needed.

## 2. Architecture

```
            ┌───────────────────────── UI (TypeScript + Svelte, Vite) ─────────────────────────┐
            │  drop SVG → preview → layout (page, scale, margins, layers) → timeline/scrub → plot │
            └───────────────┬──────────────────────────────────────────────┬────────────────────┘
                            │ same UI bundle                                │
               ┌────────────▼────────────┐                    ┌─────────────▼─────────────┐
               │  Browser (Chrome/Edge)  │                    │  Tauri desktop app (Mac)  │
               │  idraw-core → WASM      │                    │  idraw-core (native Rust) │
               │  transport: Web Serial  │                    │  transport: serialport-rs │
               └─────────────────────────┘                    └───────────────────────────┘
                                          idraw-cli (same Rust core, terminal)
```

**Recommendation: write the core in Rust, once.**
- `usvg` handles real-world SVG: transforms, units, CSS, `<use>`, and text converted to paths. Writing our own SVG parser is where plotter tools usually break.
- The same crate compiles to native code (Tauri and the CLI) and to WASM (browser).
- Pure functions, unit-testable on Linux CI without a plotter.

Repo layout:

```
crates/
  idraw-core/     SVG → polylines → optimized plan → motion profile → EBB commands; simulator
  idraw-serial/   native port discovery (VID/PID match) + EBB transport
  idraw-cli/      `idraw plot|preview|resume|pen|jog|doctor|ports`
  idraw-wasm/     wasm-bindgen wrapper for the browser
app/              Svelte UI (shared)
app/src-tauri/    Tauri shell, commands, event streaming
docs/
```

### Browser vs Tauri: is USB in the browser possible?

Yes, in **Chrome, Edge, Arc or Brave**, through the Web Serial API. The page
must be served over HTTPS; GitHub Pages works. Safari and Firefox don't support
Web Serial. On macOS, Tauri uses WKWebView (Safari's engine), so inside Tauri
the serial port is driven from Rust instead. The UI talks to a `Transport`
interface and doesn't need to know which one it is using.

## 3. Pipeline (idraw-core)

1. **Import:** `usvg` parses the SVG and flattens curves to polylines (tolerance ~0.01 mm). Inkscape layers (`<g inkscape:groupmode="layer">`) are kept, so each layer can be plotted with a different pen, with a pause to swap pens.
2. **Layout:** page size, A3/A4/A5 presets matching the base-plate positions, margins, fit/scale/center, rotate 90°. Out-of-bounds geometry is clipped and flagged.
3. **Optimize:** merge touching segments, greedy nearest-neighbour ordering with path reversal, optional 2-opt. Report pen-up travel saved.
4. **Motion plan:** trapezoidal acceleration with junction-speed limits (corner deviation), split into small time-sliced moves. Pen-up and pen-down speeds are set separately.
5. **Emit:** EBB commands. CoreXY mapping: motor1 = x + y, motor2 = x − y, with per-machine sign and swap flags set by a 10-second calibration wizard. Commands used: `XM`/`SM` for moves, `LM` if the firmware supports it, `SP`/`SC` for the pen servo, `EM` for microstepping, `QB` to poll the hardware button, `ES` for a precise stop, `QS` to read the step position.
6. **Simulate:** a virtual EBB that executes the same command stream. Uses: tests, "dry run" in the UI, accurate time estimates, and the scrub timeline.

The output is a **Job**: an ordered list of moves, each with a timestamp, a
cumulative distance, its source path id and the pen state. Preview, the
timeline, progress and resume all use this one structure.

## 4. Pause, resume and scrub

- **Pause** (UI button, the plotter's physical button via `QB`, or a USB unplug): send `ES` (emergency stop). It returns the steps that were not executed, so we know the exact stop point and not just the last whole command. Then pen up and save a checkpoint `{job hash, move index, residual steps, x/y}` to disk (Tauri) or IndexedDB (browser).
- **Resume:** pen up, travel to the checkpoint, pen down, continue. This works after closing the app, as long as the carriage hasn't been moved by hand. If it has, use "re-home, then resume".
- **Scrub:** a timeline slider below the preview. Strokes before the playhead are drawn solid; strokes after it are faint. Pen-up travel is shown as hairlines. Readouts show the elapsed and remaining time. Two actions at the playhead:
  - **Start from here:** plot only the rest of the job, e.g. to redo a smudged section on a new sheet.
  - **Move pen here (pen up):** park the real pen at that point to check registration.
- Strip under the timeline: a thin sparkline of pen-down/pen-up density over time, so the long travel stretches are visible without extra chrome (Tufte-style: data, no decoration).

## 5. "Plug in and go" on the Mac

1. On launch, the app looks for serial devices matching known VID/PIDs: EBB is `04D8:FD92`; CH340 is `1A86:7523`/`55D4`; CP210x is `10C4:EA60`. It connects to the one it finds and sends `V` to read the firmware version. A one-line status shows "iDraw H SE · EBB 2.x · connected".
2. **Drivers, being straight about it:**
   - If the board is native USB CDC (the AxiDraw style), **macOS needs no driver**. It appears as `/dev/cu.usbmodem*`.
   - If it is a CH340 bridge, macOS 11+ ships a built-in driver; very old setups need the WCH DriverKit installer. macOS requires the user to approve system extensions in System Settings, so **no app can make this truly one-click**. The best we can do is a "Fix connection" button that diagnoses the problem, opens the signed vendor installer and deep-links to the right Settings pane.
   - **Optional one-click helper:** install the AxiDraw/iDraw Inkscape extension into `~/Library/Application Support/org.inkscape.Inkscape/config/inkscape/extensions/` for anyone who still wants to work from Inkscape.
3. `idraw doctor` (CLI) and a Setup panel (app) list the ports, firmware version, servo test, motor test and the CoreXY direction check.

Packaging: the GitHub Actions macOS runner builds a universal (Apple Silicon +
Intel) `.dmg`, published as a release asset. The browser build is published to
GitHub Pages. Without an Apple Developer ID the app is ad-hoc signed, and the
first launch needs right-click → Open.

## 6. UI sketch (Tufte principles)

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ iDraw H SE · connected · EBB 2.8.1                      [Setup]  [Pen ↑/↓]  │
├──────────────────────────────────────────────┬───────────────────────────────┤
│                                              │ Page   A3  297×420  portrait  │
│     (paper, true scale, thin margin rule)    │ Fit    ○ none ● fit ○ scale   │
│     strokes: black solid before playhead     │ Margin 15 mm                  │
│              light grey after                │ Layers ☑ 1 black  ☑ 2 red    │
│     travel:  0.25px hairlines                │ Speed  pen-down 40 · up 120   │
│                                              │                               │
│                                              │ 12.4 m drawn · 3.1 m travel   │
│                                              │ est. 18 min                   │
├──────────────────────────────────────────────┴───────────────────────────────┤
│ ▁▂▇▇▇▅▁▁▇▇▇▇▇▂▁▇▇▆▃  (pen-down density sparkline)                            │
│ ─────────────●──────────────────────────────────  06:12 / 18:03             │
│ [▶ Plot]  [⏸ Pause]  [Start from here]  [Move pen here]  [Resume saved job]│
└──────────────────────────────────────────────────────────────────────────────┘
```

No gradients, shadows or boxed panels. Thin rules, labels set directly on
the data, and one accent colour for the playhead.

## 7. Phases

| # | Deliverable | Can test without plotter? |
|---|---|---|
| 0 | `idraw doctor` probe: you run it on your Mac and paste the output (VID/PID, firmware, servo + 10 mm move test) | needs plotter |
| 1 | `idraw-core` (import, layout, optimize, motion, EBB emit, simulator) + unit tests + CI | yes |
| 2 | `idraw-cli`: plot, preview to SVG/PNG, pen, jog, resume | partly |
| 3 | Svelte UI in the browser with Web Serial, preview + scrub driven by the simulator | yes |
| 4 | Tauri wrapper, native serial, macOS universal `.dmg` in CI | build yes, run on Mac |
| 5 | Pause/resume checkpoints, hardware button, start-from-here, move-pen-here | sim yes |
| 6 | Polish: multi-pen layers, Setup wizard, driver helper, Inkscape extension installer | — |

## 8. Open questions

See the discussion in chat.
