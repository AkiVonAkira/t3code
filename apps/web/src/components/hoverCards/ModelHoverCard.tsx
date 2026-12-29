import { useAtomValue } from "@effect/atom-react";
import { buildTraitsTriggerDisplay } from "@t3tools/client-runtime/model-traits";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { withImplicitFastModeDefault } from "@t3tools/shared/model";
import { remainingPercent, windowLimitsModel } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { T, Var, useGT, useMessages } from "gt-react";
import { BoxIcon, TriangleAlertIcon, ZapIcon } from "lucide-react";
import { createContext, use, type ComponentProps } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { shortcutLabelForCommand } from "../../keybindings";
import { isProviderInstancePickerReady } from "../../providerInstances";
import { getProviderModelCapabilities } from "../../providerModels";
import { environmentPresentations } from "../../state/presentation";
import { resolveModelPickerSelectedModel } from "../chat/ModelPickerContent";
import type { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { getDisplayModelName } from "../chat/providerIconUtils";
import {
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "../chat/ThreadDetailsUsage.logic";
import { getTraitsSectionVisibility } from "../chat/TraitsPicker";
import { HoverCardFooter, HoverCardRow, ThreadHoverCard } from "../ThreadHoverCard";
import { useCachedAccountPlans } from "../usage/accountPlans";
import { QuotaBar } from "./QuotaBar";

export const ModelPickerContext = createContext<ComponentProps<typeof ProviderModelPicker> | null>(
  null,
);

export function ModelHoverCard() {
  const picker = use(ModelPickerContext);
  const gt = useGT();
  const m = useMessages();
  const environmentId = picker?.environmentId;
  const envProviders = useAtomValue(
    environmentPresentations.presentationsWithProvidersAtom,
    (presentations) =>
      environmentId ? (presentations.get(environmentId)?.serverConfig?.providers ?? null) : null,
  );
  const envSources = useAtomValue(
    environmentPresentations.presentationsWithProvidersAtom,
    (presentations) =>
      environmentId
        ? (presentations.get(environmentId)?.serverConfig?.usageLimitSources ?? null)
        : null,
  );
  const plans = useCachedAccountPlans();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  if (!picker) return null;
  const providers = envProviders ?? picker.instanceEntries.map((entry) => entry.snapshot);
  const sources = envSources ?? [];
  const shortcut =
    picker.keybindings && shortcutLabelForCommand(picker.keybindings, "modelPicker.toggle");
  const active: ModelSelection = picker.composerSelection ?? {
    instanceId: picker.activeInstanceId,
    model: picker.model,
  };
  const selections = picker.selectedModels ?? [active];
  return (
    <ThreadHoverCard
      title={gt`Next turn runs on`}
      footer={
        shortcut && (
          <HoverCardFooter>
            <T>
              Switch with{" "}
              <kbd className="font-mono text-2xs text-foreground">
                <Var>{shortcut}</Var>
              </kbd>
            </T>
          </HoverCardFooter>
        )
      }
    >
      <div className="grid max-h-[60vh] w-64 max-w-full gap-3 overflow-y-auto">
        {selections.length === 0 && gt`Choose models`}
        {selections.map((selection) => {
          const { instanceId, model } = selection;
          const entry = picker.instanceEntries.find(
            (candidate) => candidate.instanceId === instanceId,
          );
          const option = resolveModelPickerSelectedModel({
            driverKind: entry?.driverKind,
            model,
            options: picker.modelOptionsByInstance.get(instanceId) ?? [],
          });
          const slug = option?.slug ?? model;
          const available =
            entry &&
            slug &&
            isProviderInstancePickerReady(entry) &&
            !option?.isUnavailable &&
            !picker.getModelDisabledReason?.(instanceId, slug);
          const current = instanceId === active.instanceId && model === active.model;
          const selected =
            current && picker.composerSelection ? picker.composerSelection : selection;
          const traits =
            entry &&
            getTraitsSectionVisibility({
              provider: entry.driverKind,
              models: entry.models,
              model: slug,
              resolve: m,
              modelOptions: withImplicitFastModeDefault(
                getProviderModelCapabilities(entry.models, slug, entry.driverKind),
                selected.options,
              ),
            });
          const detail =
            (current && picker.triggerDetail) ||
            (traits &&
              buildTraitsTriggerDisplay(
                {
                  descriptors: traits.descriptors,
                  primarySelectDescriptorId: traits.primarySelectDescriptor?.id ?? null,
                  ultrathinkPromptControlled: traits.ultrathinkPromptControlled,
                  modelSelection: selected,
                },
                m,
              ).label);
          const resolved = resolveThreadDetailsLimits(
            instanceId,
            slug,
            providers,
            sources,
            now,
            plans,
          );
          const windows =
            resolved?.kind === "pool"
              ? resolved.windows
              : resolved && !limitsNotice(resolved.limits, m)
                ? resolved.limits.windows
                : [];
          const quotas = resolveThreadHttpQuotas(instanceId, sources);
          return (
            <section
              key={`${instanceId}:${model}`}
              className="grid grid-cols-[minmax(0,1fr)] gap-1.5"
            >
              <HoverCardRow
                icon={BoxIcon}
                trailing={
                  <span className="block max-w-28 truncate" dir="auto">
                    {entry?.displayName ?? instanceId}
                  </span>
                }
              >
                <span className="font-medium text-foreground">
                  {option ? getDisplayModelName(option) : model || gt`Choose model`}
                </span>
              </HoverCardRow>
              {available ? null : (
                <HoverCardRow icon={TriangleAlertIcon} tone="warning">
                  {gt`Unavailable`}
                </HoverCardRow>
              )}
              {detail ? (
                <HoverCardRow icon={ZapIcon}>
                  {detail}
                  {traits?.fastModeDescriptor?.currentValue === false &&
                    traits.descriptors.length > 1 && <> · {gt`Fast off`}</>}
                </HoverCardRow>
              ) : null}
              {windows
                .filter(
                  (window) =>
                    windowLimitsModel(window, slug) &&
                    ("members" in window ||
                      ((!window.modelIds || window.modelIds.includes(slug)) &&
                        (!window.providerIds ||
                          window.providerIds.includes(slug.split("/")[0] ?? "")))),
                )
                .map((window) => (
                  <QuotaBar
                    key={`${window.kind}:${window.id}`}
                    label={window.label}
                    remaining={
                      "members" in window ? window.remainingPercent : remainingPercent(window)
                    }
                  />
                ))}
              {quotas.map(({ key, window }) => (
                <QuotaBar key={key} label={window.label} remaining={remainingPercent(window)} />
              ))}
            </section>
          );
        })}
      </div>
    </ThreadHoverCard>
  );
}
