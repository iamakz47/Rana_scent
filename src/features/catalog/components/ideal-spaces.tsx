import { spaceDisplayOrder, type Space } from "../types";
import { spaceIcons } from "./space-icon";

// Diffuser product page: the spaces the owner selected for this device,
// as compact outline tiles. Renders nothing when none are selected.
export function IdealSpaces({
  spaces,
  title,
  labels,
}: {
  spaces: Space[];
  title: string;
  labels: Record<string, string>;
}) {
  const shown = spaceDisplayOrder.filter((space) => spaces.includes(space));
  if (shown.length === 0) return null;
  return (
    <section aria-labelledby="spaces-title" className="mt-10 border-t border-ink/10 pt-8" data-testid="ideal-spaces">
      <h2 id="spaces-title" className="font-display text-step-2 text-ink">
        {title}
      </h2>
      <ul className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4">
        {shown.map((space) => {
          const Icon = spaceIcons[space];
          return (
            <li
              key={space}
              className="flex flex-col items-center gap-2 rounded-2xl border border-gold/35 bg-beige/40 px-2 py-4 text-center"
            >
              <Icon size={26} aria-hidden className="text-gold-deep" />
              <span className="text-[0.8rem] leading-tight text-ink">{labels[space] ?? space}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
