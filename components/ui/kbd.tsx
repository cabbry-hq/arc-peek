import { cn } from "@/lib/utils";

/**
 * A keycap, used for every shortcut in the extension (Island, popup, settings).
 * Slightly rounded, never a pill; a firmer bottom edge reads as a physical key,
 * and 12px medium text stays legible next to 13–15px copy.
 */
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-[22px] w-fit min-w-[22px] shrink-0 items-center justify-center gap-1 rounded-[5px] px-1.5 align-middle font-sans text-[12px] leading-none font-medium whitespace-nowrap select-none",
        "border border-foreground/12 border-b-foreground/25 bg-background text-foreground/85 shadow-[0_1px_0_rgb(0_0_0/0.04)]",
        "dark:border-foreground/15 dark:border-b-foreground/30 dark:bg-foreground/[0.08] dark:text-foreground/90",
        "[&_svg:not([class*='size-'])]:size-3",
        className,
      )}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <kbd data-slot="kbd-group" className={cn("inline-flex items-center gap-1 align-middle", className)} {...props} />
  );
}

export { Kbd, KbdGroup };
