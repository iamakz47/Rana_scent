import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { processImage, widthsFor } from "./process";

async function solid(width: number, height: number, alpha: boolean): Promise<Uint8Array> {
  const background = alpha ? { r: 10, g: 20, b: 30, alpha: 0.5 } : { r: 10, g: 20, b: 30 };
  return sharp({ create: { width, height, channels: alpha ? 4 : 3, background } })
    .png()
    .toBuffer();
}

describe("widthsFor", () => {
  it("includes every breakpoint below the original, plus the original itself", () => {
    expect(widthsFor(2000)).toEqual([320, 640, 960, 1280, 1600, 2000]);
  });

  it("never upscales: drops breakpoints at or above the original width", () => {
    expect(widthsFor(500)).toEqual([320, 500]);
  });

  it("a tiny original smaller than every breakpoint yields just itself", () => {
    expect(widthsFor(100)).toEqual([100]);
  });
});

describe("processImage", () => {
  it("reports real dimensions and a derivative per breakpoint, capped at the original width", async () => {
    const bytes = await solid(1000, 500, false);
    const result = await processImage(bytes);
    expect(result.width).toBe(1000);
    expect(result.height).toBe(500);
    expect(result.hasAlpha).toBe(false);
    expect(result.fallbackExt).toBe("jpg");
    expect(result.variants.map((v) => v.width)).toEqual([320, 640, 960, 1000]);
    for (const variant of result.variants) {
      expect(variant.webp.byteLength).toBeGreaterThan(0);
      expect(variant.fallback.byteLength).toBeGreaterThan(0);
    }
  });

  it("keeps a PNG fallback for sources with transparency", async () => {
    const bytes = await solid(400, 400, true);
    const result = await processImage(bytes);
    expect(result.hasAlpha).toBe(true);
    expect(result.fallbackExt).toBe("png");
  });

  it("never upscales a derivative beyond the original's own pixels", async () => {
    const bytes = await solid(200, 150, false);
    const result = await processImage(bytes);
    expect(result.variants).toHaveLength(1);
    const [only] = result.variants;
    expect(only.width).toBe(200);
    const meta = await sharp(only.fallback).metadata();
    expect(meta.width).toBe(200);
    expect(meta.height).toBe(150);
  });

  it("rejects bytes that aren't a decodable image", async () => {
    await expect(processImage(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow();
  });
});
