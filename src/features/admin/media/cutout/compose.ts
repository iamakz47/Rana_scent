// Background cleanup, step 2 of 2 (step 1 finds the product outline; see
// ./segment.ts). Turns a studio product photo plus its product mask into
// an RGBA cut-out for the beige product stage:
//
// - Product pixels are kept as photographed (alpha 255), so colours,
//   logos and finishes stay exact.
// - The studio wall and floor become transparent. Their lighting is
//   modelled row by row, so anything darker than the studio (the product's
//   contact shadow and soft reflections) is kept as translucent black: the
//   shadow falls on the beige stage the way it fell on the studio floor.
// - Along the outline, each pixel is unmixed between the local product
//   colour and the studio colour, which removes light fringes around dark
//   products and dark fringes around light ones.
// - Clutter touching the photo's edges (studio stands, backdrop seams) is
//   faded out, and the outer 5% eases to fully transparent, so no
//   rectangular photo edge can show.
//
// Pure functions on typed arrays (no image library), so the maths is
// testable and runs the same everywhere.
import {
  cityBlockDistance,
  dilateEllipse,
  erodeEllipse,
  fillHoles,
  gaussianBlur,
  labelComponents,
  touchingBorder,
} from "./image-ops";

export const MODEL_SIZE = 512;

export type Rgb = { width: number; height: number; data: Uint8Array }; // RGB interleaved

// Cleans a raw product probability map (0–255, already at photo size):
// threshold, drop specks under 0.5% of the largest part, fill holes.
export function cleanMask(prob: Uint8Array, width: number, height: number): Uint8Array {
  const mask = new Uint8Array(prob.length);
  for (let i = 0; i < prob.length; i++) mask[i] = prob[i] > 127 ? 1 : 0;
  const { labels, sizes } = labelComponents(mask, width, height);
  const largest = Math.max(0, ...sizes);
  if (sizes.length > 2) {
    for (let i = 0; i < mask.length; i++) if (mask[i] && sizes[labels[i]] < 0.005 * largest) mask[i] = 0;
  }
  return fillHoles(mask, width, height);
}

// Nearest-neighbour resize of a mask (OpenCV INTER_NEAREST mapping).
export function resizeMaskNearest(mask: Uint8Array, width: number, height: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.floor((y * height) / h));
    for (let x = 0; x < w; x++) out[y * w + x] = mask[sy * width + Math.min(width - 1, Math.floor((x * width) / w))];
  }
  return out;
}

// Solves the (deg+1)×(deg+1) normal equations for a least-squares polynomial.
function polyfit(xs: number[], ys: number[], deg: number): number[] {
  const n = deg + 1;
  const ata = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const aty = new Array<number>(n).fill(0);
  for (let k = 0; k < xs.length; k++) {
    const pow = [1];
    for (let p = 1; p < n; p++) pow.push(pow[p - 1] * xs[k]);
    for (let i = 0; i < n; i++) {
      aty[i] += pow[i] * ys[k];
      for (let j = 0; j < n; j++) ata[i][j] += pow[i] * pow[j];
    }
  }
  // Gaussian elimination with partial pivoting.
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(ata[r][c]) > Math.abs(ata[piv][c])) piv = r;
    [ata[c], ata[piv]] = [ata[piv], ata[c]];
    [aty[c], aty[piv]] = [aty[piv], aty[c]];
    if (Math.abs(ata[c][c]) < 1e-12) continue;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = ata[r][c] / ata[c][c];
      for (let k = c; k < n; k++) ata[r][k] -= f * ata[c][k];
      aty[r] -= f * aty[c];
    }
  }
  return aty.map((v, i) => (Math.abs(ata[i][i]) < 1e-12 ? 0 : v / ata[i][i])); // coefficients, x^0 first
}

// Studio lighting model on a MODEL_SIZE² thumbnail (RGB, 0–1): for each row,
// a quadratic (or line) across x fitted to the pixels away from the
// product, then a light vertical smoothing that keeps the wall/floor
// transition. Returns the modelled studio colour per thumbnail pixel.
export function studioModel(small: Float32Array, productSmall: Uint8Array): Float32Array {
  const S = MODEL_SIZE;
  let minY = S, minX = S, maxX = -1;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      if (!productSmall[y * S + x]) continue;
      if (y < minY) minY = y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
  }
  const exclude = new Uint8Array(S * S);
  if (maxX >= 0) {
    const m = Math.floor(S * 0.12);
    const x0 = Math.max(0, minX - m), x1 = Math.min(S, maxX + m);
    for (let y = Math.max(0, minY - m); y < S; y++) for (let x = x0; x < x1; x++) exclude[y * S + x] = 1;
  }
  const xsAll = Array.from({ length: S }, (_, i) => -1 + (2 * i) / (S - 1));
  const bg = new Float32Array(S * S * 3);
  const edgeStrip = Math.floor(S * 0.05);
  for (let y = 0; y < S; y++) {
    let keep: number[] = [];
    for (let x = 0; x < S; x++) if (!exclude[y * S + x]) keep.push(x);
    if (keep.length < S * 0.08) {
      keep = [];
      for (let x = 0; x < S; x++) if (x < edgeStrip || x >= S - edgeStrip) keep.push(x);
    }
    const xs = keep.map((x) => xsAll[x]);
    const deg = xs.some((v) => v < -0.3) && xs.some((v) => v > 0.3) && keep.length > S * 0.2 ? 2 : 1;
    for (let c = 0; c < 3; c++) {
      const coef = polyfit(xs, keep.map((x) => small[(y * S + x) * 3 + c]), deg);
      for (let x = 0; x < S; x++) {
        const t = xsAll[x];
        bg[(y * S + x) * 3 + c] = coef[0] + coef[1] * t + (deg === 2 ? coef[2] * t * t : 0);
      }
    }
  }
  // gaussian_filter1d(sigma=4, axis=0), scipy "reflect" border, truncate 4σ.
  const sigma = 4, r = 16;
  const k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const ks = k.reduce((a, b) => a + b, 0);
  const out = new Float32Array(bg.length);
  const refl = (i: number) => {
    while (i < 0 || i >= S) i = i < 0 ? -i - 1 : 2 * S - 1 - i;
    return i;
  };
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        for (let j = 0; j < k.length; j++) acc += k[j] * bg[(refl(y - r + j) * S + x) * 3 + c];
        out[(y * S + x) * 3 + c] = acc / ks;
      }
    }
  }
  return out;
}

// Bilinear upscale of the studio model to photo size, in 0–255.
function upscaleModel(model: Float32Array, w: number, h: number): Float32Array {
  const S = MODEL_SIZE;
  const out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(Math.max((y + 0.5) * (S / h) - 0.5, 0), S - 1);
    const y0 = Math.floor(sy), y1 = Math.min(y0 + 1, S - 1), fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(Math.max((x + 0.5) * (S / w) - 0.5, 0), S - 1);
      const x0 = Math.floor(sx), x1 = Math.min(x0 + 1, S - 1), fx = sx - x0;
      for (let c = 0; c < 3; c++) {
        const a = model[(y0 * S + x0) * 3 + c] * (1 - fx) + model[(y0 * S + x1) * 3 + c] * fx;
        const b = model[(y1 * S + x0) * 3 + c] * (1 - fx) + model[(y1 * S + x1) * 3 + c] * fx;
        out[(y * w + x) * 3 + c] = (a * (1 - fy) + b * fy) * 255;
      }
    }
  }
  return out;
}

// Builds the RGBA cut-out from the photo, its product mask (same size) and
// the studio model (see studioModel).
export function compose(photo: Rgb, product: Uint8Array, model: Float32Array): Uint8Array {
  const { width: w, height: h, data: f } = photo;
  const n = w * h;
  const bg = upscaleModel(model, w, h);

  // Studio-normalised brightness: 255 where the studio is untouched, lower
  // in shadows. Stored as the per-pixel mean (all later steps are linear).
  const cleanMean = new Float32Array(n);
  const dark = new Uint8Array(n);
  const near = cityBlockDistance(product, w, h);
  for (let i = 0; i < n; i++) {
    let sum = 0, min = 255;
    for (let c = 0; c < 3; c++) {
      const v = Math.min(Math.max(f[i * 3 + c] / Math.max(bg[i * 3 + c], 1) / 0.93, 0), 1) * 255;
      sum += v;
      if (v < min) min = v;
    }
    cleanMean[i] = sum / 3;
    dark[i] = min < 250 && near[i] > 25 ? 1 : 0;
  }
  // Clutter: dark areas away from the product that touch the photo edge.
  const clutter = touchingBorder(dark, w, h);
  let hasClutter = false;
  for (let i = 0; i < n; i++) if (clutter[i]) { hasClutter = true; break; }
  if (hasClutter) {
    const reach = cityBlockDistance(clutter, w, h);
    const grown = new Float32Array(n);
    for (let i = 0; i < n; i++) grown[i] = reach[i] <= 8 ? 1 : 0;
    const soft = gaussianBlur(grown, w, h, 3);
    for (let i = 0; i < n; i++) cleanMean[i] = soft[i] * 255 + (1 - soft[i]) * cleanMean[i];
  }
  // Ease the outer 5% to plain studio so no photo edge can show.
  const margin = 0.05 * Math.min(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const e = Math.min(Math.min(x, w - 1 - x, y, h - 1 - y) / margin, 1);
      const keep = e * e * (3 - 2 * e);
      const i = y * w + x;
      cleanMean[i] = keep * cleanMean[i] + (1 - keep) * 255;
    }
  }

  // Soft product coverage, then edge matting in a ±3px band.
  const productF = new Float32Array(n);
  for (let i = 0; i < n; i++) productF[i] = product[i];
  const a = gaussianBlur(productF, w, h, 1.2);
  const inner = erodeEllipse(product, w, h, 4);
  const bandOuter = dilateEllipse(product, w, h, 3);
  const bandInner = erodeEllipse(product, w, h, 3);
  const innerF = new Float32Array(n);
  for (let i = 0; i < n; i++) innerF[i] = inner[i];
  const den = gaussianBlur(innerF, w, h, 6);
  const F = new Float32Array(n * 3);
  const plane = new Float32Array(n);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) plane[i] = f[i * 3 + c] * inner[i];
    const num = gaussianBlur(plane, w, h, 6);
    for (let i = 0; i < n; i++) F[i * 3 + c] = num[i] / Math.max(den[i], 1e-4);
  }

  const out = new Uint8Array(n * 4);
  const P = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    let alpha = a[i];
    let n2 = 0, dot = 0;
    for (let c = 0; c < 3; c++) {
      const d = F[i * 3 + c] - bg[i * 3 + c];
      n2 += d * d;
      dot += (f[i * 3 + c] - bg[i * 3 + c]) * d;
    }
    const ok = bandOuter[i] === 1 && bandInner[i] === 0 && n2 > 2500 && den[i] > 1e-3;
    if (ok) alpha = Math.min(Math.max(dot / Math.max(n2, 1), 0), 1);
    let shadow = 1 - cleanMean[i] / 255;
    if (shadow < 1.5 / 255) shadow = 0;
    for (let c = 0; c < 3; c++) {
      const src = f[i * 3 + c];
      let p = alpha > 0.02 ? (src - (1 - alpha) * bg[i * 3 + c]) / Math.max(alpha, 0.02) : src;
      p = alpha > 0.98 ? src : Math.min(Math.max(p, 0), 255);
      if (ok && alpha < 0.5) p = F[i * 3 + c];
      P[c] = p;
    }
    const A = alpha + (1 - alpha) * shadow;
    for (let c = 0; c < 3; c++) {
      const rgb = A > 1e-3 ? (alpha * P[c]) / Math.max(A, 1e-3) : 0;
      out[i * 4 + c] = Math.min(Math.max(Math.floor(rgb + 0.5), 0), 255);
    }
    out[i * 4 + 3] = Math.min(Math.max(Math.floor(A * 255 + 0.5), 0), 255);
  }
  return out;
}
