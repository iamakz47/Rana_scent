"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ProductVisual } from "@/components/brand/product-visual";
import { GOLD_HEX, scentHex } from "@/components/brand/scent-colors";
import { ChevronIcon, PauseIcon, PlayIcon } from "@/components/ui/icons";
import { formatMl } from "@/features/catalog/product-details";
import type { Product } from "@/features/catalog/types";
import { useI18n } from "@/i18n/client";
import { localePath } from "@/i18n/config";
import { format } from "@/i18n/format";
import { formatKWD } from "@/lib/money";
import { cn } from "@/lib/cn";

type Refill = Pick<Product, "id" | "slug" | "name" | "tagline" | "scentFamily" | "notes"> & {
  priceFils: number;
  image?: string;
  // The bottle size, only when every size of this fragrance is the same one.
  sizeMl?: number;
};

const noteKeys = ["top", "heart", "base"] as const;

const AUTOPLAY_MS = 1500;

// A light, boutique-style carousel. Every card already shows its name,
// price, family and notes — nothing is locked behind hover or a separate
// panel. Desktop gets arrow controls; touch gets native swipe and
// scroll-snap (scroll-snap-stop: always, so one swipe lands on exactly one
// card; spacing is margin, not flex gap, which some WebKit versions miscount
// as snap-point geometry), with a dot trail below the shelf. A JS backstop
// re-centres the nearest card once scrolling settles, since some WebKit
// builds don't finish their own snap correction after a short, slow flick.
// Autoplays every 1.5s, looping first↔last, with the same pause rules
// (hover, focus, touch, off-screen, background tab, reduced motion) as the
// homepage hero.
export function ScentLibrary({ refills }: { refills: Refill[] }) {
  const { locale, dict } = useI18n();
  const [activeId, setActiveId] = useState(refills[0]?.id);
  const active = refills.find((refill) => refill.id === activeId) ?? refills[0];

  const sectionRef = useRef<HTMLElement>(null);
  const trackRef = useRef<HTMLUListElement>(null);
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  const [edge, setEdge] = useState({ start: true, end: refills.length <= 1 });

  const [userPaused, setUserPaused] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const resumeTimer = useRef<number | undefined>(undefined);

  const playing = refills.length > 1 && !reducedMotion && !userPaused && !interacting && !hidden;

  // Reduced motion: no autoplay at all.
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  // Pause while the tab is hidden or the carousel is scrolled out of view.
  useEffect(() => {
    const root = sectionRef.current;
    if (!root) return;
    let offscreen = false;
    let tabHidden = document.hidden;
    const sync = () => setHidden(offscreen || tabHidden);
    const observer = new IntersectionObserver(([entry]) => {
      offscreen = !entry.isIntersecting;
      sync();
    });
    observer.observe(root);
    const onVisibility = () => {
      tabHidden = document.hidden;
      sync();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => () => window.clearTimeout(resumeTimer.current), []);

  // Tracks the leading card that's substantially on-shelf (reading order, so
  // it works the same in RTL), so the active state follows free
  // swiping/scrolling too, not only hover and the arrows. "Centre-most" would
  // pick an arbitrary card on desktop, where several sit in the frame at once.
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    let frame = 0;
    let settle: number | undefined;

    const update = () => {
      const trackRect = track.getBoundingClientRect();
      const trackCenter = trackRect.left + trackRect.width / 2;
      let bestId: string | undefined;
      let nearestId: string | undefined;
      let nearestOffset = Infinity;
      for (const refill of refills) {
        const el = itemRefs.current.get(refill.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        const visible = Math.min(rect.right, trackRect.right) - Math.max(rect.left, trackRect.left);
        if (!bestId && visible / rect.width >= 0.6) bestId = refill.id;
        const offset = Math.abs(rect.left + rect.width / 2 - trackCenter);
        if (offset < nearestOffset) {
          nearestOffset = offset;
          nearestId = refill.id;
        }
      }
      if (bestId) setActiveId(bestId);
      setEdge({
        start: track.scrollLeft <= 1,
        end: track.scrollLeft + track.clientWidth >= track.scrollWidth - 1,
      });
      return { nearestId, nearestOffset };
    };

    // Some WebKit builds don't finish the scroll-snap correction after a
    // short, slow flick, leaving a card straddling two snap points. Once
    // scrolling has fully settled, nudge it the rest of the way there if
    // it isn't centred — unless a finger is still down, mid-gesture.
    const settleCheck = () => {
      if (touchStart.current) return;
      const { nearestId, nearestOffset } = update();
      if (nearestId && nearestOffset > 2) {
        itemRefs.current.get(nearestId)?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
      }
    };

    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
      window.clearTimeout(settle);
      settle = window.setTimeout(settleCheck, 150);
    };
    update();
    track.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
      track.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [refills]);

  const scrollToId = useCallback((id: string) => {
    itemRefs.current.get(id)?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, []);

  const step = (direction: 1 | -1) => {
    const ids = refills.map((refill) => refill.id);
    const currentIndex = Math.max(ids.indexOf(active?.id ?? ids[0]), 0);
    const nextIndex = Math.min(Math.max(currentIndex + direction, 0), ids.length - 1);
    scrollToId(ids[nextIndex]);
  };

  // One timer per active card; it restarts whenever the active card or play
  // state changes, and loops smoothly from the last card back to the first.
  useEffect(() => {
    if (!playing || !active) return;
    const timer = window.setTimeout(() => {
      const ids = refills.map((refill) => refill.id);
      const currentIndex = Math.max(ids.indexOf(active.id), 0);
      scrollToId(ids[(currentIndex + 1) % ids.length]);
    }, AUTOPLAY_MS);
    return () => window.clearTimeout(timer);
  }, [playing, active, refills, scrollToId]);

  if (!active) return null;

  return (
    <section
      ref={sectionRef}
      id="scent-library"
      aria-labelledby="scent-library-title"
      className="relative isolate scroll-mt-24 overflow-hidden bg-gradient-to-b from-surface to-canvas py-24 lg:py-32"
    >
      <div className="container-page relative">
        <div className="reveal max-w-xl">
          <h2 id="scent-library-title" className="font-display text-step-5 leading-[1] text-ink">
            {dict.home.libraryTitle}
          </h2>
          <p className="mt-5 max-w-md text-step-1 text-ink-soft">{dict.home.libraryBody}</p>
        </div>

        <div
          className="relative mt-14"
          onPointerEnter={(event) => event.pointerType === "mouse" && setInteracting(true)}
          onPointerLeave={(event) => event.pointerType === "mouse" && setInteracting(false)}
          onFocus={() => setInteracting(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setInteracting(false);
          }}
          onTouchStart={(event) => {
            window.clearTimeout(resumeTimer.current);
            setInteracting(true);
            touchStart.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
          }}
          onTouchEnd={() => {
            touchStart.current = null;
            // Resume shortly after the finger lifts, giving the snap settle time.
            resumeTimer.current = window.setTimeout(() => setInteracting(false), AUTOPLAY_MS);
          }}
        >
          {refills.length > 1 && (
            <>
              <NavButton
                label={dict.home.libraryPrevious}
                disabled={edge.start}
                onClick={() => step(-1)}
                className="start-0"
              >
                <ChevronIcon size={20} className="rotate-180 rtl:rotate-0" />
              </NavButton>
              <NavButton
                label={dict.home.libraryNext}
                disabled={edge.end}
                onClick={() => step(1)}
                className="end-0"
              >
                <ChevronIcon size={20} className="rtl:rotate-180" />
              </NavButton>
            </>
          )}

          <ul
            ref={trackRef}
            className="scrollbar-none -mx-4 flex snap-x snap-mandatory overflow-x-auto px-[calc(50vw-min(39vw,12rem))] pb-2 scroll-px-[calc(50vw-min(39vw,12rem))] sm:mx-0 sm:px-[calc(50%-9rem)] sm:scroll-px-[calc(50%-9rem)] lg:px-[calc(50%-11.5rem)] lg:scroll-px-[calc(50%-11.5rem)]"
          >
            {refills.map((refill) => {
              const isActive = refill.id === active.id;
              const color = refill.scentFamily ? scentHex[refill.scentFamily] : GOLD_HEX;
              return (
                <li
                  key={refill.id}
                  ref={(node) => {
                    if (node) itemRefs.current.set(refill.id, node);
                    else itemRefs.current.delete(refill.id);
                  }}
                  className="me-5 w-[min(78vw,24rem)] shrink-0 snap-center [scroll-snap-stop:always] last:me-0 sm:w-72 lg:me-6 lg:w-[23rem] lg:last:me-0"
                >
                  <Link
                    href={localePath(locale, `/products/${refill.slug}`)}
                    onPointerEnter={(event) => {
                      if (event.pointerType === "mouse") setActiveId(refill.id);
                    }}
                    onFocus={() => setActiveId(refill.id)}
                    data-active={isActive}
                    className="group/card relative flex h-full flex-col overflow-hidden rounded-[1.75rem] border border-ink/10 bg-surface transition-[transform,box-shadow,border-color] duration-500 ease-[var(--ease-out-expo)] hover:-translate-y-1.5 hover:shadow-[0_30px_60px_-34px_rgba(53,42,36,0.4)] data-[active=true]:-translate-y-1.5 data-[active=true]:shadow-[0_30px_60px_-34px_rgba(53,42,36,0.4)] motion-reduce:transform-none"
                    style={{ borderColor: isActive ? `color-mix(in oklab, ${color} 55%, transparent)` : undefined }}
                  >
                    <div
                      className="relative aspect-[4/5] overflow-hidden"
                      style={{ "--color-beige": `color-mix(in oklab, ${color} 18%, var(--color-canvas))` } as React.CSSProperties}
                    >
                      <ProductVisual
                        src={refill.image}
                        alt={refill.name[locale]}
                        pendingLabel={dict.common.photoComingSoon}
                        sizes="(min-width: 1024px) 23rem, 78vw"
                        className="h-full w-full"
                      />
                      <span
                        aria-hidden
                        className="absolute inset-x-6 top-4 h-1 rounded-full"
                        style={{ background: color }}
                      />
                    </div>

                    <span className="flex flex-1 flex-col gap-3 p-5">
                      {(refill.scentFamily || refill.sizeMl) && (
                        <span className="inline-flex items-center gap-2 text-step--1 font-medium text-ink-soft">
                          {refill.scentFamily && <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />}
                          {refill.scentFamily && dict.families[refill.scentFamily]}
                          {refill.scentFamily && refill.sizeMl ? <span aria-hidden>·</span> : null}
                          {refill.sizeMl ? formatMl(refill.sizeMl, locale) : null}
                        </span>
                      )}
                      <span className="font-display text-step-2 leading-tight text-ink">{refill.name[locale]}</span>
                      <span className="line-clamp-2 text-step--1 text-ink-soft">{refill.tagline[locale]}</span>

                      {refill.notes && (
                        <dl className="mt-auto grid grid-cols-3 gap-2 border-t border-ink/8 pt-3 text-[0.7rem] leading-tight">
                          {noteKeys.map((key) => (
                            <div key={key}>
                              <dt className="text-ink-soft uppercase tracking-wide">{dict.product[key]}</dt>
                              <dd className="mt-0.5 line-clamp-2 text-ink">{refill.notes![key][locale]}</dd>
                            </div>
                          ))}
                        </dl>
                      )}

                      <span className="flex items-center justify-between pt-1">
                        <span className="text-step-0 text-gold-deep tabular-nums">
                          {formatKWD(refill.priceFils, locale)}
                        </span>
                        <ChevronIcon
                          size={16}
                          className="text-ink-soft transition-transform duration-300 group-hover/card:translate-x-1 rtl:rotate-180 rtl:group-hover/card:-translate-x-1"
                        />
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>

        {refills.length > 1 && (
          <div className="mt-7 flex items-center justify-center gap-3">
            <div className="flex gap-2 lg:hidden">
              {refills.map((refill) => {
                const isActive = refill.id === active.id;
                const color = refill.scentFamily ? scentHex[refill.scentFamily] : GOLD_HEX;
                return (
                  <button
                    key={refill.id}
                    type="button"
                    onClick={() => scrollToId(refill.id)}
                    aria-label={format(dict.home.libraryGoTo, { name: refill.name[locale] })}
                    aria-current={isActive}
                    className="grid h-8 w-6 place-items-center"
                  >
                    <span
                      className={cn(
                        "block h-1.5 rounded-full transition-[width,background-color] duration-300 ease-[var(--ease-out-expo)]",
                        isActive ? "w-6" : "w-1.5 bg-ink/15",
                      )}
                      style={{ background: isActive ? color : undefined }}
                    />
                  </button>
                );
              })}
            </div>
            {!reducedMotion && (
              <button
                type="button"
                aria-label={userPaused ? dict.home.libraryPlay : dict.home.libraryPause}
                aria-pressed={userPaused}
                onClick={() => {
                  if (userPaused) setInteracting(false);
                  setUserPaused(!userPaused);
                }}
                className="grid size-9 shrink-0 place-items-center rounded-full border border-ink/10 text-ink-soft transition-colors hover:border-gold/60 hover:text-ink"
              >
                {userPaused ? <PlayIcon size={15} /> : <PauseIcon size={15} />}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function NavButton({
  label,
  onClick,
  disabled,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled: boolean;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "absolute top-1/2 z-10 hidden size-12 -translate-y-1/2 items-center justify-center rounded-full border border-ink/10 bg-canvas text-ink shadow-[0_18px_40px_-20px_rgba(53,42,36,0.45)] transition-[opacity,box-shadow] duration-300 hover:shadow-[0_22px_46px_-18px_rgba(53,42,36,0.55)] disabled:pointer-events-none disabled:opacity-0 lg:flex",
        className,
      )}
    >
      {children}
    </button>
  );
}
