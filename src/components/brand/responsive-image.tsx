import type { ImageVariant } from "@/features/media/url";
import { cn } from "@/lib/cn";

type Props = {
  src: string;
  variants?: ImageVariant[];
  alt: string;
  sizes: string;
  priority?: boolean;
  className?: string;
};

// Fills its positioned parent (the caller sizes the box, e.g. via an
// aspect-ratio class), the way next/image's `fill` mode did. Served
// straight from Supabase Storage's CDN, never through Vercel's image
// optimizer: `variants` (pre-generated WebP + fallback derivatives at a
// few breakpoints) give responsive sizing without it. Assets with no
// variants yet (static assets, or an original not yet processed) fall back
// to a single plain <img> at `src`.
export function ResponsiveImage({ src, variants, alt, sizes, priority, className }: Props) {
  const loading = priority ? "eager" : "lazy";
  const fetchPriority = priority ? "high" : "auto";
  const positioned = cn("absolute inset-0 h-full w-full", className);

  if (!variants?.length) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={src} data-src={src} alt={alt} loading={loading} fetchPriority={fetchPriority} decoding="async" className={positioned} />
    );
  }

  const webpSrcSet = variants.map((v) => `${v.webp} ${v.width}w`).join(", ");
  const fallbackSrcSet = variants.map((v) => `${v.fallback} ${v.width}w`).join(", ");
  const largest = variants[variants.length - 1];

  return (
    <picture>
      <source type="image/webp" srcSet={webpSrcSet} sizes={sizes} />
      <img
        src={largest.fallback}
        srcSet={fallbackSrcSet}
        sizes={sizes}
        data-src={src}
        alt={alt}
        loading={loading}
        fetchPriority={fetchPriority}
        decoding="async"
        className={positioned}
      />
    </picture>
  );
}
