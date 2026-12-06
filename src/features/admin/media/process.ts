import sharp from "sharp";
import { VARIANT_BREAKPOINTS } from "./validation";

const WEBP_QUALITY = 80;
const JPEG_QUALITY = 82;

export type ImageVariantBuffer = { width: number; webp: Buffer; fallback: Buffer };
export type ProcessedImage = {
  width: number;
  height: number;
  hasAlpha: boolean;
  fallbackExt: "jpg" | "png";
  variants: ImageVariantBuffer[];
};

// Breakpoints up to (and including) the original width, so a derivative
// never upscales a photo beyond what was actually uploaded.
export function widthsFor(originalWidth: number): number[] {
  const widths: number[] = (VARIANT_BREAKPOINTS as readonly number[]).filter((w) => w < originalWidth);
  widths.push(originalWidth);
  return [...new Set(widths)].sort((a, b) => a - b);
}

// Builds every responsive derivative for a photo: WebP plus a same-size
// fallback (PNG when the source has transparency, JPEG otherwise) at each
// breakpoint. EXIF orientation is normalised into the pixels (`.rotate()`
// with no args auto-orients from the EXIF tag) before resizing, and
// metadata is stripped from the output, so a derivative never depends on a
// viewer honouring EXIF itself. Throws if `bytes` isn't a decodable image.
export async function processImage(bytes: Uint8Array): Promise<ProcessedImage> {
  const probe = await sharp(bytes).rotate().metadata();
  const width = probe.width ?? 0;
  const height = probe.height ?? 0;
  if (!width || !height) throw new Error("Image has no decodable dimensions");
  const hasAlpha = probe.hasAlpha ?? false;
  const fallbackExt: "jpg" | "png" = hasAlpha ? "png" : "jpg";

  const variants = await Promise.all(
    widthsFor(width).map(async (w) => {
      const resized = sharp(bytes).rotate().resize({ width: w, withoutEnlargement: true });
      const [webp, fallback] = await Promise.all([
        resized.clone().webp({ quality: WEBP_QUALITY }).toBuffer(),
        hasAlpha
          ? resized.clone().png({ compressionLevel: 9 }).toBuffer()
          : resized.clone().jpeg({ quality: JPEG_QUALITY, mozjpeg: true }).toBuffer(),
      ]);
      return { width: w, webp, fallback };
    }),
  );

  return { width, height, hasAlpha, fallbackExt, variants };
}
