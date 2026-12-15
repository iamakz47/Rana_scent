"use client";

import { useState } from "react";
import { AnimatePresence, m } from "motion/react";
import { Availability } from "@/components/ui/availability";
import { Button } from "@/components/ui/button";
import { CheckIcon } from "@/components/ui/icons";
import { Price } from "@/components/ui/price";
import { availableStock } from "@/features/cart/availability";
import { QuantityStepper } from "@/features/cart/quantity-stepper";
import { addToCart, setCartDrawerOpen, useCartLines } from "@/features/cart/store";
import { toCartLine } from "@/features/cart/to-cart-line";
import { WishlistButton } from "@/features/wishlist/wishlist-button";
import { useI18n } from "@/i18n/client";
import { cn } from "@/lib/cn";
import { formatMl } from "../product-details";
import { hasColorChoice, type FreeFragrance, type Product } from "../types";
import { Swatch, useVariantSelection } from "./color-selection";
import { DeliveryPerk } from "./delivery-perk";
import { FreeFragrancePicker, freeFragrancesHeading } from "./free-fragrance-picker";

export function PurchasePanel({ product, fragrances = [] }: { product: Product; fragrances?: FreeFragrance[] }) {
  const { locale, dict } = useI18n();
  const { variant, select } = useVariantSelection(product);
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  const colors = hasColorChoice(product);
  const cartLines = useCartLines();
  // Net of what the cart already holds of this exact variant (as its own
  // line or inside any bundle), so this selector never lets a customer add
  // more than is actually left once existing cart reservations are counted.
  const available = availableStock(variant.stock, cartLines, variant.id);
  const soldOut = available <= 0;
  const freeCount = product.freeFragrances;
  const [choices, setChoices] = useState<string[]>([]);
  const [showErrors, setShowErrors] = useState(false);
  const chosen = freeCount ? choices.slice(0, freeCount).filter((id) => fragrances.some((f) => f.id === id)) : [];
  const choicesComplete = !freeCount || chosen.length === freeCount;
  const maxQuantity = Math.max(1, Math.min(available, 20));
  const quantityToAdd = Math.min(quantity, maxQuantity);

  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Price
          fils={variant.priceFils}
          compareAtFils={variant.compareAtFils}
          locale={locale}
          className="text-step-3"
        />
        <Availability
          stock={variant.stock}
          labels={{ inStock: dict.product.inStock, lowStock: dict.product.lowStock, outOfStock: dict.product.outOfStock }}
        />
      </div>

      {colors ? (
        <fieldset className="min-w-0" data-testid="color-choice">
          <legend className="mb-3 text-step--1 text-ink-soft">
            {dict.product.colorsAvailable}: <span className="font-medium text-ink">{variant.label[locale]}</span>
          </legend>
          <div className="flex flex-wrap gap-2">
            {product.variants.map((item) => {
              const checked = item.id === variant.id;
              return (
                <label
                  key={item.id}
                  className={cn(
                    "relative inline-flex min-h-12 cursor-pointer items-center gap-2.5 rounded-full border px-4 transition-colors duration-300 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-gold-deep",
                    checked ? "border-gold bg-gold/8 text-gold-deep" : "border-ink/12 text-ink hover:border-ink/25",
                    item.stock <= 0 && "opacity-55",
                  )}
                >
                  <input
                    type="radio"
                    name={`variant-${product.id}`}
                    value={item.id}
                    checked={checked}
                    onChange={() => {
                      select(item.id);
                      setQuantity(1);
                    }}
                    className="sr-only"
                  />
                  <Swatch hex={item.colorHex ?? "#d9d2c5"} className={cn("size-6", checked && "ring-2 ring-gold ring-offset-2 ring-offset-canvas")} />
                  {item.label[locale]}
                  {item.stock <= 0 && <span className="text-step--1">({dict.product.colorUnavailable})</span>}
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : product.variants.length > 1 && (
        <fieldset className="min-w-0">
          <legend className="mb-3 text-step--1 text-ink-soft">{dict.product.option}</legend>
          <div className="flex flex-wrap gap-2">
            {product.variants.map((item) => {
              const checked = item.id === variant.id;
              return (
                <label
                  key={item.id}
                  className={cn(
                    "relative inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-full border px-5 transition-colors duration-300 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-gold-deep",
                    checked ? "border-gold text-gold-deep" : "border-ink/12 text-ink hover:border-ink/25",
                    item.stock <= 0 && "opacity-50",
                  )}
                >
                  <input
                    type="radio"
                    name={`variant-${product.id}`}
                    value={item.id}
                    checked={checked}
                    onChange={() => {
                      select(item.id);
                      setQuantity(1);
                    }}
                    className="sr-only"
                  />
                  {item.label[locale]}
                  {item.stock <= 0 && <span className="text-step--1">({dict.product.outOfStock})</span>}
                </label>
              );
            })}
          </div>
        </fieldset>
      )}

      {freeCount ? (
        <section aria-label={dict.product.freeFragrances} className="space-y-3">
          <p className="text-step--1 font-medium text-gold-deep">
            {freeFragrancesHeading(freeCount, dict.product)}
            {product.freeFragranceSizeMl ? ` (${formatMl(product.freeFragranceSizeMl, locale)})` : ""}
          </p>
          <FreeFragrancePicker
            count={freeCount}
            fragrances={fragrances}
            sizeMl={product.freeFragranceSizeMl}
            devices={quantityToAdd}
            value={choices}
            onChange={(ids) => {
              setChoices(ids);
              setShowErrors(false);
            }}
            showErrors={showErrors}
          />
        </section>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <QuantityStepper value={quantityToAdd} onChange={setQuantity} max={maxQuantity} />
        <Button
          size="lg"
          className="min-w-52 flex-1"
          disabled={soldOut || (Boolean(freeCount) && fragrances.length === 0)}
          onClick={() => {
            if (!choicesComplete) {
              setShowErrors(true);
              return;
            }
            const selected = chosen.map((id) => {
              const fragrance = fragrances.find((f) => f.id === id)!;
              return { id: fragrance.id, name: fragrance.name, sizeMl: product.freeFragranceSizeMl };
            });
            addToCart({ ...toCartLine(product, variant), ...(freeCount ? { fragrances: selected } : {}) }, quantityToAdd);
            setAdded(true);
            setCartDrawerOpen(true);
            window.setTimeout(() => setAdded(false), 1800);
          }}
        >
          <AnimatePresence mode="wait" initial={false}>
            <m.span
              key={soldOut ? "sold" : added ? "added" : "add"}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
              className="inline-flex items-center gap-2"
            >
              {soldOut ? (
                dict.product.outOfStock
              ) : added ? (
                <>
                  <CheckIcon size={18} /> {dict.product.added}
                </>
              ) : (
                dict.product.addToCart
              )}
            </m.span>
          </AnimatePresence>
        </Button>
        <WishlistButton slug={product.slug} className="size-13" />
      </div>

      <DeliveryPerk
        text={product.type === "diffuser" ? dict.product.deliveryDiffuser : dict.product.deliveryThreshold}
      />
    </div>
  );
}
