"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/cn";
import { useAdminI18n } from "@/features/admin/i18n/client";
import { adminButton } from "@/features/admin/ui/primitives";
import type { PickerAsset } from "./media-picker";

const fmt = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));

function SearchIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" strokeLinecap="round" />
    </svg>
  );
}

function ZoomIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5M11 8v6M8 11h6" strokeLinecap="round" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.6">
      <path d="m5 12.5 4.5 4.5L19 7.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// The large "choose from library" window shared by every photo picker:
// big thumbnails with names, search (Arabic or English description, or file
// name), single or multiple selection numbered in click order, and a large
// preview with previous/next. Nothing changes until "Use selected"; Cancel,
// Escape or the backdrop keep the previous selection. Rendered as a native
// modal <dialog> (focus stays inside, Escape closes) — it may sit inside a
// <form>, so every button is type="button" and Enter never submits.
export function LibraryDialog({
  open,
  onClose,
  library,
  selected,
  multiple = true,
  onConfirm,
  title,
}: {
  open: boolean;
  onClose: () => void;
  library: PickerAsset[];
  selected: string[];
  multiple?: boolean;
  onConfirm: (ids: string[]) => void;
  title?: string;
}) {
  const { locale, t } = useAdminI18n();
  const c = t.picker;
  const dialog = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [draft, setDraft] = useState<string[]>(selected);
  const [query, setQuery] = useState("");
  const [previewId, setPreviewId] = useState<string | null>(null);

  // Open/close the native dialog with the `open` prop; each opening starts
  // from the picker's current selection.
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) {
      setDraft(selected);
      setQuery("");
      setPreviewId(null);
      node.showModal();
      requestAnimationFrame(() => searchRef.current?.focus());
    } else if (!open && node.open) {
      node.close();
    }
    // `selected` is read only when opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const filtered = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return library;
    return library.filter((asset) => {
      const haystack = asset.search ?? `${asset.name ?? ""} ${asset.alt}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
  }, [library, query]);

  const toggle = (id: string) =>
    setDraft((current) => {
      if (current.includes(id)) return current.filter((value) => value !== id);
      return multiple ? [...current, id] : [id];
    });

  const previewIndex = previewId ? filtered.findIndex((a) => a.id === previewId) : -1;
  const preview = previewIndex >= 0 ? filtered[previewIndex] : null;
  const step = (delta: number) => {
    if (previewIndex < 0 || !filtered.length) return;
    setPreviewId(filtered[(previewIndex + delta + filtered.length) % filtered.length].id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    // Inside a product form: Enter in the search box must not submit it.
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
    if (!preview) return;
    if (event.key === "Escape") {
      // First Escape leaves the preview, the next closes the window.
      event.preventDefault();
      setPreviewId(null);
      return;
    }
    const forward = locale === "ar" ? "ArrowLeft" : "ArrowRight";
    const backward = locale === "ar" ? "ArrowRight" : "ArrowLeft";
    if (event.key === forward) step(1);
    if (event.key === backward) step(-1);
  };

  const name = (asset: PickerAsset) => asset.name || asset.alt;
  const changed = draft.length !== selected.length || draft.some((id, i) => id !== selected[i]);
  const confirmLabel = !multiple
    ? c.confirmOne
    : draft.length === 0
      ? c.confirmNone
      : fmt(c.confirmMany, { n: draft.length });

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => {
        if (preview) {
          event.preventDefault();
          setPreviewId(null);
        }
      }}
      onKeyDown={onKeyDown}
      onClick={(event) => {
        // A click on the backdrop (the dialog element itself) closes.
        if (event.target === dialog.current) onClose();
      }}
      className={cn(
        "m-auto max-h-none max-w-none overflow-hidden bg-canvas p-0 text-ink shadow-2xl backdrop:bg-ink/45 backdrop:backdrop-blur-[2px]",
        "h-dvh w-screen sm:h-[min(92dvh,60rem)] sm:w-[min(78rem,calc(100vw-2.5rem))] sm:rounded-2xl sm:border sm:border-ink/10",
      )}
      data-testid="library-dialog"
    >
      {open ? (
        <div className="flex h-full flex-col">
          {/* Header: title, search, count */}
          <div className="border-b border-ink/10 px-4 pb-3 pt-4 sm:px-6">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 id={titleId} className="text-step-1 font-medium">
                  {title ?? (multiple ? c.title : c.titleSingle)}
                </h2>
                <p className="mt-0.5 text-[0.8rem] text-ink-soft">{c.hint}</p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={c.close}
                className="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-xl hover:bg-ink/5"
              >
                ×
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label className="relative min-w-0 flex-1 basis-60">
                <span className="sr-only">{c.searchLabel}</span>
                <span className="pointer-events-none absolute inset-y-0 start-3 flex items-center text-ink-soft">
                  <SearchIcon />
                </span>
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={c.search}
                  className="min-h-11 w-full rounded-xl border border-ink/15 bg-surface ps-9 pe-3 text-step--1 outline-none focus:border-gold-deep focus:ring-2 focus:ring-gold/30"
                />
              </label>
              <p className="text-step--1 text-ink-soft" aria-live="polite">
                {fmt(c.shown, { n: filtered.length, total: library.length })}
              </p>
            </div>
          </div>

          {/* Body: grid, or the large preview */}
          <div className="min-h-0 flex-1 overflow-y-auto bg-surface/40 px-4 py-4 sm:px-6">
            {preview ? (
              <div className="flex h-full min-h-[22rem] flex-col gap-4 lg:flex-row" data-testid="library-preview">
                <div className="relative flex min-h-0 flex-1 items-center justify-center rounded-2xl bg-beige p-3">
                  {/* Admin preview loads the original file. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={preview.url} alt={preview.alt} className="max-h-[min(66dvh,44rem)] w-auto max-w-full object-contain" />
                  <button
                    type="button"
                    onClick={() => step(-1)}
                    aria-label={c.previous}
                    className="absolute start-2 top-1/2 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-canvas/90 text-xl shadow hover:bg-canvas rtl:-scale-x-100"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    onClick={() => step(1)}
                    aria-label={c.next}
                    className="absolute end-2 top-1/2 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-canvas/90 text-xl shadow hover:bg-canvas rtl:-scale-x-100"
                  >
                    ›
                  </button>
                </div>
                <div className="flex shrink-0 flex-col gap-3 lg:w-72">
                  <p className="break-words text-step-0 font-medium" dir="auto">
                    {name(preview)}
                  </p>
                  {preview.width && preview.height ? (
                    <p className="text-step--1 text-ink-soft" dir="ltr">
                      {fmt(c.size, { w: preview.width, h: preview.height })}
                    </p>
                  ) : null}
                  {draft.includes(preview.id) ? (
                    <p className="inline-flex w-fit items-center gap-1 rounded-full bg-ink px-2.5 py-1 text-[0.75rem] text-canvas">
                      <CheckIcon />
                      {multiple ? fmt(c.orderBadge, { n: draft.indexOf(preview.id) + 1 }) : c.selectedBadge}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => toggle(preview.id)}
                    aria-pressed={draft.includes(preview.id)}
                    className={adminButton(draft.includes(preview.id) ? "outline" : "primary")}
                  >
                    {draft.includes(preview.id) ? c.unselect : c.select}
                  </button>
                  <button type="button" onClick={() => setPreviewId(null)} className={adminButton("ghost")}>
                    {c.backToGrid}
                  </button>
                </div>
              </div>
            ) : library.length === 0 ? (
              <p className="py-16 text-center text-step--1 text-ink-soft">{t.media.emptyBody}</p>
            ) : filtered.length === 0 ? (
              <p className="py-16 text-center text-step--1 text-ink-soft">{fmt(c.noResults, { q: query.trim() })}</p>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6" data-testid="library-grid">
                {filtered.map((asset) => {
                  const order = draft.indexOf(asset.id);
                  const isSelected = order >= 0;
                  return (
                    <li key={asset.id} className="relative min-w-0" data-testid="library-item">
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => toggle(asset.id)}
                        className={cn(
                          "group block w-full rounded-xl border bg-canvas p-1.5 text-start transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-deep",
                          isSelected ? "border-gold-deep ring-2 ring-gold-deep" : "border-ink/10 hover:border-gold/60",
                        )}
                      >
                        <span className="relative block overflow-hidden rounded-lg bg-beige">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={asset.thumb ?? asset.url}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className={cn("aspect-square w-full object-contain transition", isSelected && "opacity-85")}
                          />
                          {isSelected ? <span aria-hidden className="absolute inset-0 bg-ink/10" /> : null}
                        </span>
                        <span className="mt-1.5 line-clamp-2 min-h-[2.4em] px-0.5 text-[0.8rem] leading-tight text-ink" dir="auto">
                          {name(asset)}
                        </span>
                        <span className="sr-only">{isSelected ? c.selectedBadge : ""}</span>
                        {isSelected ? (
                          <span
                            aria-hidden
                            className="absolute start-3 top-3 inline-flex h-7 min-w-7 items-center justify-center gap-0.5 rounded-full bg-ink px-1.5 text-[0.75rem] font-medium text-canvas shadow"
                          >
                            <CheckIcon />
                            {multiple ? order + 1 : null}
                          </span>
                        ) : (
                          <span
                            aria-hidden
                            className="absolute start-3 top-3 size-7 rounded-full border-2 border-canvas bg-ink/15 opacity-0 shadow transition group-hover:opacity-100"
                          />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewId(asset.id)}
                        aria-label={fmt(c.previewOf, { name: name(asset) })}
                        title={c.preview}
                        className="absolute end-3 top-3 inline-flex size-9 items-center justify-center rounded-full bg-canvas/90 text-ink shadow hover:bg-canvas"
                      >
                        <ZoomIcon />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Footer: selection summary and actions */}
          <div className="flex flex-wrap items-center gap-3 border-t border-ink/10 bg-canvas px-4 py-3 sm:px-6">
            <p className="text-step--1 font-medium" aria-live="polite" data-testid="library-count">
              {fmt(c.selectedCount, { n: draft.length })}
            </p>
            {draft.length ? (
              <button type="button" onClick={() => setDraft([])} className={cn(adminButton("ghost", "sm"), "px-2")}>
                {c.clear}
              </button>
            ) : null}
            <div className="ms-auto flex gap-2">
              <button type="button" onClick={onClose} className={adminButton("ghost")}>
                {c.cancel}
              </button>
              <button
                type="button"
                disabled={!changed || (!multiple && draft.length === 0)}
                onClick={() => {
                  onConfirm(draft);
                  onClose();
                }}
                className={adminButton("primary")}
              >
                {confirmLabel}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
