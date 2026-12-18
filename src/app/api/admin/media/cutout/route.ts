import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorize } from "@/features/admin/auth/dal";
import { cutoutFiles } from "@/features/admin/media/cutout/paths";
import { makeCutout } from "@/features/admin/media/cutout";
import { variantPath } from "@/features/admin/media/validation";
import { refreshStorefront } from "@/features/catalog/invalidate";
import { createClient } from "@/lib/supabase/server";

// Background cleanup can take up to ~20 s on a cold server (model download
// and load); later photos take a few seconds each.
export const maxDuration = 300;

const body = z.object({ id: z.uuid() });

// Makes (or remakes) the transparent cut-out of an uploaded photo. The
// original upload is never modified. A new cut-out always starts
// unapproved: the site keeps showing the original until the admin reviews
// it and chooses "Use cleaned photo".
export async function POST(request: NextRequest) {
  if (!(await authorize("media.write"))) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });

  const supabase = await createClient();
  const { data: asset } = await supabase
    .from("media_assets")
    .select("bucket, path, cutout_path, cutout_widths, use_cutout")
    .eq("id", parsed.data.id)
    .maybeSingle();
  if (!asset || asset.bucket !== "media") return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });

  const storage = supabase.storage.from("media");
  const { data: blob, error: downloadError } = await storage.download(asset.path);
  if (downloadError || !blob) return NextResponse.json({ ok: false, error: "download_failed" }, { status: 502 });

  let cutout: Awaited<ReturnType<typeof makeCutout>>;
  try {
    cutout = await makeCutout(new Uint8Array(await blob.arrayBuffer()));
  } catch (error) {
    console.error("Background cleanup failed", error);
    return NextResponse.json({ ok: false, error: "processing_failed" }, { status: 500 });
  }

  const folder = asset.path.split("/")[0];
  const cutoutPath = `${folder}/${crypto.randomUUID()}.webp`;
  const widths = cutout.variants.map((v) => v.width);
  const newFiles = cutoutFiles(cutoutPath, widths);
  const options = { contentType: "image/webp", cacheControl: "31536000", upsert: false };
  const uploads = await Promise.all([
    storage.upload(cutoutPath, cutout.master, options),
    ...cutout.variants.map((v) => storage.upload(variantPath(cutoutPath, v.width, "webp"), v.webp, options)),
  ]);
  if (uploads.some((u) => u.error)) {
    await storage.remove(newFiles);
    return NextResponse.json({ ok: false, error: "upload_failed" }, { status: 502 });
  }

  // Only if the photo is still the one that was cleaned: it may have been
  // deleted or replaced meanwhile, and its new files must not be orphaned.
  const { data: saved, error } = await supabase
    .from("media_assets")
    .update({ cutout_path: cutoutPath, cutout_widths: widths, use_cutout: false })
    .eq("id", parsed.data.id)
    .eq("path", asset.path)
    .select("id");
  if (error || !saved?.length) {
    await storage.remove(newFiles);
    return NextResponse.json({ ok: false, error: error ? "save_failed" : "changed" }, { status: error ? 500 : 409 });
  }
  if (asset.cutout_path) await storage.remove(cutoutFiles(asset.cutout_path, asset.cutout_widths ?? []));
  if (asset.use_cutout) refreshStorefront();
  return NextResponse.json({ ok: true, width: cutout.width, height: cutout.height });
}
