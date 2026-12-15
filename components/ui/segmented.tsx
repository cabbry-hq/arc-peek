import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

/**
 * A segmented control: Base UI tabs without panels. The indicator is placed by
 * Base UI's --active-tab-* variables, so it glides between options with a CSS
 * transition, no animation library.
 */
function Segmented<T extends string>({
  value,
  onValueChange,
  options,
  label,
  disabled,
  className,
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: readonly SegmentedOption<T>[];
  /** Accessible name for the group. */
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <TabsPrimitive.Root value={value} onValueChange={(next) => onValueChange(next as T)} className={className}>
      <TabsPrimitive.List
        aria-label={label}
        // A setting, not tabs: an arrow key picks the option, as in a radio group.
        activateOnFocus
        className="relative flex min-h-7 w-full items-stretch rounded-[9px] bg-muted p-[3px] data-disabled:opacity-50 dark:bg-white/[0.06]"
        data-disabled={disabled || undefined}
      >
        <TabsPrimitive.Indicator
          className={cn(
            "absolute top-(--active-tab-top) left-(--active-tab-left) h-(--active-tab-height) w-(--active-tab-width) rounded-[6px]",
            "bg-background shadow-[0_1px_2px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.06)]",
            "dark:bg-white/[0.13] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.07),0_1px_2px_rgb(0_0_0/0.4)]",
            "transition-[left,width] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
          )}
        />
        {options.map((option) => (
          <TabsPrimitive.Tab
            key={option.value}
            value={option.value}
            disabled={disabled}
            className={cn(
              "relative z-10 flex flex-1 items-center justify-center rounded-[6px] px-2.5 py-0.5 text-center text-[12.5px] leading-tight font-medium text-balance text-muted-foreground outline-none",
              "transition-colors duration-150 hover:text-foreground data-active:text-foreground",
              "focus-visible:ring-2 focus-visible:ring-ring",
            )}
          >
            {option.label}
          </TabsPrimitive.Tab>
        ))}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  );
}

export { Segmented };
