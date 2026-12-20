"use client";

import { useRef, useState, useTransition } from "react";
import { cn } from "@/lib/cn";
import { useAdminI18n } from "@/features/admin/i18n/client";
import { uploadOne } from "@/features/admin/media/media-library";
import { imageTypes } from "@/features/admin/media/validation";
import type { PickerAsset } from "@/features/admin/media/media-picker";
import { LibraryDialog } from "@/features/admin/media/library-dialog";
import { adminButton } from "@/features/admin/ui/primitives";

const accept = Object.keys(imageTypes).join(",");

// An ordered list of photos (the first is the main photo) with upload,
// choose-from-library, reorder and remove. Controlled by the editor.
export function PhotoPicker({
  value,
  onChange,
  library,
  onUploaded,
  label,
  testId,
  single = false,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  library: PickerAsset[];
  onUploaded: (asset: PickerAsset) => void;
  label: string;
  testId?: string;
  // One photo only (e.g. an offer's cover): the library window selects one.
  single?: boolean;
}) {
  const { locale, t } = useAdminI18n();
  const c = t.p6;
  const input = useRef<HTMLInputElement>(null);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState("");
  const [uploading, startUpload] = useTransition();
  const byId = new Map(library.map((asset) => [asset.id, asset]));
  const shown = value.filter((id) => byId.has(id));

  const move = (index: number, delta: number) => {
    const next = [...shown];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  const upload = (files: FileList | null) => {
    if (!files?.length) return;
    setError("");
    startUpload(async () => {
      const added: string[] = [];
      for (const file of Array.from(files)) {
        const result = await uploadOne(file, "products", locale);
        if (result.status === "ok" && result.asset) {
          onUploaded(result.asset);
          added.push(result.asset.id);
        } else if (result.message) {
          setError(result.message);
        }
      }
      if (added.length) onChange([...shown, ...added]);
      if (input.current) input.current.value = "";
    });
  };

  return (
    <div className="min-w-0" data-testid={testId}>
      {shown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-ink/15 px-4 py-5 text-center text-step--1 text-ink-soft">{t.products.noImages}</p>
      ) : (
        <ol className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2" aria-label={label}>
          {shown.map((id, index) => {
            const asset = byId.get(id)!;
            return (
              <li key={id} className="relative rounded-xl border border-ink/10 bg-canvas p-1">
                {/* Admin thumbnails load the original file directly. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={asset.thumb ?? asset.url} alt={asset.alt} loading="lazy" decoding="async" className="aspect-square w-full rounded-lg bg-beige object-contain" />
                <span className="mt-1 block truncate px-0.5 text-[0.72rem] text-ink-soft" dir="auto" title={asset.name ?? asset.alt}>
                  {asset.name ?? asset.alt}
                </span>
                {index === 0 ? (
                  <span className="absolute start-1.5 top-1.5 rounded-full bg-ink px-2 py-0.5 text-[0.62rem] text-canvas">{c.mainPhoto}</span>
                ) : null}
                <div className="mt-1 flex items-center justify-between">
                  <span className="flex">
                    <button type="button" className={cn(adminButton("ghost", "sm"), "px-2 rtl:-scale-x-100")} onClick={() => move(index, -1)} disabled={index === 0} aria-label={t.common.moveUp}>
                      ‹
                    </button>
                    <button
                      type="button"
                      className={cn(adminButton("ghost", "sm"), "px-2 rtl:-scale-x-100")}
                      onClick={() => move(index, 1)}
                      disabled={index === shown.length - 1}
                      aria-label={t.common.moveDown}
                    >
                      ›
                    </button>
                  </span>
                  <button type="button" className={cn(adminButton("ghost", "sm"), "px-2")} onClick={() => onChange(shown.filter((x) => x !== id))} aria-label={`${t.common.remove} ${index + 1}`}>
                    ×
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        <label className={cn(adminButton("outline", "sm"), "cursor-pointer", uploading && "pointer-events-none opacity-60")}>
          <input ref={input} type="file" accept={accept} multiple className="sr-only" onChange={(e) => upload(e.target.files)} />
          {uploading ? c.uploading : c.uploadPhotos}
        </label>
        <button type="button" className={adminButton("outline", "sm")} aria-haspopup="dialog" onClick={() => setBrowsing(true)}>
          {c.chooseFromLibrary}
        </button>
      </div>
      {error ? <p className="mt-2 text-step--1 text-[#86352b]">{error}</p> : null}

      <LibraryDialog
        open={browsing}
        onClose={() => setBrowsing(false)}
        library={library}
        selected={shown}
        multiple={!single}
        onConfirm={onChange}
        title={`${c.chooseFromLibrary} · ${label}`}
      />
    </div>
  );
}
