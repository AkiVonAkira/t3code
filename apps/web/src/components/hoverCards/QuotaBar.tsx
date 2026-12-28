import { HoverCardRow } from "../ThreadHoverCard";
import { cn } from "~/lib/utils";

export function QuotaBar({ label, remaining }: { label: string; remaining: number }) {
  return (
    <HoverCardRow trailing={<span className="inline-block w-9 text-end">{remaining}%</span>}>
      <span className="flex items-center gap-2">
        <span className="w-24 truncate" dir="auto">
          {label}
        </span>
        <span className="h-1 flex-1 overflow-hidden rounded-full bg-muted-foreground/20">
          <span
            className={cn(
              "block h-full rounded-full",
              remaining <= 10 ? "bg-destructive" : remaining <= 20 ? "bg-warning" : "bg-success",
            )}
            style={{ width: `${remaining}%` }}
          />
        </span>
      </span>
    </HoverCardRow>
  );
}
