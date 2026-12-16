import { ResponsiveImage } from "@/components/brand/responsive-image";
import { isCutout, type ImageVariant } from "@/features/media/url";
import { cn } from "@/lib/cn";

type Props = {
  // A real photo, or undefined when Rana Scent hasn't supplied one yet.
  src?: string;
  // Pre-generated WebP + fallback derivatives for `src`, when available.
  variants?: ImageVariant[];
  alt: string;
  sizes: string;
  // Text for the empty state ("Photo coming soon"); always shown when there is no photo.
  pendingLabel: string;
  priority?: boolean;
  className?: string;
  // A fragrance family colour (hex) to glow softly behind the bottle.
  glow?: string;
};

// Real product photography only. There are no drawn stand-ins: without a
// photo this renders a plain panel that says the photo is coming. A clean,
// unadorned container — no decorative shape is drawn behind the photo.
//
// Studio shots on white use `mix-blend-multiply` so the white falls away
// into the warm stage colour behind it. Transparent cut-outs (background
// removed, contact shadow kept as soft alpha) skip the blend: multiply would
// also darken a white or pearl product towards beige, so they sit on the
// stage as photographed and keep their true colour. The wrapper paints that stage
// colour itself (bg-beige by default, override via className) so the blend
// still works when a hover transform creates a new stacking context.
//
// `glow` paints a quiet radial halo in a fragrance family's colour inside the
// stage, beneath the photo, so the multiply blend sits on it: the studio white
// takes the tint while the bottle itself stays true. It brightens a little
// when a parent `group/card` is hovered (static on touch and reduced motion).
export function ProductVisual({ src, variants, alt, sizes, pendingLabel, priority, className, glow }: Props) {
  if (src) {
    return (
      <div className={cn("relative overflow-hidden bg-beige", className)}>
        {glow && (
          <span
            aria-hidden
            className="product-glow pointer-events-none absolute inset-0"
            style={{ "--glow": glow } as React.CSSProperties}
          />
        )}
        <ResponsiveImage
          src={src}
          variants={variants}
          alt={alt}
          sizes={sizes}
          priority={priority}
          className={cn("object-contain p-[7%]", !isCutout(src, variants) && "mix-blend-multiply")}
        />
      </div>
    );
  }

  return (
    <div
      role="img"
      aria-label={alt ? `${alt}: ${pendingLabel}` : pendingLabel}
      className={cn("relative grid place-items-center overflow-hidden bg-beige", className)}
    >
      <span className="rounded-full border border-ink/12 bg-canvas/70 px-3 py-1.5 text-step--1 text-ink-soft">
        {pendingLabel}
      </span>
    </div>
  );
}
