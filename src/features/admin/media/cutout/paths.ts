import { variantPath } from "../validation";

// Every storage file of a cut-out: its lossless master plus the WebP
// derivatives ("<uuid>-<width>.webp") next to it.
export function cutoutFiles(cutoutPath: string, widths: readonly number[]): string[] {
  return [cutoutPath, ...widths.map((w) => variantPath(cutoutPath, w, "webp"))];
}
