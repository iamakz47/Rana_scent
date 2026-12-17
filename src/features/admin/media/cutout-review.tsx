"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { cn } from "@/lib/cn";
import { useAdminI18n } from "@/features/admin/i18n/client";
import { ActionMessage, idle, type ActionResult } from "@/features/admin/ui/form";
import { adminButton, Badge } from "@/features/admin/ui/primitives";
import { chooseCutout } from "./actions";

// Asks the server to make (or remake) a photo's transparent cut-out. The
// original upload is never changed; the result waits for review.
export async function requestCutout(id: string): Promise<boolean> {
  try {
    const res = await fetch("/api/admin/media/cutout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    return res.ok && ((await res.json()) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

export type CutoutState = { cutoutUrl: string | null; useCutout: boolean };

// Original and cleaned photo side by side on the beige product stage, the
// way the storefront shows each one. "Actual size" shows every pixel, with
// both sides scrolling together so the same detail lines up.
function ReviewDialog({
  id,
  originalUrl,
  cutoutUrl,
  useCutout,
  alt,
  open,
  onClose,
}: {
  id: string;
  originalUrl: string;
  cutoutUrl: string;
  useCutout: boolean;
  alt: string;
  open: boolean;
  onClose: () => void;
}) {
  const { locale, t } = useAdminI18n();
  const c = t.media.cutout;
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const panes = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  const [actual, setActual] = useState(false);
  const [state, setState] = useState<ActionResult>(idle);
  const [saving, startSaving] = useTransition();

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const sync = (from: number) => {
    const a = panes[from].current, b = panes[1 - from].current;
    if (a && b && (b.scrollTop !== a.scrollTop || b.scrollLeft !== a.scrollLeft)) {
      b.scrollTop = a.scrollTop;
      b.scrollLeft = a.scrollLeft;
    }
  };

  const choose = (use: boolean) =>
    startSaving(async () => {
      const result = await chooseCutout({ locale, id, use });
      setState(result);
      if (result.status === "ok") {
        router.refresh();
        onClose();
      }
    });

  const sides = [
    { label: c.original, src: originalUrl, blend: true },
    { label: c.cleaned, src: cutoutUrl, blend: false },
  ];

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby={`cutout-title-${id}`}
      className="m-auto w-[min(1100px,96vw)] max-w-none rounded-2xl bg-canvas p-0 text-ink shadow-2xl backdrop:bg-ink/50"
    >
      <div className="flex flex-col gap-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-2xl">
            <h2 id={`cutout-title-${id}`} className="font-display text-step-1">
              {c.reviewTitle}
            </h2>
            <p className="mt-1 text-step--1 text-ink-soft">{c.reviewBody}</p>
          </div>
          <div className="flex gap-2">
            <button type="button" className={adminButton("outline", "sm")} onClick={() => setActual((v) => !v)} aria-pressed={actual}>
              {actual ? c.fit : c.actualSize}
            </button>
            <button type="button" className={adminButton("ghost", "sm")} onClick={onClose}>
              {c.close}
            </button>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {sides.map((side, i) => (
            <figure key={side.label} className="min-w-0">
              <figcaption className="mb-1.5 text-[0.8rem] font-medium text-ink-soft">{side.label}</figcaption>
              <div
                ref={panes[i]}
                onScroll={() => sync(i)}
                className={cn("relative rounded-xl bg-beige", actual ? "h-[60vh] overflow-auto" : "aspect-square overflow-hidden")}
                tabIndex={0}
              >
                {/* Admin review loads the full-size files directly. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={side.src}
                  alt={`${alt} (${side.label})`}
                  className={cn(
                    actual ? "max-w-none" : "h-full w-full object-contain p-[7%]",
                    side.blend && "mix-blend-multiply",
                  )}
                />
              </div>
            </figure>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-ink/8 pt-4">
          <button type="button" className={adminButton("primary")} disabled={saving || useCutout} onClick={() => choose(true)}>
            {c.useCleaned}
          </button>
          <button type="button" className={adminButton("outline")} disabled={saving || !useCutout} onClick={() => choose(false)}>
            {c.keepOriginal}
          </button>
          <ActionMessage state={state} />
        </div>
      </div>
    </dialog>
  );
}

// Per-photo background cleanup controls for the media library card.
export function CutoutControls({
  id,
  originalUrl,
  alt,
  cutout,
}: {
  id: string;
  originalUrl: string;
  alt: string;
  cutout: CutoutState;
}) {
  const { t } = useAdminI18n();
  const c = t.media.cutout;
  const router = useRouter();
  const [working, startWork] = useTransition();
  const [failed, setFailed] = useState(false);
  const [reviewing, setReviewing] = useState(false);

  const clean = () =>
    startWork(async () => {
      setFailed(false);
      const ok = await requestCutout(id);
      if (!ok) {
        setFailed(true);
        return;
      }
      router.refresh();
      setReviewing(true);
    });

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="cutout-controls">
      {cutout.cutoutUrl ? (
        <Badge tone={cutout.useCutout ? "success" : "warning"}>{cutout.useCutout ? c.shownCleaned : c.toReview}</Badge>
      ) : null}
      {cutout.cutoutUrl ? (
        <button type="button" className={adminButton("outline", "sm")} onClick={() => setReviewing(true)} disabled={working}>
          {c.review}
        </button>
      ) : null}
      <button type="button" className={adminButton("ghost", "sm")} onClick={clean} disabled={working} aria-busy={working}>
        {working ? c.cleaning : cutout.cutoutUrl ? c.redo : c.clean}
      </button>
      {failed ? <ActionMessage state={{ status: "error", message: c.failed }} /> : null}
      {cutout.cutoutUrl ? (
        <ReviewDialog
          id={id}
          originalUrl={originalUrl}
          cutoutUrl={cutout.cutoutUrl}
          useCutout={cutout.useCutout}
          alt={alt}
          open={reviewing}
          onClose={() => setReviewing(false)}
        />
      ) : null}
    </div>
  );
}
