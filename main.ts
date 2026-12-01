import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

// Tiny Robot Coffee Buddy — cozy indie game icon
// Self-written rasterizer + PNG encoder (node zlib only, no external libs)

const W = 800;
const H = 800;
const SS = 2; // supersample factor for clean edges
const RW = W * SS;
const RH = H * SS;

type RGBA = [number, number, number, number];

const buf = new Float32Array(RW * RH * 4);

// ---------- helpers ----------
function clamp(v: number, a: number, b: number) { return Math.max(a, Math.min(b, v)); }
function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }
function mixc(c1: RGBA, c2: RGBA, t: number): RGBA {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t), lerp(c1[3], c2[3], t)];
}

// palette — warm pastel cozy
const INK: RGBA = [92, 64, 51, 255];        // warm dark brown outline
const INK2: RGBA = [61, 44, 46, 255];       // face panel
const CREAM: RGBA = [255, 246, 232, 255];   // robot head
const CREAM2: RGBA = [255, 233, 209, 255];
const PEACH: RGBA = [255, 183, 140, 255];   // sweater
const PEACH_D: RGBA = [240, 150, 110, 255];
const TERRA: RGBA = [214, 110, 80, 255];    // mug
const TERRA_D: RGBA = [184, 84, 62, 255];
const COFFEE: RGBA = [110, 66, 42, 255];
const COFFEE_L: RGBA = [146, 94, 58, 255];
const ROSE: RGBA = [255, 158, 158, 255];    // cheeks
const AMBER: RGBA = [255, 193, 84, 255];    // eyes iris / antenna heart
const PINK: RGBA = [255, 121, 140, 255];    // heart accents
const MINT: RGBA = [168, 220, 196, 255];
const WHITE: RGBA = [255, 255, 255, 255];

// SDFs (coordinates in render pixels)
function sdRoundRect(px: number, py: number, cx: number, cy: number, hw: number, hh: number, r: number): number {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ax = Math.max(qx, 0), ay = Math.max(qy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - r;
}
function sdCircle(px: number, py: number, cx: number, cy: number, r: number): number {
  return Math.hypot(px - cx, py - cy) - r;
}
function sdEllipse(px: number, py: number, cx: number, cy: number, rx: number, ry: number): number {
  const x = (px - cx) / rx, y = (py - cy) / ry;
  const d = Math.hypot(x, y);
  // approximate distance
  return (d - 1) * Math.min(rx, ry);
}
function sdSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const pax = px - ax, pay = py - ay, bax = bx - ax, bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h);
}
function sdHeart(px: number, py: number, cx: number, cy: number, s: number): number {
  // classic heart SDF approx via implicit curve distance estimate
  const x = (px - cx) / s;
  const y = -(py - cy) / s + 0.15;
  const a = x * x + y * y - 1;
  const v = a * a * a - x * x * y * y * y;
  // scale to pixel-ish distance
  return v * s * 0.6;
}

// paint: fill SDF with color, AA edge ~1.5 render px; optional stroke (outline ring)
function paint(sd: (x: number, y: number) => number, color: RGBA, bbox: [number, number, number, number], strokeW = 0, strokeColor: RGBA = INK) {
  const x0 = Math.max(0, Math.floor(bbox[0])), y0 = Math.max(0, Math.floor(bbox[1]));
  const x1 = Math.min(RW - 1, Math.ceil(bbox[2])), y1 = Math.min(RH - 1, Math.ceil(bbox[3]));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = sd(x + 0.5, y + 0.5);
      // fill coverage
      let cov = clamp(0.5 - d / 2, 0, 1);
      let c = color;
      if (strokeW > 0) {
        // ring outside fill: -strokeW..0 is stroke zone blended
        if (d > -strokeW && d <= 1) {
          const sc = clamp(0.5 - (d + strokeW) / 2, 0, 1) * clamp(0.5 + d / 2 + 0.5, 0, 1);
          // simpler: stroke where d in [-strokeW, 0]
          if (d >= -strokeW) {
            const t = clamp((d + strokeW) / strokeW, 0, 1);
            // inner part fill, outer stroke — blend near boundary handled by cov
            c = d < -strokeW * 0.0 ? color : strokeColor;
            cov = Math.max(cov, clamp(0.5 - (d + strokeW) / 2, 0, 1) * (d < 0 ? 1 : 0));
            if (d >= -strokeW && d < 0) { c = strokeColor; cov = 1; }
          }
        }
      }
      if (cov <= 0) continue;
      const i = (y * RW + x) * 4;
      const sa = (c[3] / 255) * cov;
      const da = buf[i + 3] / 255;
      const oa = sa + da * (1 - sa);
      if (oa <= 0) continue;
      buf[i] = (c[0] * sa + buf[i] * da * (1 - sa)) / oa;
      buf[i + 1] = (c[1] * sa + buf[i + 1] * da * (1 - sa)) / oa;
      buf[i + 2] = (c[2] * sa + buf[i + 2] * da * (1 - sa)) / oa;
      buf[i + 3] = oa * 255;
    }
  }
}

function fillAll(sd: (x: number, y: number) => number, color: RGBA, bbox: [number, number, number, number]) {
  paint(sd, color, bbox, 0);
}
// outlined shape: draw stroke shape first (expanded), then fill
function outlined(sd: (x: number, y: number) => number, color: RGBA, bbox: [number, number, number, number], sw: number, strokeColor: RGBA = INK) {
  paint((x, y) => sd(x, y) - sw, strokeColor, [bbox[0] - sw - 2, bbox[1] - sw - 2, bbox[2] + sw + 2, bbox[3] + sw + 2], 0);
  paint(sd, color, bbox, 0);
}

const S = (v: number) => v * SS; // scale design coords (800-space) to render

// ---------- background ----------
for (let y = 0; y < RH; y++) {
  const t = y / RH;
  const top: RGBA = [255, 236, 214, 255];
  const mid: RGBA = [255, 214, 188, 255];
  const bot: RGBA = [252, 192, 168, 255];
  const c = t < 0.5 ? mixc(top, mid, t * 2) : mixc(mid, bot, (t - 0.5) * 2);
  for (let x = 0; x < RW; x++) {
    const i = (y * RW + x) * 4;
    buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2]; buf[i + 3] = 255;
  }
}
// soft radial glow behind robot
{
  const cx = S(400), cy = S(380), r = S(300);
  for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) {
    const d = Math.hypot(x - cx, y - cy) / r;
    if (d < 1) {
      const glow = (1 - d) * (1 - d) * 0.35;
      const i = (y * RW + x) * 4;
      buf[i] = lerp(buf[i], 255, glow);
      buf[i + 1] = lerp(buf[i + 1], 250, glow);
      buf[i + 2] = lerp(buf[i + 2], 238, glow);
    }
  }
}
// ground shadow
fillAll((x, y) => sdEllipse(x, y, S(400), S(712), S(210), S(30)), [214, 140, 110, 90], [S(180), S(675), S(620), S(750)]);
// tiny bg dots / sparkles (deterministic)
const dots: Array<[number, number, number]> = [[120,150,7],[680,130,6],[90,330,5],[710,320,5],[150,560,6],[650,570,6],[240,100,5],[560,95,5],[60,470,4],[740,470,4]];
for (const [dx, dy, dr] of dots) {
  fillAll((x, y) => sdCircle(x, y, S(dx), S(dy), S(dr)), [255, 255, 255, 170], [S(dx - dr - 2), S(dy - dr - 2), S(dx + dr + 2), S(dy + dr + 2)]);
}

// ---------- robot ----------
// feet
outlined((x, y) => sdRoundRect(x, y, S(330), S(690), S(52), S(22), S(20)), TERRA, [S(270), S(660), S(390), S(720)], S(7));
outlined((x, y) => sdRoundRect(x, y, S(470), S(690), S(52), S(22), S(20)), TERRA, [S(410), S(660), S(530), S(720)], S(7));
// legs
outlined((x, y) => sdRoundRect(x, y, S(340), S(655), S(24), S(28), S(12)), CREAM2, [S(310), S(620), S(370), S(690)], S(7));
outlined((x, y) => sdRoundRect(x, y, S(460), S(655), S(24), S(28), S(12)), CREAM2, [S(430), S(620), S(490), S(690)], S(7));
// body (peach sweater)
outlined((x, y) => sdRoundRect(x, y, S(400), S(585), S(118), S(92), S(46)), PEACH, [S(275), S(485), S(525), S(685)], S(8));
// sweater shading bottom
fillAll((x, y) => Math.max(sdRoundRect(x, y, S(400), S(585), S(118), S(92), S(46)), S(640) - y), PEACH_D, [S(275), S(640), S(525), S(685)]);
// neck connector so head and body read as one character
outlined((x, y) => sdRoundRect(x, y, S(400), S(495), S(46), S(26), S(12)), CREAM2, [S(348), S(463), S(452), S(527)], S(7));
// little scarf collar in mint for cozy personality
outlined((x, y) => sdRoundRect(x, y, S(400), S(512), S(84), S(20), S(18)), MINT, [S(310), S(486), S(490), S(538)], S(7));

// arms (behind mug, hands over mug sides later)
outlined((x, y) => sdSegment(x, y, S(295), S(565), S(335), S(605)) - S(24), PEACH, [S(265), S(530), S(365), S(635)], S(7));
outlined((x, y) => sdSegment(x, y, S(505), S(565), S(465), S(605)) - S(24), PEACH, [S(435), S(530), S(535), S(635)], S(7));

// head
outlined((x, y) => sdRoundRect(x, y, S(400), S(330), S(168), S(140), S(58)), CREAM, [S(225), S(183), S(575), S(477)], S(9));
// side ears / bolts
outlined((x, y) => sdRoundRect(x, y, S(228), S(345), S(22), S(34), S(14)), AMBER, [S(200), S(305), S(255), S(390)], S(7));
outlined((x, y) => sdRoundRect(x, y, S(572), S(345), S(22), S(34), S(14)), AMBER, [S(545), S(305), S(600), S(390)], S(7));
// antenna stem + heart tip
outlined((x, y) => sdSegment(x, y, S(400), S(195), S(400), S(140)) - S(9), INK, [S(385), S(130), S(415), S(200)], S(3));
outlined((x, y) => sdHeart(x, y, S(400), S(112), S(36)), PINK, [S(355), S(65), S(445), S(160)], S(7));
// head highlight
fillAll((x, y) => sdEllipse(x, y, S(325), S(245), S(46), S(20)), [255, 255, 255, 120], [S(270), S(218), S(380), S(272)]);

// face panel
outlined((x, y) => sdRoundRect(x, y, S(400), S(345), S(132), S(102), S(44)), INK2, [S(260), S(235), S(540), S(455)], S(6), INK);
// cheeks (inside panel)
fillAll((x, y) => sdEllipse(x, y, S(308), S(388), S(30), S(17)), ROSE, [S(272), S(366), S(344), S(410)]);
fillAll((x, y) => sdEllipse(x, y, S(492), S(388), S(30), S(17)), ROSE, [S(456), S(366), S(528), S(410)]);
// eyes: big amber iris + dark pupil + white sparkles
for (const ex of [348, 452]) {
  fillAll((x, y) => sdEllipse(x, y, S(ex), S(330), S(30), S(38)), AMBER, [S(ex - 36), S(286), S(ex + 36), S(374)]);
  fillAll((x, y) => sdEllipse(x, y, S(ex), S(338), S(18), S(24)), [43, 30, 32, 255], [S(ex - 24), S(308), S(ex + 24), S(368)]);
  fillAll((x, y) => sdCircle(x, y, S(ex - 8), S(318), S(9)), WHITE, [S(ex - 20), S(306), S(ex + 4), S(330)]);
  fillAll((x, y) => sdCircle(x, y, S(ex + 9), S(350), S(5)), WHITE, [S(ex + 2), S(343), S(ex + 16), S(357)]);
}
// happy open smile (wider, warmer)
fillAll((x, y) => {
  const ring = Math.abs(Math.hypot(x - S(400), y - S(364)) - S(31)) - S(7);
  const lower = S(364) - y; // keep lower half only
  return Math.max(ring, lower);
}, [255, 214, 165, 255], [S(360), S(356), S(440), S(404)]);
// tiny tongue
fillAll((x, y) => sdEllipse(x, y, S(400), S(393), S(11), S(6)), PINK, [S(385), S(383), S(415), S(403)]);

// ---------- coffee mug (front center, held with both hands) ----------
// handle (right side)
outlined((x, y) => Math.abs(sdCircle(x, y, S(498), S(618), S(34))) - S(13), TERRA_D, [S(450), S(565), S(550), S(675)], S(6));
// mug body
outlined((x, y) => sdRoundRect(x, y, S(400), S(622), S(92), S(58), S(26)), TERRA, [S(300), S(556), S(500), S(688)], S(8));
// coffee surface
fillAll((x, y) => sdEllipse(x, y, S(400), S(572), S(80), S(20)), COFFEE, [S(314), S(546), S(486), S(598)]);
fillAll((x, y) => sdEllipse(x, y, S(400), S(570), S(80), S(20)), COFFEE_L, [S(314), S(544), S(486), S(592)]);
// latte heart
fillAll((x, y) => sdHeart(x, y, S(400), S(572), S(20)), [255, 236, 214, 255], [S(372), S(545), S(428), S(600)]);
// mug stripe + highlight
fillAll((x, y) => Math.max(sdRoundRect(x, y, S(400), S(622), S(92), S(58), S(26)), Math.abs(y - S(650)) - S(10)), TERRA_D, [S(300), S(635), S(500), S(665)]);
fillAll((x, y) => sdEllipse(x, y, S(345), S(610), S(14), S(26)), [255, 255, 255, 90], [S(326), S(578), S(364), S(642)]);
// hands gripping mug sides
outlined((x, y) => sdCircle(x, y, S(318), S(615), S(27)), CREAM, [S(285), S(582), S(351), S(648)], S(7));
outlined((x, y) => sdCircle(x, y, S(482), S(615), S(27)), CREAM, [S(449), S(582), S(515), S(648)], S(7));
// soft finger curves (short, gentle — reads as tiny paws, not vents)
for (const fx of [312, 326]) {
  fillAll((x, y) => sdSegment(x, y, S(fx), S(604), S(fx - 2), S(622)) - S(2.5), INK, [S(fx - 7), S(598), S(fx + 5), S(628)]);
}
for (const fx of [474, 488]) {
  fillAll((x, y) => sdSegment(x, y, S(fx), S(604), S(fx + 2), S(622)) - S(2.5), INK, [S(fx - 5), S(598), S(fx + 7), S(628)]);
}
// steam curls (two soft S-curves, translucent, clear of the face)
for (const sx of [372, 428]) {
  const pts: Array<[number, number]> = [[sx, 538], [sx - 10, 520], [sx + 9, 502], [sx - 6, 484], [sx + 4, 468]];
  for (let i = 0; i < pts.length - 1; i++) {
    fillAll((x, y) => sdSegment(x, y, S(pts[i][0]), S(pts[i][1]), S(pts[i + 1][0]), S(pts[i + 1][1])) - S(5), [255, 255, 255, 150], [S(sx - 24), S(458), S(sx + 24), S(548)]);
  }
}
// floating mini hearts + sparkles
fillAll((x, y) => sdHeart(x, y, S(170), S(260), S(22)), [255, 150, 165, 220], [S(140), S(225), S(200), S(295)]);
fillAll((x, y) => sdHeart(x, y, S(635), S(250), S(18)), [255, 150, 165, 220], [S(610), S(222), S(660), S(280)]);
for (const [sx, sy, sr] of [[185, 420, 14], [620, 430, 12], [610, 150, 10], [195, 140, 10]] as Array<[number, number, number]>) {
  // 4-point sparkle: two thin ellipses
  fillAll((x, y) => sdEllipse(x, y, S(sx), S(sy), S(sr), S(sr * 0.32)), [255, 214, 120, 235], [S(sx - sr - 3), S(sy - sr - 3), S(sx + sr + 3), S(sy + sr + 3)]);
  fillAll((x, y) => sdEllipse(x, y, S(sx), S(sy), S(sr * 0.32), S(sr)), [255, 214, 120, 235], [S(sx - sr - 3), S(sy - sr - 3), S(sx + sr + 3), S(sy + sr + 3)]);
}

// ---------- downsample ----------
const out = new Uint8Array(W * H * 4);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++) {
      const i = ((y * SS + dy) * RW + (x * SS + dx)) * 4;
      r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; a += buf[i + 3];
    }
    const n = SS * SS, o = (y * W + x) * 4;
    out[o] = clamp(Math.round(r / n), 0, 255);
    out[o + 1] = clamp(Math.round(g / n), 0, 255);
    out[o + 2] = clamp(Math.round(b / n), 0, 255);
    out[o + 3] = clamp(Math.round(a / n), 0, 255);
  }
}

// ---------- PNG encoder (self-written) ----------
const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const raw = Buffer.alloc(H * (1 + W * 4));
for (let y = 0; y < H; y++) {
  raw[y * (1 + W * 4)] = 0; // filter: none
  Buffer.from(out.buffer, y * W * 4, W * 4).copy(raw, y * (1 + W * 4) + 1);
}
const idat = zlib.deflateSync(raw, { level: 9 });
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", idat),
  chunk("IEND", Buffer.alloc(0)),
]);

const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "entry.png"), png);
console.log(`wrote ${path.join(outDir, "entry.png")} ${png.length} bytes ${W}x${H}`);
