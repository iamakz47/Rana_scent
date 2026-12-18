"use server";

import { updateTag } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { mediaUrl } from "@/features/media/url";
import { CATALOG_TAG, HOMEPAGE_TAG } from "@/features/catalog/cache-tags";
import { actionDictionary, dbErrorMessage } from "@/features/admin/action-locale";
import { authorize } from "@/features/admin/auth/dal";
import type { ActionResult } from "@/features/admin/ui/form";
import { cutoutFiles } from "./cutout/paths";
import { processImage, type ProcessedImage } from "./process";
import {
  isImageMime,
  isSafeMediaPath,
  MAX_UPLOAD_BYTES,
  mediaFolders,
  mediaPath,
  sniffImageType,
  variantPath,
} from "./validation";

// Every derivative path this processed image's variants would occupy
// alongside `originalPath` ("<id>-<width>.webp" and "<id>-<width>.<ext>").
function variantPaths(originalPath: string, processed: ProcessedImage): string[] {
  return derivativePaths(originalPath, processed.variants.map((v) => v.width), processed.fallbackExt === "png");
}

// Same, from a stored row's `variant_widths`/`has_alpha` rather than a
// freshly processed image.
function derivativePaths(originalPath: string, widths: number[], hasAlpha: boolean): string[] {
  const fallbackExt = hasAlpha ? "png" : "jpg";
  return widths.flatMap((w) => [variantPath(originalPath, w, "webp"), variantPath(originalPath, w, fallbackExt)]);
}

// A newly registered photo, returned so editors can use it immediately.
export type UploadedAsset = { id: string; url: string; alt: string; width: number | null; height: number | null };

type Prepared = { status: "ok"; path: string; token: string } | { status: "error"; message: string };

// Step 1: authorise and validate the declared file, then hand the browser a
// one-time signed URL for a path generated here. Files never pass through
// this server (Vercel limits request bodies), and the client can't choose
// the path.
export async function prepareUpload(input: { locale: string; folder: string; type: string; size: number }): Promise<Prepared> {
  const form = new FormData();
  form.set("locale", input.locale);
  const t = actionDictionary(form);
  if (!(await authorize("media.write"))) return { status: "error", message: t.common.noPermissionAction };
  const folder = z.enum(mediaFolders).safeParse(input.folder);
  if (!folder.success) return { status: "error", message: t.common.error };
  if (!isImageMime(input.type)) return { status: "error", message: t.media.badType };
  if (!Number.isInteger(input.size) || input.size <= 0 || input.size > MAX_UPLOAD_BYTES) {
    return { status: "error", message: t.media.tooLarge };
  }
  const path = mediaPath(folder.data, crypto.randomUUID(), input.type);
  const supabase = await createClient();
  const { data, error } = await supabase.storage.from("media").createSignedUploadUrl(path);
  if (error || !data) return { status: "error", message: t.common.noPermissionAction };
  return { status: "ok", path, token: data.token };
}

// Step 2: re-read what was actually uploaded, verify it from its bytes, and
// register it (or swap it into an existing asset when replacing).
export async function registerUpload(input: {
  locale: string;
  path: string;
  altAr: string;
  altEn: string;
  replaceId?: string;
}): Promise<ActionResult & { asset?: UploadedAsset }> {
  const form = new FormData();
  form.set("locale", input.locale);
  const t = actionDictionary(form);
  if (!(await authorize("media.write"))) return { status: "error", message: t.common.noPermissionAction };
  if (!isSafeMediaPath(input.path)) return { status: "error", message: t.common.error };

  const supabase = await createClient();
  const storage = supabase.storage.from("media");
  const { data: blob, error: downloadError } = await storage.download(input.path);
  if (downloadError || !blob) return { status: "error", message: t.common.error };

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const mime = sniffImageType(bytes);
  const discard = async (message: string, extraPaths: string[] = []): Promise<ActionResult> => {
    await storage.remove([input.path, ...extraPaths]);
    return { status: "error", message };
  };
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return discard(t.media.tooLarge);
  if (!mime || !input.path.endsWith(`.${{ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" }[mime]}`)) {
    return discard(t.media.badType);
  }

  let processed: ProcessedImage;
  try {
    processed = await processImage(bytes);
  } catch {
    return discard(t.media.badType);
  }
  const { width, height, hasAlpha, variants } = processed;
  const variantWidths = variants.map((v) => v.width);
  const derivativePaths = variantPaths(input.path, processed);

  for (const variant of variants) {
    const webpPath = variantPath(input.path, variant.width, "webp");
    const fallbackPath = variantPath(input.path, variant.width, processed.fallbackExt);
    const fallbackContentType = processed.fallbackExt === "png" ? "image/png" : "image/jpeg";
    const [webpUpload, fallbackUpload] = await Promise.all([
      storage.upload(webpPath, variant.webp, { contentType: "image/webp", cacheControl: "31536000", upsert: true }),
      storage.upload(fallbackPath, variant.fallback, { contentType: fallbackContentType, cacheControl: "31536000", upsert: true }),
    ]);
    if (webpUpload.error || fallbackUpload.error) return discard(t.media.processingFailed, derivativePaths);
  }

  const altAr = input.altAr.trim().slice(0, 200);
  const altEn = input.altEn.trim().slice(0, 200);

  if (input.replaceId) {
    const id = z.uuid().safeParse(input.replaceId);
    if (!id.success) return discard(t.common.error, derivativePaths);
    const { data: old } = await supabase
      .from("media_assets")
      .select("bucket, path, variant_widths, has_alpha, cutout_path, cutout_widths")
      .eq("id", id.data)
      .maybeSingle();
    if (!old || old.bucket !== "media") return discard(t.media.siteAssetHint, derivativePaths);
    // A cut-out belongs to the photo it was made from: a replacement starts
    // without one (and shows as uploaded) until it is cleaned and reviewed.
    const { error } = await supabase
      .from("media_assets")
      .update({
        path: input.path,
        mime_type: mime,
        size_bytes: bytes.byteLength,
        width,
        height,
        variant_widths: variantWidths,
        has_alpha: hasAlpha,
        cutout_path: null,
        cutout_widths: null,
        use_cutout: false,
      })
      .eq("id", id.data);
    if (error) return discard(dbErrorMessage(error, t), derivativePaths);
    const oldFallbackExt = old.has_alpha ? "png" : "jpg";
    const oldDerivatives = (old.variant_widths ?? []).flatMap((w) => [variantPath(old.path, w, "webp"), variantPath(old.path, w, oldFallbackExt)]);
    const oldCutout = old.cutout_path ? cutoutFiles(old.cutout_path, old.cutout_widths ?? []) : [];
    await storage.remove([old.path, ...oldDerivatives, ...oldCutout]);
  } else {
    const { data: created, error } = await supabase.from("media_assets").insert({
      bucket: "media",
      path: input.path,
      mime_type: mime,
      size_bytes: bytes.byteLength,
      width,
      height,
      variant_widths: variantWidths,
      has_alpha: hasAlpha,
      alt_ar: altAr,
      alt_en: altEn,
    }).select("id").single();
    if (error || !created) return discard(dbErrorMessage(error, t), derivativePaths);
    updateTag(CATALOG_TAG);
    updateTag(HOMEPAGE_TAG);
    return {
      status: "ok",
      message: t.media.uploadedOk,
      asset: { id: created.id, url: mediaUrl({ bucket: "media", path: input.path }), alt: altEn || altAr, width, height },
    };
  }
  updateTag(CATALOG_TAG);
  updateTag(HOMEPAGE_TAG);
  return { status: "ok", message: t.media.uploadedOk };
}

export async function updateAlt(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const t = actionDictionary(formData);
  if (!(await authorize("media.write"))) return { status: "error", message: t.common.noPermissionAction };
  const parsed = z
    .object({ id: z.uuid(), alt_ar: z.string().trim().max(200), alt_en: z.string().trim().max(200) })
    .safeParse({ id: formData.get("entity_id"), alt_ar: formData.get("alt_ar"), alt_en: formData.get("alt_en") });
  if (!parsed.success) return { status: "error", message: t.common.error };
  const supabase = await createClient();
  const { error } = await supabase
    .from("media_assets")
    .update({ alt_ar: parsed.data.alt_ar, alt_en: parsed.data.alt_en })
    .eq("id", parsed.data.id);
  if (error) return { status: "error", message: dbErrorMessage(error, t) };
  updateTag(CATALOG_TAG);
  updateTag(HOMEPAGE_TAG);
  return { status: "ok", message: t.media.altSaved };
}

export async function deleteMedia(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const t = actionDictionary(formData);
  if (!(await authorize("media.write"))) return { status: "error", message: t.common.noPermissionAction };
  const id = z.uuid().safeParse(formData.get("entity_id"));
  if (!id.success) return { status: "error", message: t.common.error };
  const supabase = await createClient();
  const { data: usage } = await supabase.rpc("media_usage", { target: id.data });
  if ((usage ?? []).length > 0) return { status: "error", message: t.media.inUseCannotDelete };
  const { data: asset } = await supabase
    .from("media_assets")
    .select("bucket, path, variant_widths, has_alpha, cutout_path, cutout_widths")
    .eq("id", id.data)
    .maybeSingle();
  if (!asset) return { status: "error", message: t.common.error };
  if (asset.bucket !== "media") return { status: "error", message: t.media.siteAssetHint };
  // Row first: foreign keys refuse the delete if anything still uses it.
  const { error } = await supabase.from("media_assets").delete().eq("id", id.data);
  if (error) {
    return { status: "error", message: error.code === "23503" ? t.media.inUseCannotDelete : dbErrorMessage(error, t) };
  }
  const derivatives = derivativePaths(asset.path, asset.variant_widths ?? [], asset.has_alpha);
  const cutout = asset.cutout_path ? cutoutFiles(asset.cutout_path, asset.cutout_widths ?? []) : [];
  await supabase.storage.from("media").remove([asset.path, ...derivatives, ...cutout]);
  return { status: "ok", message: t.media.deletedOk };
}

// The admin's review choice for a cleaned photo: show the cut-out on the
// site, or keep showing the original upload (the cut-out stays available
// to switch to later).
export async function chooseCutout(input: { locale: string; id: string; use: boolean }): Promise<ActionResult> {
  const form = new FormData();
  form.set("locale", input.locale);
  const t = actionDictionary(form);
  if (!(await authorize("media.write"))) return { status: "error", message: t.common.noPermissionAction };
  const id = z.uuid().safeParse(input.id);
  if (!id.success) return { status: "error", message: t.common.error };
  const supabase = await createClient();
  const { data: asset } = await supabase.from("media_assets").select("cutout_path").eq("id", id.data).maybeSingle();
  if (!asset || (input.use && !asset.cutout_path)) return { status: "error", message: t.common.error };
  const { error } = await supabase.from("media_assets").update({ use_cutout: input.use }).eq("id", id.data);
  if (error) return { status: "error", message: dbErrorMessage(error, t) };
  updateTag(CATALOG_TAG);
  updateTag(HOMEPAGE_TAG);
  return { status: "ok", message: input.use ? t.media.cutout.usingCleaned : t.media.cutout.usingOriginal };
}
