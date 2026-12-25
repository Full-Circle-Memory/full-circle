import { cx } from "@/utils/cx";
import { ICONS, type CatalogItem, type IconId } from "./data";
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

/** Full Circle wordmark (outlined by scripts/wordmark.py, a stand-in until there is a drawn one). Height sets size; color follows text. */
export function Wordmark({ height = 16, className }: { height?: number; className?: string }) {
  return (
    <span
      aria-label="Full Circle"
      role="img"
      className={cx("inline-flex shrink-0 text-text-primary [&>svg]:h-full [&>svg]:w-auto", className)}
      style={{ height }}
      dangerouslySetInnerHTML={{ __html: wordmarkSvg }}
    />
  );
}

/** Full lockup: wordmark at 0.45x the mark, gap 0.2x. */
export function Lockup({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <span className={cx("inline-flex items-center", className)} style={{ gap: size * 0.2 }}>
      <Mark size={size} />
      <Wordmark height={size * 0.45} />
    </span>
  );
}

/** Full Circle mark: a ring with one piece cut free. */
export function Mark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0 text-text-primary">
      <path fill="currentColor" d="M19.577 18.526A10 10 0 1 1 19.577 5.474L15.607 8.254A5.2 5.2 0 1 0 15.607 15.746ZM20.724 7.112A10 10 0 0 1 20.724 16.888L16.754 14.108A5.2 5.2 0 0 0 16.754 9.892Z" />
    </svg>
  );
}
