import type { ScentFamily } from "@/features/catalog/types";

// Mirrors the --color-scent-* tokens for places that need raw values
// (WebGL uniforms, SVG gradients, inline accents).
//
// Single source of truth for every fragrance family's colour: the admin
// product editor, the shop filters, the fragrance carousel and the product
// pages all read from this one map, keyed by the family's stable slug. The
// owner never types a hex code — they pick a family by name and this map
// supplies its colour. Kept in sync with the scent_families seed rows in
// supabase/migrations/20261126090000_fragrance_families_and_bottle_sizes.sql.
export const scentHex: Record<ScentFamily, string> = {
  // Original five.
  oud: "#a8693a",
  musk: "#c9a39b",
  floral: "#B89ACD",
  fresh: "#63B8E8",
  woody: "#9B7653",
  // Added for the fragrance-bottle editor.
  rose: "#E8A0B5",
  citrus: "#E8C95B",
  ozonic: "#A8DCE8",
  aquatic: "#69C5C0",
  amber: "#D4A15D",
  oriental: "#9B5C70",
  gourmand: "#C99A70",
  musky: "#B7B5B0",
  spicy: "#C77B60",
  green: "#8FAE87",
  fruity: "#E9A28B",
  leather: "#806A60",
  aromatic: "#7DAA9B",
};

export const GOLD_HEX = "#b69a65";

export function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

// A readable foreground colour for text or icons placed directly on a
// family's colour (e.g. a selected swatch pill). Relative luminance decides
// between near-black and near-white, so every family stays accessible
// without the owner choosing anything.
export function readableOn(hex: string): "#1a1208" | "#fffdf8" {
  const [r, g, b] = hexToRgb(hex);
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  return luminance > 0.6 ? "#1a1208" : "#fffdf8";
}
