// "Barn" icon design: a big letter on barn red, over a rolling pasture with a two-rail fence. Made for the Palmer site
// (npm run icons -- --env palmer --design barn --letter P). Every shape is a vector path in 0..1 icon coordinates; no
// font is needed when building or serving: the letter is the glyph's outline, copied from the Ultra font
// (Astigmatic, Apache License 2.0; see README.md, "Licence").
//
// At 512/192/180 everything that matters stays inside the maskable safe circle (radius 0.4 around the centre); the
// background and pasture run edge to edge. 32 px: a larger letter, a flat pasture strip and one rail on three posts.
// 16 px: the letter over a pasture strip, no fence.

export const COLORS = { bg: "#8E2F25", pasture: "#5E7A3A", fence: "#B9B2A6", letter: "#B4C4BD" };

// Ultra-Regular outlines in font units (2048/em, y up), from fontTools' SVG pen. Add a letter here to offer it.
export const GLYPHS = {
  P: {
    bounds: [41, 0, 1640, 1473],
    d: "M795 543V483Q795 430 821.5 400.5Q848 371 918 371H1020V0H41V371Q129 371 167.0 394.5Q205 418 205 483V989Q205 1055 167.0 1078.5Q129 1102 41 1102V1473H1120Q1268 1473 1368.0 1438.0Q1468 1403 1528.5 1340.5Q1589 1278 1614.5 1189.0Q1640 1100 1640 993Q1640 885 1614.5 802.0Q1589 719 1528.5 660.5Q1468 602 1368.0 572.5Q1268 543 1120 543ZM795 780H903Q987 780 1019.0 824.0Q1051 868 1051 940Q1051 1008 1019.0 1055.0Q987 1102 903 1102H795Z",
  },
};

/** SVG path data (M L H V Q Z, absolute) as closed polygons, quadratic curves flattened. */
export function parsePath(d, steps = 12) {
  const toks = d.match(/[MLHVQZ]|-?[\d.]+/g), polys = [];
  let poly = null, x = 0, y = 0, cmd = "", i = 0;
  const num = () => Number(toks[i++]);
  while (i < toks.length) {
    if (/[A-Z]/.test(toks[i])) cmd = toks[i++];
    if (cmd === "M") { poly = [[x = num(), y = num()]]; polys.push(poly); cmd = "L"; }
    else if (cmd === "L") poly.push([x = num(), y = num()]);
    else if (cmd === "H") poly.push([x = num(), y]);
    else if (cmd === "V") poly.push([x, y = num()]);
    else if (cmd === "Q") {
      const cx = num(), cy = num(), ex = num(), ey = num();
      for (let s = 1; s <= steps; s++) { const t = s / steps, u = 1 - t; poly.push([u * u * x + 2 * u * t * cx + t * t * ex, u * u * y + 2 * u * t * cy + t * t * ey]); }
      x = ex; y = ey;
    } else if (cmd === "Z") cmd = "";
    else throw new Error(`Unsupported path command ${cmd}`);
  }
  return polys;
}

/** The letter as polygons, its height h, centred at cx with its baseline at `bottom` (icon coordinates, y down). */
function letter(ch, cx, bottom, h) {
  const g = GLYPHS[ch];
  if (!g) throw new Error(`No outline for "${ch}" in the barn design (have: ${Object.keys(GLYPHS).join(", ")}).`);
  const [x0, y0, x1, y1] = g.bounds, k = h / (y1 - y0), left = cx - ((x1 - x0) * k) / 2;
  return parsePath(g.d).map((p) => p.map(([x, y]) => [left + (x - x0) * k, bottom - (y - y0) * k]));
}

const rect = (x0, y0, x1, y1) => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]];
/** A rectangle with round corners of radius r. */
function rounded(x0, y0, x1, y1, r) {
  r = Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2);
  const p = [], arc = (cx, cy, a0) => { for (let s = 0; s <= 8; s++) { const a = a0 + (s / 8) * (Math.PI / 2); p.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } };
  arc(x1 - r, y0 + r, -Math.PI / 2); arc(x1 - r, y1 - r, 0); arc(x0 + r, y1 - r, Math.PI / 2); arc(x0 + r, y0 + r, Math.PI);
  return [p];
}
/** The pasture: everything below a gently rolling line around y = top. */
function rolling(top, amp) {
  const p = [];
  for (let s = 0; s <= 64; s++) { const x = s / 64; p.push([x, top + amp * Math.sin(x * Math.PI * 2.2 + 0.6) + amp * 0.5 * Math.sin(x * Math.PI * 5.1)]); }
  p.push([1, 1], [0, 1]);
  return [p];
}

/** The shapes for one size, back to front: [{ color, polys }]. */
export function shapes(size, { letter: ch = "P", colors = {} } = {}) {
  const c = { ...COLORS, ...colors }, out = [{ color: c.bg, polys: rect(0, 0, 1, 1) }];
  if (size <= 16) {
    out.push({ color: c.pasture, polys: rect(0, 0.8, 1, 1) });
    out.push({ color: c.letter, polys: letter(ch, 0.5, 0.75, 0.66) });
  } else if (size <= 32) {
    out.push({ color: c.pasture, polys: rect(0, 0.78, 1, 1) });
    out.push({ color: c.letter, polys: letter(ch, 0.5, 0.68, 0.60) });
    for (const x of [0.2, 0.5, 0.8]) out.push({ color: c.fence, polys: rect(x - 0.035, 0.72, x + 0.035, 0.94) });
    out.push({ color: c.fence, polys: rect(0.08, 0.77, 0.92, 0.84) });
  } else {
    out.push({ color: c.pasture, polys: rolling(0.71, 0.018) });
    out.push({ color: c.letter, polys: letter(ch, 0.5, 0.59, 0.40) });
    for (const x of [0.31, 0.437, 0.563, 0.69]) out.push({ color: c.fence, polys: rounded(x - 0.017, 0.615, x + 0.017, 0.80, 0.01) });
    for (const y of [0.655, 0.73]) out.push({ color: c.fence, polys: rounded(0.265, y, 0.735, y + 0.034, 0.017) });
  }
  return out;
}
