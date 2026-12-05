import type { CartLine } from "./store";

// How many units of a variant the cart already holds, counting both a
// direct product line's own quantity and that variant's use as a bundle
// component (each bundle unit on the line consumes the component's own
// per-bundle quantity).
export function reservedQuantity(lines: readonly CartLine[], variantId: string): number {
  return lines.reduce((total, line) => {
    if (line.bundle) {
      const perBundle = line.bundle.components
        .filter((component) => component.variantId === variantId)
        .reduce((sum, component) => sum + (component.quantity ?? 1), 0);
      return total + perBundle * line.quantity;
    }
    return total + (line.variantId === variantId ? line.quantity : 0);
  }, 0);
}

// Stock still free for a variant once the cart's existing reservations (as
// a direct line or inside any bundle) are subtracted. Never negative.
export function availableStock(stock: number, lines: readonly CartLine[], variantId: string): number {
  return Math.max(0, stock - reservedQuantity(lines, variantId));
}

export type BundleComponentStock = {
  variantId: string;
  stock: number;
  // How many of this variant one bundle unit requires.
  perBundleQuantity: number;
};

// How many more of a bundle can be added right now: the smallest number of
// whole bundles every required component's remaining stock still supports.
// A component needed twice per bundle only backs half as many bundles as
// its raw stock would otherwise suggest.
export function bundleAvailableQuantity(components: readonly BundleComponentStock[], lines: readonly CartLine[]): number {
  if (components.length === 0) return 0;
  return components.reduce((available, component) => {
    const perBundle = Math.max(1, component.perBundleQuantity);
    const left = availableStock(component.stock, lines, component.variantId);
    return Math.min(available, Math.floor(left / perBundle));
  }, Number.POSITIVE_INFINITY);
}
