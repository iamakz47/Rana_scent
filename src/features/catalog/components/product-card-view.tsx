import Link from "next/link";
import { ViewTransition } from "react";
import { ProductVisual } from "@/components/brand/product-visual";
import { GOLD_HEX, scentHex } from "@/components/brand/scent-colors";
import { Availability } from "@/components/ui/availability";
import { Price } from "@/components/ui/price";
import { toCartLine } from "@/features/cart/to-cart-line";
import { WishlistButton } from "@/features/wishlist/wishlist-button";
import type { Dictionary } from "@/i18n/dictionaries";
import { localePath, type Locale } from "@/i18n/config";
import { cn } from "@/lib/cn";
import { formatMl } from "../product-details";
import { lowestPrice, productStock, variantImages, type Product, type ProductVariant } from "../types";
import { QuickAdd } from "./quick-add";
import { BagIcon } from "@/components/ui/icons";

export type CardProps = {
  product: Product;
  locale: Locale;
  dict: Pick<Dictionary, "common" | "product" | "families">;
  size?: "default" | "feature";
  // Only one card per product per page may carry the shared-element name.
  morph?: boolean;
  priority?: boolean;
};

// Card markup shared by the server card and the colour-switching client card.
// With `color` set, the card shows that colour's photo, price and stock, and
// opens the product page on that colour.
export function ProductCardView({
  product,
  locale,
  dict,
  size = "default",
  morph = true,
  priority = false,
  color,
  swatches,
}: CardProps & { color?: ProductVariant; swatches?: React.ReactNode }) {
  const firstAvailable = color ?? product.variants.find((variant) => variant.stock > 0) ?? product.variants[0];
  const stock = color ? color.stock : productStock(product);
  const multiplePrices = !color && new Set(product.variants.map((v) => v.priceFils)).size > 1;
  const accent = product.scentFamily ? scentHex[product.scentFamily] : GOLD_HEX;
  // A fragrance bottle's size, shown only when the card points at one size
  // (a colour, or every variant sharing the same size); several sizes are
  // chosen on the product page instead.
  const distinctSizes = new Set(product.variants.map((v) => v.sizeMl));
  const sizeMl = product.type === "refill" ? color?.sizeMl ?? (distinctSizes.size === 1 ? [...distinctSizes][0] : undefined) : undefined;
  const href = localePath(locale, `/products/${product.slug}`) + (color ? `?color=${encodeURIComponent(color.sku)}` : "");
  const image = variantImages(product, color)[0];

  return (
    <article
      className="group/card relative flex h-full flex-col"
      style={{ "--accent": accent } as React.CSSProperties}
    >
      {/* The title link below is the accessible link; this image link is a
          duplicate pointer target, hidden from assistive tech and tab order. */}
      <Link
        href={href}
        transitionTypes={["nav-forward"]}
        tabIndex={-1}
        aria-hidden
        className="relative block overflow-hidden rounded-[1.75rem] border border-ink/10 bg-beige transition-[border-color,box-shadow] duration-700 ease-[var(--ease-out-expo)] group-hover/card:border-[color-mix(in_oklab,var(--accent)_45%,transparent)] group-hover/card:shadow-[0_28px_60px_-34px_rgba(53,42,36,0.45)]"
      >
        <ViewTransition name={morph ? `product-${product.slug}` : undefined} share="product-morph" default="none">
          <ProductVisual
            src={image?.src}
            variants={image?.variants}
            alt={image?.alt[locale] ?? product.name[locale]}
            pendingLabel={dict.common.photoComingSoon}
            priority={priority}
            glow={product.type === "refill" && product.scentFamily ? accent : undefined}
            fullFrame={image?.fullFrame}
            sizes="(min-width: 1536px) 25vw, (min-width: 1024px) 33vw, 50vw"
            // Square for every product type, so mixed grids line up: a
            // full-frame (square) device photo fills it exactly, and a bottle
            // sits on the beige stage. Full-frame photos zoom in place on
            // hover (a lift would bare the card's edge beneath them).
            className={cn(
              "aspect-square transition-transform duration-[900ms] ease-[var(--ease-out-expo)] motion-reduce:transform-none",
              image?.fullFrame ? "group-hover/card:scale-[1.04]" : "group-hover/card:-translate-y-2 group-hover/card:scale-[1.03]",
            )}
          />
        </ViewTransition>
        <span className="absolute start-4 top-4 flex gap-1.5">
          {product.isNew && (
            <span className="rounded-full bg-gold px-2.5 py-1 text-[0.65rem] font-semibold text-ink">
              {dict.product.new}
            </span>
          )}
          {product.isSample && (
            <span className="rounded-full border border-ink/12 bg-canvas/85 px-2.5 py-1 text-[0.65rem] text-ink-soft backdrop-blur-sm">
              {dict.common.sampleBadge}
            </span>
          )}
        </span>
      </Link>

      <div className="absolute end-3 top-3 z-10">
        <WishlistButton slug={product.slug} />
      </div>

      <div className="flex flex-1 items-start justify-between gap-3 px-1 pt-4">
        <div className="min-w-0">
          {product.scentFamily || sizeMl ? (
            <p className="mb-1 flex items-center gap-2 text-step--1 text-ink-soft">
              {product.scentFamily && <span aria-hidden className="h-px w-5" style={{ background: accent }} />}
              {product.scentFamily && dict.families[product.scentFamily]}
              {product.scentFamily && sizeMl ? <span aria-hidden>·</span> : null}
              {sizeMl ? formatMl(sizeMl, locale) : null}
            </p>
          ) : (
            // An empty line of the same height, so names and prices line up
            // across a mixed row of fragrances and devices.
            <p aria-hidden className="mb-1 text-step--1">&nbsp;</p>
          )}
          <h3 className={cn("font-display leading-tight text-ink", size === "feature" ? "text-step-3" : "text-step-2")}>
            <Link href={href} transitionTypes={["nav-forward"]} className="after:absolute after:inset-0 after:rounded-[1.75rem] after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-4 focus-visible:after:outline-gold-deep">
              {product.name[locale]}
            </Link>
          </h3>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            <Price
              fils={multiplePrices ? lowestPrice(product) : firstAvailable.priceFils}
              compareAtFils={multiplePrices ? undefined : firstAvailable.compareAtFils}
              locale={locale}
              prefix={multiplePrices ? dict.common.from : undefined}
            />
            <Availability
              stock={stock}
              labels={{ inStock: dict.product.inStock, lowStock: dict.product.lowStock, outOfStock: dict.product.outOfStock }}
            />
          </div>
          {swatches}
        </div>
        {product.freeFragrances ? (
          // Free fragrances are chosen on the product page before adding.
          <Link
            href={href}
            aria-label={`${dict.product.chooseFragrances}: ${product.name[locale]}`}
            className="relative z-10 inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-gold text-ink shadow-lg transition-transform duration-300 hover:scale-105"
          >
            <BagIcon size={20} />
          </Link>
        ) : (
          <QuickAdd
            line={toCartLine(product, firstAvailable)}
            disabled={firstAvailable.stock <= 0}
            className="relative z-10 shrink-0"
          />
        )}
      </div>
    </article>
  );
}
