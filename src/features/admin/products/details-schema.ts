import {
  infoKeys,
  parseDeviceSpecs,
  simpleSpecKeys,
  type DeviceSpecs,
  type InfoSections,
} from "@/features/catalog/product-details";

// Complimentary bottles per diffuser as posted by the editor ("" = none).
export type FreeCountValue = "" | "1" | "2" | "3" | "4";
const freeCounts = ["1", "2", "3", "4"] as const;

// Reads the specification, information and free-fragrance fields of the
// product form. Empty means "not provided" (never guessed).
type Result = {
  device_specs: DeviceSpecs;
  info_sections: InfoSections;
  free_fragrances: FreeCountValue;
  free_fragrance_size_ml: "" | "170" | "500";
  free_fragrance_eligible: boolean;
  errors: Record<string, "freeCount" | "freeSize" | "dimensions">;
};

const get = (formData: FormData, key: string) => {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
};

// Values written before Phase 6 that the six simple fields now replace.
const replacedKeys = ["coverage_m2", "capacity_ml", "colors"] as const;

// The optional length × width × height box dimensions, in centimetres.
const dimensionKeys = ["length_cm", "width_cm", "height_cm"] as const;

// "Can be chosen as a free fragrance": the editor's checkbox (with its
// "shown" marker, since an unticked box posts nothing), or the hidden value
// other product types carry. Absent altogether: eligible (the default).
function readEligible(formData: FormData): boolean {
  const value = formData.get("free_fragrance_eligible");
  if (formData.get("free_fragrance_eligible_shown") !== null) return value === "on";
  return value !== null ? value === "on" : true;
}

export function readProductDetails(formData: FormData, type: string): Result {
  const errors: Result["errors"] = {};

  // Specifications the simplified editor doesn't show are kept as they were.
  let kept: DeviceSpecs = {};
  try {
    kept = parseDeviceSpecs(JSON.parse(get(formData, "device_specs_keep") || "{}"));
  } catch {
    kept = {};
  }
  const specs: Record<string, unknown> = { ...kept };
  for (const key of [...simpleSpecKeys, ...replacedKeys, ...dimensionKeys]) delete specs[key];

  // The six specifications: Arabic is enough; English is optional.
  for (const key of simpleSpecKeys) {
    const ar = get(formData, `spec_${key}_ar`).slice(0, 400);
    const en = get(formData, `spec_${key}_en`).slice(0, 400);
    if (ar || en) specs[key] = { ar, en };
  }

  // Dimensions: each is optional, but a filled-in value must be a positive number.
  for (const key of dimensionKeys) {
    const raw = get(formData, key);
    if (!raw) continue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0 || value > 1_000_000) {
      errors.dimensions = "dimensions";
      continue;
    }
    specs[key] = value;
  }

  const info: Record<string, { ar: string; en: string }> = {};
  for (const key of infoKeys) {
    const ar = get(formData, `info_${key}_ar`).slice(0, 5000);
    const en = get(formData, `info_${key}_en`).slice(0, 5000);
    if (ar || en) info[key] = { ar, en };
  }

  const free = get(formData, "free_fragrances") || "0";
  if (free !== "0" && !(freeCounts as readonly string[]).includes(free)) errors.free_fragrances = "freeCount";
  const freeValue: FreeCountValue = (freeCounts as readonly string[]).includes(free) ? (free as FreeCountValue) : "";

  // The complimentary fragrance size is required once a quantity is set
  // (diffuser only): never guessed, so an owner who hasn't configured it yet
  // simply leaves the product unpurchasable rather than getting a default.
  const size = get(formData, "free_fragrance_size_ml");
  let freeSizeValue: "" | "170" | "500" = size === "170" || size === "500" ? size : "";
  if (type === "diffuser" && freeValue && !freeSizeValue) {
    errors.free_fragrance_size_ml = "freeSize";
  }
  if (!freeValue) freeSizeValue = "";

  return {
    device_specs: specs as DeviceSpecs,
    info_sections: info as InfoSections,
    free_fragrances: type === "diffuser" ? freeValue : "",
    free_fragrance_size_ml: type === "diffuser" ? freeSizeValue : "",
    free_fragrance_eligible: readEligible(formData),
    errors,
  };
}
