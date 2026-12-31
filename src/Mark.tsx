import { LOGO_INNER, LOGO_RATIO, LOGO_VIEWBOX, MARK_INNER, MARK_VIEWBOX, type LogoVariant } from "./brand.ts";

interface BrandProps {
  /** "theme" follows light and dark; "white" is for forest green surfaces. */
  variant?: LogoVariant;
  /** The accessible name. Leave it out when a link or heading beside it already says Cornerways. */
  label?: string;
}

function cls(base: string, variant: LogoVariant) {
  return variant === "white" ? `${base} cw-logo--white` : base;
}

/**
 * The Cornerways mark, for compact navigation: the brand kit's artwork
 * (brand/mark-*.svg), unaltered. The 80-unit box includes its clear space.
 */
export function Mark({ size = 32, variant = "theme", label }: BrandProps & { size?: number }) {
  return <svg className={cls("cw-mark", variant)} viewBox={MARK_VIEWBOX} width={size} height={size} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} dangerouslySetInnerHTML={{ __html: MARK_INNER }} />;
}

/** The full Cornerways logo: the brand kit's mark and lettering, with the lettering 1.15× the kit's size against the mark and the dot in the lettering's colour (see scripts/build-brand.mjs). */
export function Logo({ height = 40, variant = "theme", label }: BrandProps & { height?: number }) {
  return <svg className={cls("cw-logo", variant)} viewBox={LOGO_VIEWBOX} width={+(height * LOGO_RATIO).toFixed(2)} height={height} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} dangerouslySetInnerHTML={{ __html: LOGO_INNER }} />;
}
