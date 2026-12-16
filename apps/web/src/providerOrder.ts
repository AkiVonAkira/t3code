import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderModelPreferences, ServerSettingsPatch } from "@t3tools/contracts/settings";

// Stock servers drop settings fields they do not know, so the saved provider order lives in a
// reserved providerModelPreferences entry whose modelOrder lists instance ids.
const PROVIDER_ORDER_ENTRY = ProviderInstanceId.make("t3-fork-provider-order");
// Limits also orders drivers that only a usage source reports, which have no instance to rank.
const DRIVER_ORDER_ENTRY = ProviderInstanceId.make("t3-fork-driver-order");

type ModelPreferencesByProvider = typeof ProviderModelPreferences.Type;

export function savedProviderOrder(
  preferences: ModelPreferencesByProvider | null | undefined,
): ReadonlyArray<string> {
  return preferences?.[PROVIDER_ORDER_ENTRY]?.modelOrder ?? [];
}

/** Saves `visible` as the order and keeps saved ids that are not shown after it. */
export function providerOrderPatch(
  visible: ReadonlyArray<string>,
  preferences: ModelPreferencesByProvider | null | undefined,
): ServerSettingsPatch {
  const shown = new Set(visible);
  return {
    setProviderModelOrder: {
      provider: PROVIDER_ORDER_ENTRY,
      modelOrder: [...visible, ...savedProviderOrder(preferences).filter((id) => !shown.has(id))],
    },
  };
}

/** Saves the Limits page's driver order, including drivers with no provider instance. */
export function driverOrderPatch(driverOrder: ReadonlyArray<string>): ServerSettingsPatch {
  return {
    setProviderModelOrder: { provider: DRIVER_ORDER_ENTRY, modelOrder: [...driverOrder] },
  };
}

/** Listed items first, in `order`; the rest keep their relative order after them. */
export function sortByProviderOrder<T>(
  items: ReadonlyArray<T>,
  order: ReadonlyArray<string>,
  idOf: (item: T) => string,
): ReadonlyArray<T> {
  if (order.length === 0) return items;
  const rank = new Map(order.map((id, index) => [id, index] as const));
  return items
    .map((item, index) => ({ item, index, rank: rank.get(idOf(item)) ?? order.length + index }))
    .toSorted((left, right) => left.rank - right.rank)
    .map(({ item }) => item);
}

/** Drivers in the order each environment's saved provider order first names one of them. */
export function providerDriverOrder(
  presentations: Iterable<
    readonly [
      unknown,
      {
        readonly serverConfig: {
          readonly providers: ReadonlyArray<ServerProvider>;
          readonly settings?: {
            readonly providerModelPreferences: ModelPreferencesByProvider | null;
          };
        } | null;
      },
    ]
  >,
): ReadonlyArray<string> {
  const drivers = new Set<string>();
  for (const [, presentation] of presentations) {
    for (const driver of presentation.serverConfig?.settings?.providerModelPreferences?.[
      DRIVER_ORDER_ENTRY
    ]?.modelOrder ?? []) {
      drivers.add(driver);
    }
  }
  for (const [, presentation] of presentations) {
    const config = presentation.serverConfig;
    if (!config) continue;
    const driverByInstance = new Map(
      config.providers.map((provider) => [provider.instanceId as string, provider.driver]),
    );
    for (const instanceId of savedProviderOrder(config.settings?.providerModelPreferences)) {
      const driver = driverByInstance.get(instanceId);
      if (driver !== undefined) drivers.add(driver);
    }
  }
  return [...drivers];
}

/**
 * Moves instances into `driverOrder`, one driver's instances together, using only the positions
 * those drivers already hold. Drivers it does not name keep their places.
 */
export function reorderInstancesByDriver(
  instances: ReadonlyArray<{ readonly id: string; readonly driver: string }>,
  driverOrder: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const named = new Set(driverOrder);
  const moved = driverOrder.flatMap((driver) =>
    instances.filter((instance) => instance.driver === driver),
  );
  let next = 0;
  return instances.map((instance) =>
    named.has(instance.driver) ? (moved[next++] as (typeof moved)[number]).id : instance.id,
  );
}
