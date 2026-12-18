import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ThreadDetailsUsage } from "./ThreadDetailsUsage";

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
        providers={[antigravity]}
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

  await page.getByRole("button", { expanded: false }).click();
  await expect.element(page.getByRole("link", { name: /Weekly/ })).toBeVisible();
  expect(
    page
      .getByRole("link", { name: /Weekly/ })
      .element()
      .getAttribute("aria-label"),
  ).toContain("Account PE");
  expect(document.body.innerHTML).not.toContain(email);
});
