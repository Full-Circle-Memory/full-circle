import { cx } from "@/utils/cx";
import { ICONS, type CatalogItem, type IconId } from "./data";
import symbolSvg from "./brand/symbol.svg?raw";
import wordmarkSvg from "./brand/wordmark.svg?raw";

/** Official brand icon. App icons ship their own tile; bare logos get a white one. */
export function BrandIcon({ id, size = 32, className }: { id: IconId; size?: number; className?: string }) {
  const icon = ICONS[id];
  if (!icon.bare)
    return <img src={icon.src} alt="" width={size} height={size} className={cx("shrink-0", className)} style={{ width: size, height: size }} />;
  return (
    <span
      aria-hidden
      className={cx("flex shrink-0 items-center justify-center border border-border-button-default bg-background-primary-default", className)}
      style={{ width: size, height: size, borderRadius: size * 0.235, padding: size * 0.17 }}
    >
      <img src={icon.src} alt="" className="size-full object-contain" />
    </span>
  );
}

/** Icon for any catalog source: its own brand icon if connected, else the App Store icon on a squircle. */
export function CatalogIcon({ item, size = 32, className }: { item: CatalogItem; size?: number; className?: string }) {
  if (item.own) return <BrandIcon id={item.own} size={size} className={className} />;
  return (
    <img
      src={item.src}
      alt=""
      width={size}
      height={size}
      className={cx("shrink-0 ring-1 ring-black/5", className)}
      style={{ width: size, height: size, borderRadius: size * 0.235 }}
    />
  );
}

/** Drawn logo art, made by scripts/brand.py. Height sets size; color follows text, so it turns white in dark mode. */
function Art({ svg, height, className, label }: { svg: string; height: number; className?: string; label?: string }) {
  return (
    <span
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      className={cx("inline-flex shrink-0 text-text-primary [&>svg]:h-full [&>svg]:w-auto", className)}
      style={{ height }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

/** Full Circle lockup: the spiral, then the wordmark at 0.8x with a 0.3x gap, as on the site. */
export function Lockup({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <span className={cx("inline-flex items-center", className)} style={{ gap: size * 0.3 }}>
      <Art svg={symbolSvg} height={size} />
      <Art svg={wordmarkSvg} height={size * 0.8} label="Full Circle" />
    </span>
  );
}
