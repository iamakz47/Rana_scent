import { describe, expect, it } from "vitest";
import { cleanMask, compose, MODEL_SIZE, resizeMaskNearest, studioModel } from "./compose";
import { cityBlockDistance, dilateEllipse, ellipseOffsets, erodeEllipse, fillHoles, gaussianBlur } from "./image-ops";
import { cutoutFiles } from "./paths";

describe("image-ops", () => {
  it("builds OpenCV's 7×7 ellipse", () => {
    const rows = new Map<number, number>();
    for (const [, dy] of ellipseOffsets(3)) rows.set(dy, (rows.get(dy) ?? 0) + 1);
    // cv2.getStructuringElement(MORPH_ELLIPSE, (7, 7)) row widths.
    expect([-3, -2, -1, 0, 1, 2, 3].map((y) => rows.get(y))).toEqual([1, 5, 7, 7, 7, 5, 1]);
  });

  it("measures city-block distance", () => {
    const m = new Uint8Array(25);
    m[12] = 1; // centre of 5×5
    const d = cityBlockDistance(m, 5, 5);
    expect(d[0]).toBe(4);
    expect(d[7]).toBe(1);
    expect(d[12]).toBe(0);
  });

  it("dilates, erodes and fills holes", () => {
    const w = 21, h = 21;
    const ring = new Uint8Array(w * h);
    for (let y = 5; y <= 15; y++) for (let x = 5; x <= 15; x++) ring[y * w + x] = y === 5 || y === 15 || x === 5 || x === 15 ? 1 : 0;
    const filled = fillHoles(ring, w, h);
    expect(filled[10 * w + 10]).toBe(1);
    expect(filled[0]).toBe(0);
    const grown = dilateEllipse(filled, w, h, 2);
    expect(grown[10 * w + 3]).toBe(1);
    expect(grown[10 * w + 2]).toBe(0);
    const shrunk = erodeEllipse(filled, w, h, 2);
    expect(shrunk[10 * w + 7]).toBe(1);
    expect(shrunk[10 * w + 6]).toBe(0);
  });

  it("keeps a constant image constant when blurring", () => {
    const src = new Float32Array(30 * 20).fill(0.5);
    const out = gaussianBlur(src, 30, 20, 3);
    for (const v of out) expect(v).toBeCloseTo(0.5, 5);
  });
});

describe("cleanMask", () => {
  it("drops specks and fills holes", () => {
    const w = 40, h = 40;
    const prob = new Uint8Array(w * h);
    for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) prob[y * w + x] = 255;
    prob[20 * w + 20] = 0; // hole
    prob[2 * w + 2] = 255; // speck
    const m = cleanMask(prob, w, h);
    expect(m[20 * w + 20]).toBe(1);
    expect(m[2 * w + 2]).toBe(0);
  });
});

// A synthetic studio shot: a light-grey studio with a soft left-to-right
// gradient, a dark product, and a shadow on the floor next to it.
function studioShot(w: number, h: number) {
  const data = new Uint8Array(w * h * 3);
  const product = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let v = 225 + Math.round((15 * x) / w);
      const inProduct = x >= 80 && x < 120 && y >= 60 && y < 150;
      const inShadow = !inProduct && x >= 120 && x < 140 && y >= 140 && y < 150;
      if (inShadow) v = Math.round(v * 0.7);
      for (let c = 0; c < 3; c++) data[i * 3 + c] = inProduct ? [40, 30, 20][c] : v;
      product[i] = inProduct ? 1 : 0;
    }
  }
  return { data, product };
}

describe("compose", () => {
  const w = 200, h = 200;
  const { data, product } = studioShot(w, h);
  const small = new Float32Array(MODEL_SIZE * MODEL_SIZE * 3);
  for (let y = 0; y < MODEL_SIZE; y++) {
    for (let x = 0; x < MODEL_SIZE; x++) {
      const sx = Math.floor((x * w) / MODEL_SIZE), sy = Math.floor((y * h) / MODEL_SIZE);
      for (let c = 0; c < 3; c++) small[(y * MODEL_SIZE + x) * 3 + c] = data[(sy * w + sx) * 3 + c] / 255;
    }
  }
  const model = studioModel(small, resizeMaskNearest(product, w, h, MODEL_SIZE, MODEL_SIZE));
  const out = compose({ width: w, height: h, data }, product, model);
  const px = (x: number, y: number) => Array.from(out.slice((y * w + x) * 4, (y * w + x) * 4 + 4));

  it("keeps product pixels exactly", () => {
    expect(px(100, 100)).toEqual([40, 30, 20, 255]);
  });

  it("makes the studio transparent", () => {
    expect(px(30, 30)[3]).toBe(0);
    expect(px(170, 100)[3]).toBe(0);
  });

  it("keeps the floor shadow as translucent black", () => {
    const [r, g, b, a] = px(130, 145);
    expect(a).toBeGreaterThan(40);
    expect(a).toBeLessThan(120);
    expect(Math.max(r, g, b)).toBeLessThan(5);
  });
});

describe("cutoutFiles", () => {
  it("lists the master and every derivative", () => {
    expect(cutoutFiles("library/0b9d5c1e-1111-4222-8333-944455556666.webp", [320, 640])).toEqual([
      "library/0b9d5c1e-1111-4222-8333-944455556666.webp",
      "library/0b9d5c1e-1111-4222-8333-944455556666-320.webp",
      "library/0b9d5c1e-1111-4222-8333-944455556666-640.webp",
    ]);
  });
});
