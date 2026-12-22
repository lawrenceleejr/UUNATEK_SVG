# iDraw Studio

**Open the app: <https://lawrenceleejr.github.io/UUNATEK_SVG/>**

Plot SVG files on a **UUNA TEK iDraw H SE** pen plotter straight from your browser.
There's nothing to install and no drivers: plug the plotter in over USB, drop in an SVG,
preview it, and press Plot.

- **Preview at true scale** on the paper, with pen-up travel shown as hairlines. Scroll or
  pinch to zoom, drag to pan, double-click to fit.
- **Drawing order made for filming:** left to right (or any direction, turning with the
  design's rotation), centre outward, or *reading order*, which finds the lines of text
  (in a certificate, say) and writes them line by line, the way a hand would.
- **Scrub the timeline** to see the drawing at any moment. Then *Plot from here* to redo
  part of a drawing, or *Move pen here* to check alignment on the paper.
- **Pause and resume.** Press Space, the Pause button or the plotter's own button. Progress
  is saved continuously, so you can resume after a USB unplug or a browser reload. If you
  open something else in the meantime, *Go back to it* restores the drawing and its settings.
- **Finish time** while plotting, corrected by the plotter's real pace, and progress in the
  browser tab's title.
- **Pen & speed:** drawing and travel speed, pen pressure, lift height, ink-settle pause,
  multiple passes, and presets (fine liner, gel, marker, brush pen, fast draft).
- **Multiple pens, each with its own settings:** strokes are grouped by Inkscape layer or
  stroke colour. Each group can have its own speed, pressure, ink settle, passes and preset
  (for example a slow, heavy brush layer and a fast fine-liner layer). The plot pauses for
  a pen change between groups.
- **Clean-up (optional):** *Remove overlapping lines* draws retraced lines only once, so
  ink doesn't pool (off by default: lines are drawn as designed). *Hide lines under filled shapes* cuts away lines covered by filled shapes higher
  in the SVG, as the drawing looks on screen.
- **Editions:** plot the same drawing on N sheets, numbered “3/25” in a margin corner.
- **Tiles:** split a large drawing over several sheets, with overlap, alignment marks and
  sheet numbers. A tile map lets you preview or re-plot any sheet.
- **Text:** SVG text plots in single-line fonts (18 bundled: EMS and Hershey fonts). The
  font is matched to the SVG's font family, or you can pick one.
- **Realistic ink preview:** lines drawn at the true nib width (set per pen), on a paper colour
  you choose (white, cream, kraft, grey, black or a custom colour).
- **Walk away from long plots:** the screen is kept awake while plotting, and a desktop
  notification tells you when a pen change or fresh sheet is needed, or the plot is done.
- **Setup wizard:** a guided first run covering pen height, home position, motor directions
  (you say where the pen moved and the app works out the settings) and scale, from a
  measured test square.
- **Install as an app:** in Chrome, *Install app* (top right) puts iDraw Studio in your Dock.
  It works offline and can open SVG files.
- **Firmware acceleration** (experimental, EBB firmware 2.7+): the plotter ramps each move's
  speed itself, for smoother curves.
- **Simulator:** try everything without a plotter.

## Quick start (Mac)

1. Open the app in **Chrome, Edge, Arc or Brave**. Safari and Firefox don't support
   [Web Serial](https://developer.mozilla.org/docs/Web/API/Web_Serial_API), the browser API
   used to talk to USB devices. The preview and simulator still work there.
2. Turn the plotter on and connect it to the Mac with USB. The H SE's EBB controller is a
   standard USB serial device, so macOS needs no driver.
3. Click **Connect USB** and choose the plotter. Next time it reconnects automatically
   when plugged in.
4. Under **Plotter → Move the pen & set home**, press *Release motors*, slide the carriage to
   the top-left corner, then press *Set home here*.
5. Drop an SVG on the page, adjust **Paper** and **Pen**, and press **Plot**.

### First-time checks

- **Direction:** under *Plotter → Machine & directions*, jog → 10 mm. The pen should move
  right, and ↓ should move it toward you. If not, toggle *Invert X/Y* or *Swap motors*.
- **Pen pressure:** use *Test pen down / up* while adjusting *Pressure* and
  *Lift height*.
- **Plotter not in the port list:** close the list and click *show every USB port*. If it still
  doesn't appear, check System Information → USB. A CH340-based board would need the
  [WCH driver](https://www.wch-ic.com/downloads/CH34XSER_MAC_ZIP.html). macOS asks you to
  approve it in System Settings → Privacy & Security.

## How it works

Everything runs in the page, written in TypeScript:

| Module | Role |
|---|---|
| `src/core/svg/` | SVG import: transforms, units, `viewBox`, `<use>`, CSS classes, Inkscape layers. Curves are flattened to 0.02 mm. |
| `src/core/layout.ts` | Paper size, placement, scale, rotation and clipping. |
| `src/core/optimize.ts` | Stroke ordering: nearest neighbour with reversal, sweeps, reading order, passes. |
| `src/core/eta.ts` | Finish time from the plan and the measured pace. |
| `src/core/reading.ts` | Finds glyphs, lines of text and rows, for reading-order plotting. |
| `src/core/cleanup.ts` | Removal of overlapping lines, and of lines hidden under filled shapes. |
| `src/core/sheets.ts` | Editions, tiling, alignment marks and a small single-stroke numbering font. |
| `src/core/fonts/` | Single-line fonts (JSON, generated by `scripts/build-fonts.mjs`); licences in `LICENSE-fonts.md`. |
| `src/core/job.ts` | Trapezoidal motion planning with cornering, then EBB `SM` / `SP` commands. Each command is tagged with its time and drawing progress; preview, scrubbing and resume are all built from this. |
| `src/core/machine.ts` | iDraw H SE config: CoreXY, 80 steps/mm, servo range. |
| `src/device/` | Web Serial transport, EBB protocol client, plot runner (pause/resume, pen changes, hardware button), and a virtual EBB used by the tests and the Simulate button. |
| `src/ui/` | Svelte interface. |

## Development

```sh
npm install
npm run dev     # http://localhost:5173
npm test        # unit + simulated-plotter tests
npm run check   # type check
npm run build   # static site in dist/
```

Every push runs CI. Pushes to `main` deploy to GitHub Pages.

See [`docs/PLAN.md`](docs/PLAN.md) for the design notes.
