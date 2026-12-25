// Proud Cat, Obvious Crime Scene — wordless picture entry.
// A smug house cat sits in formal portrait pose beside the overturned
// flower pot it definitely did not knock over. No text anywhere.
// Pure node builtins: hand-rolled rasterizer + PNG encoder, deterministic.
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const SIZE = 1024;
const SS = 2; // supersampling factor for smooth edges
const W = SIZE * SS;

type RGB = [number, number, number];
const buf = new Uint8Array(W * W * 3);

function put(x: number, y: number, c: RGB): void {
  if (x < 0 || y < 0 || x >= W || y >= W) return;
  const i = (y * W + x) * 3;
  buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2];
}

function fillAll(c: RGB): void {
  for (let i = 0; i < W * W; i++) {
    buf[i * 3] = c[0]; buf[i * 3 + 1] = c[1]; buf[i * 3 + 2] = c[2];
  }
}

// axis-aligned rectangle in 1024-space
function rect(x: number, y: number, w: number, h: number, c: RGB): void {
  const x0 = Math.round(x * SS), y0 = Math.round(y * SS);
  const x1 = Math.round((x + w) * SS), y1 = Math.round((y + h) * SS);
  for (let yy = y0; yy < y1; yy++)
    for (let xx = x0; xx < x1; xx++) put(xx, yy, c);
}

// rotated ellipse (cx, cy, radii rx/ry, rotation radians)
function ellipse(cx: number, cy: number, rx: number, ry: number, rot: number, c: RGB): void {
  const R = Math.max(rx, ry) + 2;
  const cos = Math.cos(-rot), sin = Math.sin(-rot);
  const x0 = Math.floor((cx - R) * SS), x1 = Math.ceil((cx + R) * SS);
  const y0 = Math.floor((cy - R) * SS), y1 = Math.ceil((cy + R) * SS);
  for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      const dx = xx / SS - cx, dy = yy / SS - cy;
      const lx = dx * cos - dy * sin, ly = dx * sin + dy * cos;
      if ((lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) <= 1) put(xx, yy, c);
    }
  }
}

function circle(cx: number, cy: number, r: number, c: RGB): void {
  ellipse(cx, cy, r, r, 0, c);
}

// filled polygon from [x, y] points in 1024-space
function polygon(pts: Array<[number, number]>, c: RGB): void {
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const x0 = Math.floor(minX * SS), x1 = Math.ceil(maxX * SS);
  const y0 = Math.floor(minY * SS), y1 = Math.ceil(maxY * SS);
  for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      const px = xx / SS, py = yy / SS;
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi)
          inside = !inside;
      }
      if (inside) put(xx, yy, c);
    }
  }
}

// thick round-capped segment (legs, tail, stems, whiskers)
function capsule(x1: number, y1: number, x2: number, y2: number, r: number, c: RGB): void {
  const minX = Math.min(x1, x2) - r - 2, maxX = Math.max(x1, x2) + r + 2;
  const minY = Math.min(y1, y2) - r - 2, maxY = Math.max(y1, y2) + r + 2;
  const vx = x2 - x1, vy = y2 - y1;
  const len2 = vx * vx + vy * vy || 1;
  for (let yy = Math.floor(minY * SS); yy <= Math.ceil(maxY * SS); yy++) {
    for (let xx = Math.floor(minX * SS); xx <= Math.ceil(maxX * SS); xx++) {
      const px = xx / SS, py = yy / SS;
      let t = ((px - x1) * vx + (py - y1) * vy) / len2;
      t = Math.max(0, Math.min(1, t));
      const dx = px - (x1 + t * vx), dy = py - (y1 + t * vy);
      if (dx * dx + dy * dy <= r * r) put(xx, yy, c);
    }
  }
}

// stroked arc (eyelids, smirk) as a chain of small capsules
function arc(cx: number, cy: number, r: number, a0: number, a1: number, thick: number, c: RGB): void {
  const steps = 40;
  let prev: [number, number] | null = null;
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    const p: [number, number] = [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    if (prev) capsule(prev[0], prev[1], p[0], p[1], thick, c);
    prev = p;
  }
}

// ---- PNG encoding (truecolor, filter 0 rows) ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let v = n;
    for (let k = 0; k < 8; k++) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1;
    t[n] = v;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let v = 0xffffffff;
  for (let i = 0; i < data.length; i++)
    v = CRC_TABLE[(v ^ data[i]) & 0xff] ^ (v >>> 8);
  return (v ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodePng(): Uint8Array {
  // box-downsample SS x SS -> 1024 x 1024 RGB
  const raw = new Uint8Array(SIZE * (1 + SIZE * 3));
  for (let y = 0; y < SIZE; y++) {
    const rowStart = y * (1 + SIZE * 3);
    raw[rowStart] = 0;
    for (let x = 0; x < SIZE; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < SS; dy++)
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * W + (x * SS + dx)) * 3;
          r += buf[i]; g += buf[i + 1]; b += buf[i + 2];
        }
      const o = rowStart + 1 + x * 3, n = SS * SS;
      raw[o] = Math.round(r / n); raw[o + 1] = Math.round(g / n); raw[o + 2] = Math.round(b / n);
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, SIZE); dv.setUint32(4, SIZE);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit truecolor
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const png = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { png.set(p, off); off += p.length; }
  return png;
}

// ---- palette ----
const WALL: RGB = [213, 226, 195];
const HALO: RGB = [248, 240, 211];
const FLOOR: RGB = [196, 138, 90];
const PLANK: RGB = [172, 114, 70];
const RUG: RGB = [58, 138, 132];
const RUG_IN: RGB = [82, 160, 152];
const SHADOW: RGB = [46, 112, 108];
const ORANGE: RGB = [240, 146, 54];
const STRIPE: RGB = [199, 102, 33];
const CREAM: RGB = [255, 239, 216];
const PINK: RGB = [243, 143, 152];
const NOSE: RGB = [214, 92, 104];
const INK: RGB = [74, 48, 32];
const POT: RGB = [196, 86, 52];
const POT_LIGHT: RGB = [216, 108, 66];
const POT_DARK: RGB = [158, 62, 38];
const SOIL: RGB = [94, 62, 40];
const SOIL_LIGHT: RGB = [143, 104, 66];
const LEAF: RGB = [63, 152, 80];
const LEAF_DARK: RGB = [43, 117, 61];
const EYE_GREEN: RGB = [58, 138, 92];

function pawPrint(cx: number, cy: number, rot: number): void {
  ellipse(cx, cy, 17, 13, rot, SOIL_LIGHT);
  for (const [dx, dy] of [[-16, -13], [0, -18], [16, -13]] as Array<[number, number]>)
    circle(cx + dx, cy + dy, 6, SOIL_LIGHT);
}

function leafShape(cx: number, cy: number, len: number, rot: number, c: RGB): void {
  ellipse(cx, cy, len, len * 0.42, rot, c);
  const dx = Math.cos(rot) * len, dy = Math.sin(rot) * len;
  capsule(cx - dx, cy - dy, cx + dx, cy + dy, 3, LEAF_DARK);
}

function drawScene(): void {
  // room: sage wall, portrait halo behind the cat, wood floor
  fillAll(WALL);
  circle(705, 400, 305, HALO);
  rect(0, 688, SIZE, 336, FLOOR);
  rect(0, 672, SIZE, 18, CREAM);
  for (const y of [752, 824, 896, 962]) rect(0, y, SIZE, 5, PLANK);
  for (const [x, y] of [[180, 700], [560, 700], [900, 700], [360, 776], [760, 776], [120, 848], [640, 848], [430, 920], [860, 920]] as Array<[number, number]>)
    rect(x, y, 5, 62, PLANK);

  // rug + grounding shadows
  ellipse(512, 884, 468, 112, 0, RUG);
  ellipse(512, 884, 408, 88, 0, RUG_IN);
  ellipse(330, 852, 230, 40, 0, SHADOW);
  ellipse(710, 898, 245, 44, 0, SHADOW);

  // framed leaf print on the wall (wordless home dressing, fills the left)
  rect(96, 150, 196, 244, POT_DARK);
  rect(112, 166, 164, 212, HALO);
  capsule(194, 340, 194, 250, 6, LEAF_DARK);
  leafShape(160, 268, 42, -0.7, LEAF);
  leafShape(228, 268, 42, 0.7 + Math.PI, LEAF_DARK);
  leafShape(194, 222, 40, -Math.PI / 2, LEAF);

  // spilled soil: a dark fan in front of the pot mouth, clear of the cat
  ellipse(448, 856, 168, 54, 0.04, SOIL);
  ellipse(392, 812, 96, 44, -0.18, SOIL);
  ellipse(548, 884, 104, 38, 0.05, SOIL);
  for (const [x, y, r] of [[372, 846, 7], [520, 852, 6], [596, 896, 6], [330, 884, 6], [468, 902, 5]] as Array<[number, number, number]>)
    circle(x, y, r, SOIL_LIGHT);

  // evidence 1: paw prints in the soil, walking away from the pot
  pawPrint(382, 882, -0.2);
  pawPrint(452, 854, 0.15);
  pawPrint(518, 898, -0.1);

  // overturned terracotta pot, mouth facing the cat
  polygon([[196, 618], [392, 566], [438, 826], [196, 792]], POT); // body
  polygon([[196, 716], [420, 726], [438, 826], [196, 792]], POT_DARK); // shaded belly
  polygon([[196, 618], [228, 612], [228, 798], [196, 792]], POT_DARK); // base end
  polygon([[344, 578], [392, 566], [438, 826], [386, 818]], POT_LIGHT); // rim band
  ellipse(414, 696, 52, 132, 0.06, POT_LIGHT); // rim face
  ellipse(418, 696, 36, 112, 0.06, SOIL); // soil still inside the mouth
  capsule(268, 640, 300, 692, 4, POT_DARK); // crack
  capsule(300, 692, 282, 736, 4, POT_DARK);
  capsule(282, 736, 312, 772, 4, POT_DARK);

  // the victim: plant sprawled out of the pot mouth, in front of the rim
  capsule(420, 716, 478, 790, 7, LEAF_DARK);
  capsule(424, 758, 492, 838, 7, LEAF_DARK);
  capsule(416, 672, 470, 700, 6, LEAF_DARK);
  leafShape(494, 800, 46, 0.55, LEAF);
  leafShape(508, 852, 42, 0.2, LEAF_DARK);
  leafShape(484, 704, 40, -0.1, LEAF);
  leafShape(456, 764, 36, 0.95, LEAF);

  // ---- the suspect, sitting in formal portrait pose ----
  // tail curled around his right side, striped, cream tip
  capsule(836, 868, 936, 838, 34, ORANGE);
  capsule(936, 838, 952, 728, 32, ORANGE);
  capsule(916, 812, 954, 826, 10, STRIPE);
  capsule(930, 762, 966, 766, 10, STRIPE);
  circle(952, 708, 33, CREAM);

  // haunches + upright body + cream belly
  ellipse(578, 828, 98, 82, 0, ORANGE);
  ellipse(838, 828, 98, 82, 0, ORANGE);
  ellipse(705, 692, 188, 218, 0, ORANGE);
  ellipse(705, 730, 106, 152, 0, CREAM);
  capsule(538, 648, 578, 634, 10, STRIPE);
  capsule(874, 648, 834, 634, 10, STRIPE);
  capsule(530, 724, 572, 716, 10, STRIPE);
  capsule(882, 724, 840, 716, 10, STRIPE);

  // right front leg planted straight, paw neat
  capsule(762, 706, 762, 852, 35, ORANGE);
  ellipse(762, 868, 48, 27, 0, CREAM);
  capsule(746, 852, 746, 878, 4, STRIPE);
  capsule(778, 852, 778, 878, 4, STRIPE);

  // head: big, chin up
  polygon([[572, 308], [598, 138], [690, 248]], ORANGE); // left ear
  polygon([[838, 308], [812, 138], [720, 248]], ORANGE); // right ear
  polygon([[596, 282], [612, 182], [664, 248]], PINK);
  polygon([[814, 282], [798, 182], [746, 248]], PINK);
  circle(705, 388, 168, ORANGE);
  ellipse(552, 452, 52, 66, 0.3, ORANGE); // cheek fluff
  ellipse(858, 452, 52, 66, -0.3, ORANGE);
  // forehead stripes
  capsule(668, 238, 668, 282, 9, STRIPE);
  capsule(705, 230, 705, 278, 9, STRIPE);
  capsule(742, 238, 742, 282, 9, STRIPE);

  // muzzle, nose, one-sided smirk
  ellipse(705, 458, 90, 64, 0, CREAM);
  polygon([[686, 430], [724, 430], [705, 454]], NOSE);
  capsule(705, 454, 705, 466, 5, INK);
  capsule(688, 464, 706, 474, 6, INK);
  capsule(706, 474, 730, 468, 6, INK);
  capsule(730, 468, 744, 452, 6, INK); // smirk curls up on one side

  // evidence 2: soil smudge on the chin he forgot to wash
  ellipse(652, 492, 20, 12, 0.4, SOIL);
  circle(676, 502, 8, SOIL);

  // half-lidded eyes glancing away from the crime scene (to his left, our right)
  for (const ex of [628, 782]) {
    ellipse(ex, 386, 44, 32, 0, CREAM);
    circle(ex + 18, 388, 20, EYE_GREEN);
    circle(ex + 23, 388, 10, INK);
    circle(ex + 27, 381, 4, CREAM);
    ellipse(ex, 352, 48, 26, 0, ORANGE); // heavy eyelid, pupils still visible
    arc(ex, 386, 44, Math.PI * 1.08, Math.PI * 1.92, 6, INK); // lid line
    arc(ex, 336, 40, Math.PI * 1.15, Math.PI * 1.85, 7, STRIPE); // raised brow
  }

  // whiskers, fanned with dignity
  capsule(636, 442, 532, 424, 4, INK);
  capsule(634, 462, 536, 462, 4, INK);
  capsule(640, 480, 552, 500, 4, INK);
  capsule(774, 442, 878, 424, 4, INK);
  capsule(776, 462, 874, 462, 4, INK);
  capsule(770, 480, 858, 500, 4, INK);

  // evidence 3: a leaf stuck on top of his head
  capsule(712, 226, 738, 196, 5, LEAF_DARK);
  leafShape(756, 188, 54, -0.55, LEAF);

  // left front leg stretched out, paw resting possessively on the pot rim
  capsule(632, 664, 486, 614, 33, ORANGE);
  capsule(566, 626, 556, 660, 10, STRIPE);
  ellipse(462, 610, 46, 29, -0.25, CREAM);
  capsule(438, 592, 432, 618, 4, STRIPE);
  capsule(464, 588, 460, 616, 4, STRIPE);

  // a few escaped leaves on the floor for the rule of three
  leafShape(300, 908, 38, 0.35, LEAF_DARK);
  leafShape(858, 936, 34, -0.3, LEAF);
  circle(352, 884, 8, SOIL);
  circle(806, 906, 7, SOIL);
}

function main(): void {
  drawScene();
  const out = process.argv[2] ?? "/output/entry.png";
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, encodePng());
}

main();
