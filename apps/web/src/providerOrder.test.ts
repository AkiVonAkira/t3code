import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  driverOrderPatch,
  providerDriverOrder,
  providerOrderPatch,
  reorderInstancesByDriver,
  savedProviderOrder,
  sortByProviderOrder,
} from "./providerOrder";

const ORDER_ENTRY = ProviderInstanceId.make("t3-fork-provider-order");
const preferences = (order: string[]) => ({
  [ORDER_ENTRY]: { hiddenModels: [], modelOrder: order },
});

describe("provider order", () => {
  it("saves through setProviderModelOrder and keeps hidden ids after the shown ones", () => {
    expect(
      providerOrderPatch(["codex", "claudeAgent"], preferences(["claudeAgent", "qwen"])),
    ).toEqual({
      setProviderModelOrder: {
        provider: ORDER_ENTRY,
        modelOrder: ["codex", "claudeAgent", "qwen"],
      },
    });
    expect(savedProviderOrder(preferences(["codex"]))).toEqual(["codex"]);
    expect(savedProviderOrder(null)).toEqual([]);
  });

  it("puts listed items first and keeps the rest in their original order", () => {
    expect(
      sortByProviderOrder(
        ["claudeAgent", "qwen", "codex", "grok"],
        ["codex", "claudeAgent"],
        (id) => id,
      ),
    ).toEqual(["codex", "claudeAgent", "qwen", "grok"]);
  });

  it("orders Limits drivers by the saved instance order", () => {
    const provider = (instanceId: string, driver: string) =>
      ({
        instanceId: ProviderInstanceId.make(instanceId),
        driver: ProviderDriverKind.make(driver),
      }) as never;
    const presentations = new Map([
      [
        "env",
        {
          serverConfig: {
            providers: [provider("claudeAgent", "claudeAgent"), provider("codex-work", "codex")],
            settings: { providerModelPreferences: preferences(["codex-work", "claudeAgent"]) },
          },
        },
      ],
    ]);
    expect(providerDriverOrder(presentations)).toEqual(["codex", "claudeAgent"]);
  });

  it("keeps a saved driver order for drivers that only a usage source reports", () => {
    const { setProviderModelOrder } = driverOrderPatch(["antigravity", "codex", "claudeAgent"]);
    const presentations = new Map([
      [
        "env",
        {
          serverConfig: {
            providers: [],
            settings: {
              providerModelPreferences: {
                ...preferences([]),
                [setProviderModelOrder!.provider]: {
                  hiddenModels: [],
                  modelOrder: setProviderModelOrder!.modelOrder,
                },
              },
            },
          },
        },
      ],
    ]);
    expect(providerDriverOrder(presentations)).toEqual(["antigravity", "codex", "claudeAgent"]);
  });
});

describe("reorderInstancesByDriver", () => {
  it("swaps drivers in the slots they hold and leaves other providers in place", () => {
    const instances = [
      { id: "claudeAgent", driver: "claudeAgent" },
      { id: "qwen", driver: "qwen" },
      { id: "codex", driver: "codex" },
      { id: "codex-work", driver: "codex" },
    ];
    expect(reorderInstancesByDriver(instances, ["codex", "claudeAgent"])).toEqual([
      "codex",
      "qwen",
      "codex-work",
      "claudeAgent",
    ]);
  });
});
