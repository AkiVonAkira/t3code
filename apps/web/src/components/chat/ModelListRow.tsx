import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { type CSSProperties, memo, type ReactNode, type Ref, useState } from "react";
import { CheckIcon, GripVerticalIcon, StarIcon } from "lucide-react";
import { getDisplayModelName } from "./providerIconUtils";
import { ComboboxItem } from "../ui/combobox";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Kbd } from "../ui/kbd";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { modelPickerModelKey } from "./modelPickerKeys";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { ModelEffortLevels } from "./ModelPickerContent";

function ModelEffortBars(props: { levels: ModelEffortLevels; onPick: (level: string) => void }) {
  const { choices } = props.levels;
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const index = choices.findIndex((choice) => choice.id === props.levels.value);
  const shownIndex = previewIndex ?? index;
  return (
    <span
      className="hidden items-baseline gap-1.5 transition-opacity duration-150 group-hover:inline-flex group-data-highlighted:inline-flex starting:opacity-0"
      onPointerLeave={() => setPreviewIndex(null)}
    >
      <span
        className={cn(
          "grid justify-items-end whitespace-nowrap text-2xs leading-4",
          previewIndex === null ? "text-muted-foreground" : "text-foreground",
        )}
      >
        {choices.map((choice, at) => (
          <span
            key={choice.id}
            aria-hidden={at !== shownIndex || undefined}
            className={cn(
              "col-start-1 row-start-1 transition-opacity duration-150",
              at !== shownIndex && "opacity-0",
            )}
          >
            {choice.label}
          </span>
        ))}
      </span>
      <span aria-hidden="true" className="flex h-5 items-end">
        {choices.map((choice, at) => (
          <button
            key={choice.id}
            type="button"
            tabIndex={-1}
            data-level={choice.id}
            onPointerEnter={() => setPreviewIndex(at)}
            onClick={(event) => {
              event.stopPropagation();
              props.onPick(choice.id);
            }}
            className="flex h-5 w-1.75 cursor-pointer items-end justify-center pb-0.75"
          >
            <span
              className={cn(
                "w-0.75 rounded-xs transition-colors",
                at > shownIndex
                  ? "bg-foreground/16"
                  : previewIndex === null
                    ? "bg-foreground/72"
                    : "bg-foreground",
              )}
              style={{ height: 5 + (9 * at) / Math.max(choices.length - 1, 1) }}
            />
          </button>
        ))}
      </span>
    </span>
  );
}

type ModelListRowProps = {
  index: number;
  limitLeft: number | null;
  slug: string;
  name: string;
  subProvider?: string | undefined;
  /** Off under a heading that already names the sub-provider. */
  showSubProvider: boolean;
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  providerDisplayName: string;
  providerAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  isFavorite: boolean;
  /** In Favorites every row is starred, so the star shows only on hover. */
  favoriteStarOnHover?: boolean;
  isSelected: boolean;
  /** Marks this instance apart from another of the same provider. */
  showInstanceBadge: boolean;
  providerBadgeText?: string | undefined;
  showNewBadge?: boolean;
  unavailable?: boolean;
  notice?: string | undefined;
  jumpLabel?: string | null;
  disabledReason?: string | null;
  onToggleFavorite: (instanceId: ProviderInstanceId, slug: string) => void;
  /** Replaces the jump shortcut on hover with bars that pick this model at a level. */
  effortLevels?: ModelEffortLevels | null;
  onPickEffort?: (instanceId: ProviderInstanceId, slug: string, level: string) => void;
  /** Set inside a ModelReorderScope: the row gets a drag handle and moves with Alt+Up/Down. */
  reorder?: { readonly id: string; readonly onMoveBy: (id: string, step: -1 | 1) => void } | null;
};

export const ModelListRow = memo(function ModelListRow(props: ModelListRowProps) {
  return props.reorder ? (
    <SortableModelListRow {...props} reorder={props.reorder} />
  ) : (
    <ModelListRowView {...props} />
  );
});

function SortableModelListRow(
  props: ModelListRowProps & { reorder: NonNullable<ModelListRowProps["reorder"]> },
) {
  const gt = useGT();
  const { id, onMoveBy } = props.reorder;
  const sortable = useSortable({ id });
  const {
    onKeyDown: sortableKeyDown,
    onPointerDown: sortablePointerDown,
    ...listeners
  } = sortable.listeners ?? {};
  const handle = (
    <button
      type="button"
      ref={sortable.setActivatorNodeRef}
      {...sortable.attributes}
      {...listeners}
      data-model-reorder-handle={id}
      aria-label={gt`Reorder ${{ model: props.name }}`}
      onPointerDown={(event) => sortablePointerDown?.(unpreventedPointerDown(event))}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault();
          event.stopPropagation();
          onMoveBy(id, event.key === "ArrowUp" ? -1 : 1);
          return;
        }
        sortableKeyDown?.(event);
        if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation();
      }}
      className="-ms-1 flex h-5 w-3.5 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground opacity-0 outline-none transition-opacity group-hover:opacity-100 group-data-highlighted:opacity-100 focus-visible:opacity-100 aria-pressed:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:cursor-grabbing pointer-coarse:opacity-100"
    >
      <GripVerticalIcon aria-hidden className="size-3.5" />
    </button>
  );
  return (
    <ModelListRowView
      {...props}
      dragHandle={handle}
      rowRef={sortable.setNodeRef}
      rowStyle={{
        transform: CSS.Translate.toString(sortable.transform),
        transition: sortable.transition,
      }}
      dragging={sortable.isDragging}
    />
  );
}

/**
 * The picker popup prevents default on every pointerdown to keep input focus, and dnd-kit
 * ignores prevented events, so its sensors get a view of the event that reads as unprevented.
 */
export function unpreventedPointerDown<E extends { nativeEvent: Event }>(event: E): E {
  const unprevented = new Proxy(event.nativeEvent, {
    get: (target, key) => {
      if (key === "defaultPrevented") return false;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { ...event, nativeEvent: unprevented };
}

/** Lets the rows inside drag into a new order; `keys` are the rows' reorder ids, in order. */
export function ModelReorderScope(props: {
  enabled: boolean;
  keys: ReadonlyArray<string>;
  onReorder: (keys: string[]) => void;
  children: ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [dragging, setDragging] = useState(false);
  if (!props.enabled) return props.children;
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToFirstScrollableAncestor]}
      onDragStart={() => setDragging(true)}
      onDragCancel={() => setDragging(false)}
      onDragEnd={({ active, over }) => {
        setDragging(false);
        if (!over || active.id === over.id) return;
        const from = props.keys.indexOf(String(active.id));
        const to = props.keys.indexOf(String(over.id));
        if (from < 0 || to < 0) return;
        props.onReorder(arrayMove([...props.keys], from, to));
      }}
    >
      <SortableContext items={[...props.keys]} strategy={verticalListSortingStrategy}>
        {/* The virtual list paint-contains each row, which clips a row shifted out of its slot. */}
        <div
          className="contents data-reordering:[&_[style*=contain]]:[contain:none]!"
          data-reordering={dragging || undefined}
        >
          {props.children}
        </div>
      </SortableContext>
    </DndContext>
  );
}

function ModelListRowView(
  props: ModelListRowProps & {
    dragHandle?: ReactNode;
    rowRef?: Ref<HTMLDivElement>;
    rowStyle?: CSSProperties;
    dragging?: boolean;
  },
) {
  const gt = useGT();
  const model = {
    slug: props.slug,
    name: props.name,
    subProvider: props.subProvider,
  };

  const row = (
    <ComboboxItem
      hideIndicator
      selectedFill={false}
      index={props.index}
      value={modelPickerModelKey(props.instanceId, props.slug)}
      disabled={Boolean(props.disabledReason)}
      ref={props.rowRef}
      style={props.rowStyle}
      className={cn(
        "group relative w-full !min-w-0 max-w-full cursor-pointer",
        props.dragging && "z-10",
        props.disabledReason &&
          "data-disabled:pointer-events-auto data-disabled:cursor-not-allowed",
      )}
    >
      {props.dragging ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10 rounded-sm bg-popover shadow-md ring-1 ring-border"
        />
      ) : null}
      {props.dragHandle}
      {/* The logo names the provider; only a sub-provider needs a second line. */}
      <ProviderInstanceIcon
        driverKind={props.driverKind}
        displayName={props.providerDisplayName}
        accentColor={props.providerAccentColor}
        acpRegistryAgentId={props.acpRegistryAgentId}
        acpRegistryIconUrl={props.acpRegistryIconUrl}
        showBadge={props.showInstanceBadge}
        badgeText={props.providerBadgeText}
        className="h-4"
        size="compact"
        iconClassName="size-4"
        indicatorBackground="var(--popover)"
      />
      <div className="min-w-0 flex-1 text-left">
        <div className="flex min-w-0 items-center gap-2">
          <div
            className="line-clamp-2 min-w-0 text-sm font-normal leading-snug wrap-break-word"
            // Names the row in full on hover only when it is cut off.
            onPointerEnter={(event) => {
              const name = event.currentTarget;
              name.title = name.scrollHeight > name.clientHeight ? getDisplayModelName(model) : "";
            }}
          >
            {getDisplayModelName(model)}
            {/* The logo is decorative, so name the provider for screen readers. */}
            <span className="sr-only">
              , {props.providerDisplayName}
              {props.subProvider && !props.showSubProvider ? `, ${props.subProvider}` : null}
            </span>
          </div>
          {props.isSelected ? <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
          {props.showNewBadge ? (
            <span
              className="shrink-0 rounded border border-update/35 bg-update/15 px-0.5 py-px text-3xs font-bold uppercase leading-none tracking-wide text-update-foreground"
              aria-label={gt`New model`}
            >
              {gt({ context: "badge on a newly added model" })`New`}
            </span>
          ) : null}
          {props.unavailable ? (
            <Badge variant="outline" size="sm">
              <T context="badge on a model that cannot be selected">Unavailable</T>
            </Badge>
          ) : null}
        </div>
        {props.showSubProvider && props.subProvider ? (
          <div dir="auto" className="truncate text-xs leading-snug text-muted-foreground/70">
            {props.subProvider}
          </div>
        ) : null}
        {props.notice ? (
          <div
            className="mt-1 text-xs font-normal leading-snug text-muted-foreground wrap-break-word"
            dir={textDirection(props.notice)}
          >
            {props.notice}
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {props.limitLeft !== null ? (
          <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
            <svg
              aria-hidden="true"
              className="size-4"
              viewBox="0 0 16 16"
              fill="none"
              strokeWidth="2.5"
            >
              <circle cx="8" cy="8" r="6" className="stroke-border" />
              {props.limitLeft > 0 ? (
                <circle
                  cx="8"
                  cy="8"
                  r="6"
                  pathLength="100"
                  className={props.limitLeft < 50 ? "stroke-warning" : "stroke-info"}
                  strokeDasharray={`${props.limitLeft} 100`}
                  transform="rotate(-90 8 8)"
                  strokeLinecap="round"
                />
              ) : null}
            </svg>
            {gt`${{ remaining: props.limitLeft }}% left`}
          </span>
        ) : null}
        {props.effortLevels && props.onPickEffort ? (
          <ModelEffortBars
            levels={props.effortLevels}
            onPick={(level) => props.onPickEffort?.(props.instanceId, props.slug, level)}
          />
        ) : null}
        {props.jumpLabel ? (
          <span
            className={cn(
              "contents",
              props.effortLevels && "group-hover:hidden group-data-highlighted:hidden",
            )}
          >
            <Kbd>{props.jumpLabel}</Kbd>
          </span>
        ) : null}
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              onClick={(event) => {
                event.stopPropagation();
                props.onToggleFavorite(props.instanceId, props.slug);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape") event.stopPropagation();
              }}
              disabled={Boolean(props.disabledReason)}
              aria-label={props.isFavorite ? gt`Remove from favorites` : gt`Add to favorites`}
            >
              <StarIcon
                className={cn(
                  "size-3.5 sm:size-3",
                  props.isFavorite && "fill-current text-warning",
                  (!props.isFavorite || props.favoriteStarOnHover) &&
                    "opacity-0 group-hover:opacity-100 group-data-highlighted:opacity-100 in-focus-visible:opacity-100 pointer-coarse:opacity-100",
                )}
              />
            </Button>
          }
          label={props.isFavorite ? gt`Remove from favorites` : gt`Add to favorites`}
          align="center"
        />
      </div>
    </ComboboxItem>
  );

  if (!props.disabledReason) {
    return row;
  }

  return (
    <SharedTooltipTrigger
      render={row}
      label={props.disabledReason}
      side="left"
      align="center"
      disabled={false}
    />
  );
}
