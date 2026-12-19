// Render the app icons (PNG) from an SVG with the preinstalled Chromium.
// Run: node scripts/make-icons.cjs
const { chromium } = require("playwright");
const { writeFileSync } = require("fs");

function iconSvg(maskable) {
  // A damped harmonograph trace, like a plotter drawing, ending at the pen.
  const pad = maskable ? 0.2 : 0.12;
  const S = 512;
  const c = S / 2;
  const R = (S / 2) * (1 - 2 * pad);
  const pts = [];
  for (let i = 0; i <= 1400; i++) {
    const t = i * 0.02;
    const d = Math.exp(-0.035 * t);
    pts.push([c + R * d * Math.sin(2.01 * t + 0.6), c + R * d * Math.sin(3 * t)]);
  }
  const path = "M" + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L");
  const [ex, ey] = pts[pts.length - 1];
  const bg = maskable
    ? `<rect width="${S}" height="${S}" fill="#141311"/>`
    : `<rect width="${S}" height="${S}" rx="${S * 0.22}" fill="#141311"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">${bg}
    <path d="${path}" fill="none" stroke="#e9e5db" stroke-width="${S * 0.012}" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/>
    <circle cx="${ex}" cy="${ey}" r="${S * 0.035}" fill="#ec6b3f"/></svg>`;
}

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ deviceScaleFactor: 1 });
  writeFileSync("public/icon.svg", iconSvg(false));
  for (const [name, size, maskable] of [
    ["icon-192.png", 192, false],
    ["icon-512.png", 512, false],
    ["icon-maskable-512.png", 512, true],
    ["apple-touch-icon.png", 180, true],
  ]) {
    await p.setViewportSize({ width: size, height: size });
    await p.setContent(`<html><body style="margin:0;background:transparent">${iconSvg(maskable).replace('width="512" height="512"', `width="${size}" height="${size}"`)}</body></html>`);
    await p.screenshot({ path: `public/${name}`, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  }
  await b.close();
  console.log("icons written");
})();
