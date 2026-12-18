import "server-only";

import sharp from "sharp";
import { widthsFor } from "../process";
import { cleanMask, compose, MODEL_SIZE, resizeMaskNearest, studioModel } from "./compose";
import { productProbability } from "./segment";

// Longest edge a cut-out is made at. Product photos are shown at most
// 1600px wide, so this keeps full detail while bounding memory and time on
// a 2 GB / 1 vCPU server.
export const MAX_CUTOUT_EDGE = 2560;
const VARIANT_QUALITY = 90;

export type Cutout = {
  width: number;
  height: number;
  master: Buffer; // lossless WebP with alpha
  variants: Array<{ width: number; webp: Buffer }>;
};

// Makes a transparent cut-out (product + natural contact shadow) from an
// uploaded studio photo. The original file is not modified.
// One cut-out at a time per server instance: each needs about 1.4 GB at its
// peak, and the server has 2 GB. Requests that arrive together wait in line.
let queue: Promise<unknown> = Promise.resolve();

export function makeCutout(bytes: Uint8Array): Promise<Cutout> {
  const run = queue.then(() => cutout(bytes));
  queue = run.catch(() => undefined);
  return run;
}

async function cutout(bytes: Uint8Array): Promise<Cutout> {
  const meta = await sharp(bytes).rotate().metadata();
  const srcW = meta.autoOrient?.width ?? meta.width ?? 0;
  const srcH = meta.autoOrient?.height ?? meta.height ?? 0;
  if (!srcW || !srcH) throw new Error("Image has no decodable dimensions");
  const scale = Math.min(1, MAX_CUTOUT_EDGE / Math.max(srcW, srcH));
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));
  const rgb = await sharp(bytes)
    .rotate()
    .resize(width, height, { fit: "fill" })
    .flatten({ background: "#ffffff" })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer();

  const prob = await productProbability(rgb, width, height);
  const product = cleanMask(prob, width, height);
  const smallBuf = await sharp(rgb, { raw: { width, height, channels: 3 } })
    .resize(MODEL_SIZE, MODEL_SIZE, { fit: "fill" })
    .raw()
    .toBuffer();
  const small = new Float32Array(smallBuf.length);
  for (let i = 0; i < smallBuf.length; i++) small[i] = smallBuf[i] / 255;
  const model = studioModel(small, resizeMaskNearest(product, width, height, MODEL_SIZE, MODEL_SIZE));
  const rgba = Buffer.from(compose({ width, height, data: rgb }, product, model).buffer);

  const raw = { raw: { width, height, channels: 4 as const } };
  const master = await sharp(rgba, raw).webp({ lossless: true, effort: 4 }).toBuffer();
  const variants = await Promise.all(
    widthsFor(width).map(async (w) => ({
      width: w,
      webp: await sharp(rgba, raw)
        .resize({ width: w, withoutEnlargement: true })
        .webp({ quality: VARIANT_QUALITY, alphaQuality: 100 })
        .toBuffer(),
    })),
  );
  return { width, height, master, variants };
}
