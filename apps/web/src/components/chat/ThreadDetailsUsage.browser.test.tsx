import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ThreadDetailsContext, ThreadDetailsUsage } from "./ThreadDetailsUsage";

const checkedAt = "2026-12-18T12:00:00.000Z";
const email = "person@example.com";

const antigravity: ServerProvider = {
  instanceId: ProviderInstanceId.make("antigravity"),
  driver: ProviderDriverKind.make("antigravity"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt,
  models: [],
  slashCommands: [],
  skills: [],
};

it("names an HTTP quota account by its initials, never its email", async () => {
  await using _screen = await render(
    <div className="w-80">
      <ThreadDetailsUsage
        environmentId={EnvironmentId.make("primary")}
        providerInstanceId={antigravity.instanceId}
        model={null}
        cwd={null}
        sources={[
          {
            id: UsageLimitSourceId.make("hub"),
            kind: "http",
            label: "Hub",
            checkedAt,
            accounts: [],
            quotaAccounts: [
              {
                id: "account",
                label: email,
                providerInstanceId: antigravity.instanceId,
                windows: [
                  {
                    id: "weekly",
                    kind: "weekly",
                    label: "Weekly",
                    usedPercent: 40,
                    resetsAt: "2099-01-01T00:00:00.000Z",
                  },
                ],
              },
            ],
          },
        ]}
      />
    </div>,
  );
  const chip = page.getByRole("img", { name: "Account PE" });
  await expect.element(chip).toBeVisible();
  expect(document.body.innerHTML).not.toContain(email);

  await expect.element(page.getByRole("link", { name: /Weekly/ })).toBeVisible();
  expect(
    page
      .getByRole("link", { name: /Weekly/ })
      .element()
      .getAttribute("aria-label"),
  ).toContain("Account PE");
  expect(document.body.innerHTML).not.toContain(email);
});

it("shows the session and general weekly limits, and folds the others", async () => {
  localStorage.clear();
  const window = (id: string, kind: "session" | "weekly" | "other", label: string) => ({
    id,
    kind,
    label,
    usedPercent: 38,
    resetsAt: "2099-01-01T00:00:00.000Z",
  });
  await using _screen = await render(
    <div className="w-80">
      <ThreadDetailsUsage
        environmentId={EnvironmentId.make("primary")}
        providerInstanceId={antigravity.instanceId}
        model={null}
        cwd={null}
        sources={[
          {
            id: UsageLimitSourceId.make("hub"),
            kind: "http",
            label: "Hub",
            checkedAt,
            accounts: [],
            quotaAccounts: [
              {
                id: "account",
                label: "Work",
                providerInstanceId: antigravity.instanceId,
                windows: [
                  window("session", "session", "Session"),
                  window("images", "other", "Images"),
                  window("weekly", "weekly", "Weekly"),
                ],
              },
            ],
          },
        ]}
      />
    </div>,
  );
  const rows = page.getByRole("link");
  await expect.element(rows.first()).toHaveAccessibleName(/^Session: 62% left/);
  await expect.element(rows.nth(1)).toHaveAccessibleName(/^Weekly: 62% left/);
  expect(rows.all()).toHaveLength(2);
  // The unfold button sits on one row and must not shift its bar.
  const barLefts = rows
    .all()
    .map(
      (row) =>
        row.element().querySelector("svg[viewBox='0 0 110 8']")!.getBoundingClientRect().left,
    );
  expect(new Set(barLefts).size).toBe(1);

  await page.getByRole("button", { name: /^Show all/ }).click();
  await expect.element(rows.nth(2)).toHaveAccessibleName(/^Images: 62% left/);
  await page.getByRole("button", { name: /^Hide other/ }).click();
  await expect.element(page.getByRole("link", { name: /^Images/ })).not.toBeInTheDocument();
});

it.each([
  ["17.5rem", "stacks"],
  ["24rem", "shares a row"],
])("at %s speed and cache %s without cutting a label", async (width, layout) => {
  await using screen = await render(
    <div style={{ width }}>
      <ThreadDetailsContext
        usage={{
          usedTokens: 184_000,
          maxTokens: 200_000,
          inputTokens: 180_000,
          cachedInputTokens: 170_000,
          outputTokens: 4_000,
          autoCompactThreshold: 190_000,
          remainingTokens: 16_000,
          usedPercentage: 92,
          remainingPercentage: 8,
          updatedAt: checkedAt,
        }}
        stats={{ tokensPerSecond: 140, cacheHitPercent: 100 }}
      />
    </div>,
  );
  const speed = screen.getByRole("img", { name: /^Speed: 140 tok\/s/ });
  const cache = screen.getByRole("img", { name: /^Cache: 100%/ });
  await expect.element(speed).toHaveTextContent("Speed140 tok/s");
  const [speedBox, cacheBox] = [speed, cache].map((row) => row.element().getBoundingClientRect());
  if (layout === "stacks") expect(cacheBox!.top).toBeGreaterThan(speedBox!.top);
  else expect(cacheBox!.top).toBe(speedBox!.top);
  for (const row of [speed, cache]) {
    const label = [...row.element().querySelectorAll(".truncate")].at(-1)!;
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
  }
});
