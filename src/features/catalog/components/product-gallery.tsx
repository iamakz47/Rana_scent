"use client";

import { useState, ViewTransition } from "react";
import { AnimatePresence, m } from "motion/react";
import { ProductVisual } from "@/components/brand/product-visual";
import { useI18n } from "@/i18n/client";
import { format } from "@/i18n/format";
import { cn } from "@/lib/cn";
import { scentHex } from "@/components/brand/scent-colors";
import { variantImages, type Product } from "../types";
import { useVariantSelection } from "./color-selection";

export function ProductGallery({ product }: { product: Product }) {
  const { locale, dict } = useI18n();
  const { variant } = useVariantSelection(product);
  // Only the selected colour's photos (or the shared photos as a fallback).
  const images = variantImages(product, variant);
  const [picked, setPicked] = useState({ variantId: variant.id, index: 0 });
  // A colour change starts again at that colour's main photo.
  const index = picked.variantId === variant.id ? Math.min(picked.index, Math.max(0, images.length - 1)) : 0;
  const setIndex = (next: number) => setPicked({ variantId: variant.id, index: next });
  const image = images[index];
  // Device photography is square and shown full-frame, in a square frame;
  // fragrance bottles keep the 4:5 beige stage with their family's glow.
  const square = Boolean(images[0]?.fullFrame);
  const glow = product.type === "refill" && product.scentFamily ? scentHex[product.scentFamily] : undefined;

  return (
    <div
      className="pdp-gallery space-y-3"
      data-thumbs={images.length > 1 ? "" : undefined}
      data-square={square ? "" : undefined}
      aria-label={dict.product.gallery}
      role="group"
    >
      <div className="relative overflow-hidden rounded-[2rem] border border-ink/10 bg-beige">
        {/* Only the first image is the shared element morphing from the card. */}
        <ViewTransition name={`product-${product.slug}`} share="product-morph" default="none">
          {/* The photo being shown, for tests and debugging; stable during the fade. */}
          <div className={cn("relative", square ? "aspect-square" : "aspect-[4/5]")} data-testid="gallery-main" data-src={image?.src ?? ""}>
            <AnimatePresence initial={false} mode="popLayout">
              <m.div
                key={image?.src ?? `empty-${variant.id}`}
                initial={{ opacity: 0, scale: 1.02 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                className="absolute inset-0"
              >
                <ProductVisual
                  src={image?.src}
                  variants={image?.variants}
                  alt={image?.alt[locale] ?? product.name[locale]}
                  pendingLabel={dict.common.photoComingSoon}
                  sizes="(min-width: 1024px) 55vw, 100vw"
                  priority={index === 0}
                  fullFrame={image?.fullFrame}
                  glow={glow}
                  className="h-full w-full"
                />
              </m.div>
            </AnimatePresence>
          </div>
        </ViewTransition>
      </div>

      {images.length > 1 && (
      <div className="grid grid-cols-3 gap-3" data-testid="gallery-thumbs">
        {images.map((thumb, thumbIndex) => (
          <button
            key={`${variant.id}-${thumb.src}`}
            type="button"
            onClick={() => setIndex(thumbIndex)}
            aria-label={format(dict.product.showImage, { index: thumbIndex + 1 })}
            aria-current={thumbIndex === index}
            className={cn(
              "overflow-hidden rounded-2xl border bg-surface transition-[border-color,opacity] duration-300",
              thumbIndex === index ? "border-gold" : "border-ink/10 opacity-60 hover:opacity-100",
            )}
          >
            <ProductVisual
              src={thumb.src}
              variants={thumb.variants}
              alt=""
              pendingLabel={dict.common.photoComingSoon}
              sizes="20vw"
              fullFrame={thumb.fullFrame}
              className="aspect-square"
            />
          </button>
        ))}
      </div>
      )}
    </div>
  );
}
