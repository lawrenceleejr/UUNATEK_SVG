/** A built-in A4 drawing for trying the app without a file: harmonograph, rosettes and a frame. */
export function sampleSvg(): string {
  const W = 210;
  const H = 297;
  const parts: string[] = [];
  // Harmonograph (damped Lissajous), one continuous stroke.
  const pts: string[] = [];
  const cx = W / 2;
  const cy = 120;
  for (let i = 0; i <= 6000; i++) {
    const t = i * 0.02;
    const d = Math.exp(-0.004 * t);
    const x = cx + 70 * d * (Math.sin(2.01 * t) + 0.35 * Math.sin(3 * t + 1)) / 1.35;
    const y = cy + 70 * d * (Math.sin(3 * t + 0.5) + 0.35 * Math.sin(2 * t)) / 1.35;
    pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  parts.push(`<polyline fill="none" stroke="#000" points="${pts.join(" ")}"/>`);
  // Three rosettes of circles in red.
  for (let k = 0; k < 3; k++) {
    const rx = 50 + k * 55;
    const ry = 245;
    for (let j = 0; j < 12; j++) {
      const a = (j / 12) * Math.PI * 2;
      parts.push(`<circle cx="${(rx + 9 * Math.cos(a)).toFixed(2)}" cy="${(ry + 9 * Math.sin(a)).toFixed(2)}" r="9" fill="none" stroke="#c00"/>`);
    }
  }
  // Frame
  parts.push(`<rect x="15" y="15" width="${W - 30}" height="${H - 30}" fill="none" stroke="#000"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">${parts.join("")}</svg>`;
}
