import { Toolbar } from "@base-ui/react/toolbar";
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { restrictToHorizontalAxis, restrictToParentElement } from "@dnd-kit/modifiers";
import {
  arrayMove,
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS as DndCSS } from "@dnd-kit/utilities";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent,
  memo,
  type PointerEvent,
  type Ref,
  type SetStateAction,
  useRef,
  useState,
} from "react";
import { msg, T, useMessages } from "gt-react";
import { PlusIcon, StarIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { unpreventedPointerDown } from "./ModelListRow";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";

function describeUnavailableInstance(
  entry: ProviderInstanceEntry,
  resolve: MessageResolver,
): string {
  const label = entry.displayName;
  // An unavailable instance (a driver this build lacks or the policy leaves out) says why instead.
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return resolve(msg`${{ label }}: Disabled in settings.`);
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  const message = entry.snapshot.message?.trim();
  if (message) {
    return resolve(
      entry.status === "error"
        ? msg`${{ label }}: Unavailable. ${{ message }}`
        : entry.status === "warning"
          ? msg`${{ label }}: Limited. ${{ message }}`
          : msg`${{ label }}: Not ready. ${{ message }}`,
    );
  }
  return resolve(
    entry.status === "error"
      ? msg`${{ label }}: Unavailable.`
      : entry.status === "warning"
        ? msg`${{ label }}: Limited.`
        : msg`${{ label }}: Not ready.`,
  );
}

const PICKER_TOOLTIP_SIDE = "bottom" as const;
const PICKER_TOOLTIP_SIDE_OFFSET = 6;
const RAIL_BUTTON_CLASS_NAME =
  "relative isolate flex h-8 w-8.5 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none aria-pressed:bg-primary/30 forced-colors:aria-pressed:outline-2 forced-colors:aria-pressed:outline-solid forced-colors:aria-pressed:-outline-offset-2";

type ModelPickerSidebarItemProps = {
  entry: ProviderInstanceEntry;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  badgeText: string | undefined;
  selected: boolean;
  hovered: boolean;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  getDisabledInstanceTooltip: ((entry: ProviderInstanceEntry) => string) | undefined;
  messageResolver: MessageResolver;
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
  setHoveredInstanceId: Dispatch<SetStateAction<ProviderInstanceId | null>>;
  /** Set inside the sortable rail: the tab drags and moves with Alt+Left/Right. */
  onMoveBy?: ((instanceId: ProviderInstanceId, step: -1 | 1) => void) | undefined;
};

const ModelPickerSidebarItem = memo(function ModelPickerSidebarItem(
  props: ModelPickerSidebarItemProps,
) {
  return props.onMoveBy ? (
    <SortableModelPickerSidebarItem {...props} onMoveBy={props.onMoveBy} />
  ) : (
    <ModelPickerSidebarItemView {...props} />
  );
});

function SortableModelPickerSidebarItem(
  props: ModelPickerSidebarItemProps & {
    onMoveBy: NonNullable<ModelPickerSidebarItemProps["onMoveBy"]>;
  },
) {
  const { instanceId } = props.entry;
  const sortable = useSortable({ id: instanceId });
  const sortablePointerDown = sortable.listeners?.onPointerDown;
  return (
    <ModelPickerSidebarItemView
      {...props}
      itemRef={sortable.setNodeRef}
      buttonRef={sortable.setActivatorNodeRef}
      itemStyle={{
        transform: DndCSS.Translate.toString(sortable.transform),
        transition: sortable.transition,
      }}
      dragging={sortable.isDragging}
      onButtonPointerDown={(event) => sortablePointerDown?.(unpreventedPointerDown(event))}
      onButtonKeyDown={(event) => {
        if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
        event.preventDefault();
        event.stopPropagation();
        (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
        props.onMoveBy(instanceId, event.key === "ArrowLeft" ? -1 : 1);
      }}
    />
  );
}

function ModelPickerSidebarItemView(
  props: ModelPickerSidebarItemProps & {
    itemRef?: Ref<HTMLDivElement>;
    buttonRef?: (element: HTMLElement | null) => void;
    itemStyle?: CSSProperties;
    dragging?: boolean;
    onButtonPointerDown?: (event: PointerEvent<HTMLElement>) => void;
    onButtonKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  },
) {
  const isUnavailable = !isProviderInstancePickerReady(props.entry);
  const isContextDisabled = props.disabledInstanceIds?.has(props.entry.instanceId) ?? false;
  const unavailableSelectionIsReachable =
    props.selectableUnavailableInstanceIds?.has(props.entry.instanceId) ?? false;
  const isDisabled = (isUnavailable && !unavailableSelectionIsReachable) || isContextDisabled;
  const showInstanceBadge = shouldShowInstanceBadge(props.entry, props.instanceEntries);
  const tooltip = isUnavailable
    ? describeUnavailableInstance(props.entry, props.messageResolver)
    : isContextDisabled
      ? (props.getDisabledInstanceTooltip?.(props.entry) ?? props.entry.displayName)
      : props.entry.displayName;

  const button = (
    <Toolbar.Button
      ref={props.buttonRef}
      {...(props.onMoveBy ? { "aria-keyshortcuts": "Alt+ArrowLeft Alt+ArrowRight" } : {})}
      onPointerDown={props.onButtonPointerDown}
      onKeyDown={props.onButtonKeyDown}
      className={cn(
        RAIL_BUTTON_CLASS_NAME,
        isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
      )}
      data-provider-accent-color={props.entry.accentColor}
      onClick={() => !isDisabled && props.onSelectInstance(props.entry.instanceId)}
      onMouseEnter={() => props.setHoveredInstanceId(props.entry.instanceId)}
      onMouseLeave={() =>
        props.setHoveredInstanceId((current) =>
          current === props.entry.instanceId ? null : current,
        )
      }
      onFocus={() => props.setHoveredInstanceId(props.entry.instanceId)}
      onBlur={() =>
        props.setHoveredInstanceId((current) =>
          current === props.entry.instanceId ? null : current,
        )
      }
      disabled={isDisabled}
      focusableWhenDisabled={!isDisabled}
      aria-pressed={props.selected}
      type="button"
      aria-label={isUnavailable || isContextDisabled ? tooltip : props.entry.displayName}
    >
      <ProviderInstanceIcon
        driverKind={props.entry.driverKind}
        displayName={props.entry.displayName}
        accentColor={props.entry.accentColor}
        acpRegistryAgentId={props.entry.acpRegistryAgentId}
        acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
        showBadge={showInstanceBadge}
        badgeText={props.badgeText}
        className="size-5 z-30"
        iconClassName="size-4.5"
        indicatorBackground={
          props.hovered && !isDisabled
            ? "var(--muted)"
            : props.selected
              ? "var(--background)"
              : "color-mix(in oklab, var(--muted) 30%, transparent)"
        }
      />
    </Toolbar.Button>
  );

  const trigger = isDisabled ? <span className="relative block">{button}</span> : button;

  return (
    <div
      ref={props.itemRef}
      style={props.itemStyle}
      className={cn("relative shrink-0", props.dragging && "z-10")}
      data-model-picker-provider={props.entry.instanceId}
    >
      <Tooltip>
        <TooltipTrigger render={trigger} />
        <TooltipPopup
          side={PICKER_TOOLTIP_SIDE}
          sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
          align="center"
        >
          {tooltip}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

export const ModelPickerSidebar = memo(function ModelPickerSidebar(props: {
  selectedInstanceId: ProviderInstanceId | "favorites";
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
  onFocusSearch: () => void;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  /** Resolved over the picker's full instance list, so the rail matches the rows and trigger. */
  badgeTextByInstanceId: ReadonlyMap<ProviderInstanceId, string>;
  showFavorites?: boolean;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
  /** Pins an Add provider action after the scrolling provider list. */
  onAddProvider?: () => void;
  /** Lets the provider tabs drag, or move with Alt+Left/Right, into a new order. */
  onReorder?: (instanceIds: ReadonlyArray<string>) => void;
}) {
  const m = useMessages();
  const [hoveredInstanceId, setHoveredInstanceId] = useState<ProviderInstanceId | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const { onReorder } = props;
  const ids = props.instanceEntries.map((entry) => entry.instanceId as string);
  const reorderable = onReorder !== undefined && ids.length > 1;
  const moveBy = (instanceId: ProviderInstanceId, step: -1 | 1) => {
    const from = ids.indexOf(instanceId);
    const to = from + step;
    if (!onReorder || from < 0 || to < 0 || to >= ids.length) return;
    onReorder(arrayMove(ids, from, to));
    // The rail re-renders the tab in its new place; keep the keyboard on it.
    requestAnimationFrame(() =>
      railRef.current
        ?.querySelector<HTMLElement>(
          `[data-model-picker-provider="${CSS.escape(instanceId)}"] button`,
        )
        ?.focus({ preventScroll: true }),
    );
  };
  const items = props.instanceEntries.map((entry) => (
    <ModelPickerSidebarItem
      key={entry.instanceId}
      entry={entry}
      instanceEntries={props.instanceEntries}
      badgeText={props.badgeTextByInstanceId.get(entry.instanceId)}
      selected={props.selectedInstanceId === entry.instanceId}
      hovered={hoveredInstanceId === entry.instanceId}
      disabledInstanceIds={props.disabledInstanceIds}
      selectableUnavailableInstanceIds={props.selectableUnavailableInstanceIds}
      getDisabledInstanceTooltip={props.getDisabledInstanceTooltip}
      messageResolver={m}
      onSelectInstance={props.onSelectInstance}
      setHoveredInstanceId={setHoveredInstanceId}
      onMoveBy={reorderable ? moveBy : undefined}
    />
  ));
  const showFavorites = props.showFavorites ?? true;
  return (
    <Toolbar.Root
      className="flex shrink-0 items-center gap-0.5 px-2 pt-1.5 pb-1"
      data-model-picker-sidebar="true"
      aria-label={m(msg("Providers"))}
      orientation="horizontal"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          props.onFocusSearch();
        }
      }}
    >
      <div className="min-w-0 flex-1 overflow-x-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="flex items-center gap-0.5">
          {showFavorites ? (
            <div className="relative shrink-0" data-model-picker-provider="favorites">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Toolbar.Button
                      className={RAIL_BUTTON_CLASS_NAME}
                      onClick={() => props.onSelectInstance("favorites")}
                      type="button"
                      aria-label={m(msg("Favorites"))}
                      aria-pressed={props.selectedInstanceId === "favorites"}
                    >
                      <StarIcon className="size-4.5 shrink-0 fill-current" aria-hidden />
                    </Toolbar.Button>
                  }
                />
                <TooltipPopup
                  side={PICKER_TOOLTIP_SIDE}
                  sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
                  align="center"
                >
                  <T>Favorites</T>
                </TooltipPopup>
              </Tooltip>
            </div>
          ) : null}

          {reorderable ? (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              modifiers={[restrictToHorizontalAxis, restrictToParentElement]}
              onDragEnd={({ active, over }) => {
                if (!over || active.id === over.id) return;
                const from = ids.indexOf(String(active.id));
                const to = ids.indexOf(String(over.id));
                if (from >= 0 && to >= 0) onReorder(arrayMove(ids, from, to));
              }}
            >
              <SortableContext items={ids} strategy={horizontalListSortingStrategy}>
                <div ref={railRef} className="flex items-center gap-0.5">
                  {items}
                </div>
              </SortableContext>
            </DndContext>
          ) : (
            items
          )}
        </div>
      </div>
      {props.onAddProvider ? (
        <div className="ms-auto shrink-0">
          <Tooltip>
            <TooltipTrigger
              render={
                <Toolbar.Button
                  className={cn(
                    RAIL_BUTTON_CLASS_NAME,
                    "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
                  )}
                  onClick={props.onAddProvider}
                  type="button"
                  aria-label={m(msg("Add provider"))}
                >
                  <PlusIcon className="size-4.5 shrink-0" aria-hidden />
                </Toolbar.Button>
              }
            />
            <TooltipPopup
              side={PICKER_TOOLTIP_SIDE}
              sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
              align="center"
            >
              <T>Add provider</T>
            </TooltipPopup>
          </Tooltip>
        </div>
      ) : null}
    </Toolbar.Root>
  );
});
