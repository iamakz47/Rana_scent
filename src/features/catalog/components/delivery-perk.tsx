import { TruckIcon } from "@/components/ui/icons";

// Quiet delivery message beside the purchase controls. Wording comes from
// the dictionary; the rule itself is enforced by quote_order / place_order.
export function DeliveryPerk({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-2 text-step--1 text-ink-soft" data-testid="delivery-perk">
      <TruckIcon size={18} aria-hidden className="shrink-0 text-gold-deep" />
      <span>{text}</span>
    </p>
  );
}
