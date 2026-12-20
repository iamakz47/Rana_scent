import type { AdminDictionary } from "@/features/admin/i18n/en";

// Turns a refused product save into explanations the owner can act on, in
// their language. Never includes database messages, constraint names or
// other server details: only which field to fix and how.

type Issue = { path: PropertyKey[]; message: string; code?: string };
type PostedVariant = { label_ar?: string; label_en?: string; sku?: string };

export type SaveProblems = {
  fieldErrors: Record<string, string>;
  problems: string[];
};

const fill = (template: string, n: number, name: string) =>
  template.replace("{n}", String(n)).replace("{name}", name || String(n));

function variantProblem(issue: Issue, variants: PostedVariant[], e: AdminDictionary["saveErrors"]): string {
  const index = typeof issue.path[1] === "number" ? issue.path[1] : -1;
  const field = String(issue.path[2] ?? "");
  if (index < 0) {
    if (issue.message === "duplicate_size") return e.duplicateSize;
    return issue.code === "too_small" ? e.variantsMissing : e.other;
  }
  const v = variants[index] ?? {};
  const name = (v.label_ar || v.label_en || v.sku || "").trim();
  const n = index + 1;
  switch (field) {
    case "label_ar":
      return fill(e.variantName, n, name);
    case "label_en":
      return e.tooLong;
    case "price":
      return fill(e.variantPrice, n, name);
    case "compare_at":
      return fill(e.variantCompare, n, name);
    case "sku":
      return fill(e.variantSku, n, name);
    case "stock":
      return fill(e.variantStock, n, name);
    case "size_ml":
      return fill(e.variantSize, n, name);
    default:
      return e.other;
  }
}

// Validation issues (zod) plus the editor's detail errors → field errors for
// highlighting and an ordered, de-duplicated list of explanations.
export function describeFormIssues(
  issues: readonly Issue[],
  detailErrors: Record<string, string>,
  postedVariants: unknown,
  t: AdminDictionary,
): SaveProblems {
  const e = t.saveErrors;
  const variants: PostedVariant[] = Array.isArray(postedVariants) ? postedVariants : [];
  const fieldErrors: Record<string, string> = {};
  const problems: string[] = [];
  const add = (field: string, message: string) => {
    fieldErrors[field] ??= message;
    if (!problems.includes(message)) problems.push(message);
  };

  for (const issue of issues) {
    const field = String(issue.path[0] ?? "");
    switch (field) {
      case "name_ar":
        add(field, issue.code === "too_big" ? e.tooLong : e.nameAr);
        break;
      case "slug":
        add(field, e.slug);
        break;
      case "category_id":
        add(field, e.category);
        break;
      case "variants":
        add(field, variantProblem(issue, variants, e));
        break;
      case "media":
      case "media_variants":
        add("media", issue.code === "too_big" ? e.tooManyPhotos : e.photosInvalid);
        break;
      case "specs":
        add(field, e.specs);
        break;
      default:
        add(field || "form", issue.code === "too_big" ? e.tooLong : e.other);
    }
  }
  for (const [field, kind] of Object.entries(detailErrors)) {
    const message =
      kind === "freeSize" ? e.freeSize : kind === "freeCount" ? e.freeCount : kind === "dimensions" ? e.dimensions : kind === "specs" ? e.specs : e.other;
    add(field, message);
  }
  return { fieldErrors, problems };
}

type DbError = { code?: string; message?: string; details?: string } | null | undefined;

// A database refusal → one safe explanation (never the raw message).
export function describeSaveError(error: DbError, t: AdminDictionary): string {
  const e = t.saveErrors;
  const text = `${error?.message ?? ""} ${error?.details ?? ""}`;
  switch (error?.code) {
    case "23505":
      if (/sku/i.test(text)) return e.skuTaken;
      return e.slugTaken;
    case "23503":
      return e.missingReference;
    case "23514":
    case "22P02":
    case "22003":
    case "23502":
      return e.rejectedValue;
    case "P0002":
      return e.notFound;
    case "42501":
      return e.noPermission;
    default:
      return e.unexpected;
  }
}

// Constraint name only (never values) for diagnosing a refused save.
export function safeErrorTag(error: DbError): string {
  const constraint = (error?.message ?? "").match(/constraint "([a-z0-9_]+)"/i)?.[1] ?? "";
  return [error?.code ?? "unknown", constraint].filter(Boolean).join(" ");
}
