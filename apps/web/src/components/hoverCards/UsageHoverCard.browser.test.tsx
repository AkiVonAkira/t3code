import { RegistryContext } from "@effect/atom-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { environmentCatalog } from "../../connection/catalog";
import { environmentPresentations } from "../../state/presentation";
import { SidebarUsageRings } from "../sidebar/SidebarUsageRings";
import { useSidebarUsage } from "../sidebar/useSidebarUsage";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarProvider } from "../ui/sidebar";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";

function Rings() {
  const { summaries } = useSidebarUsage();
  return <SidebarUsageRings summaries={summaries} />;
}

it("forecasts both accounts' pooled refills and opens Limits from the usage ring", async () => {
  const checkedAt = "2026-03-01T10:00:00.000Z";
  using _now = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue(checkedAt.slice(0, 16));
  const account = (id: string, usedPercent: number, resetsAt: string) => ({
    id,
    driver: ProviderDriverKind.make("codex"),
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "primary",
          label: "5h window",
          kind: "session" as const,
          usedPercent,
          resetsAt,
          windowDurationMins: 300,
        },
      ],
      resetCredits: { availableCount: 1, nextCreditId: id },
    },
  });
  const presentations: LimitPresentations = new Map([
    [
      EnvironmentId.make("local"),
      {
        entry: { target: { label: "Local" } },
        serverConfig: {
          providers: [],
          usageLimitSources: [
            {
              id: UsageLimitSourceId.make("hub"),
              kind: "cliproxy",
              label: "cpaxi",
              checkedAt,
              accounts: [
                account("spare", 80, "2026-03-01T11:40:00.000Z"),
                account("main", 96, "2026-03-01T10:18:00.000Z"),
              ],
            },
          ],
        },
      },
    ],
  ]);
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        environmentCatalog.catalogAtom,
        AsyncResult.success({ isReady: true, entries: new Map() }),
        { skipInitialRun: true },
      ),
      Atom.initialValue<LimitPresentations>(
        environmentPresentations.presentationsWithProvidersAtom,
        presentations,
      ),
    ],
  });
  registry.mount(environmentPresentations.presentationsWithProvidersAtom);
  const saved = readUsagePagePreferences();
  using _cleanup = {
    [Symbol.dispose]() {
      registry.dispose();
      saveUsagePagePreferences(saved);
    },
  };
  saveUsagePagePreferences({ ...saved, metric: "tokens" });
  await using screen = await render(
    <RegistryContext value={registry}>
      <SharedTooltipProvider>
        <SidebarProvider>
          <ul className="mx-auto flex items-center">
            <Rings />
          </ul>
        </SidebarProvider>
      </SharedTooltipProvider>
    </RegistryContext>,
  );
  const ring = screen.getByRole("button", { name: "Codex usage" });
  await ring.hover();
  await expect.element(page.getByText("5h window · 12% left")).toBeVisible();
  await expect.element(page.getByText("Ahead of pace")).toBeVisible();
  await expect.element(page.getByText("in 18m")).toBeVisible();
  await expect.element(page.getByText("+48%")).toBeVisible();
  await expect.element(page.getByText("+40%")).toBeVisible();
  await expect.element(page.getByText("4%", { exact: true })).toBeVisible();
  await expect.element(page.getByText("20%", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/2 banked resets on cpaxi/)).toBeVisible();
  await userEvent.keyboard("{Tab}{Alt>}{ArrowDown}{/Alt}");
  await expect.element(page.getByRole("button", { name: "Open limits" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => screen.router?.state.location.pathname).toBe("/usage");
  expect(readUsagePagePreferences().metric).toBe("limits");
});
