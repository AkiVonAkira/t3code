import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resetCreditChoices } from "@t3tools/shared/usageLimitsCopy";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ResetCreditDialog } from "./UsageLimits";

const choice = resetCreditChoices(
  {
    availableCount: 1,
    nextCreditId: "holiday",
    options: [
      {
        creditId: "holiday",
        label: "Full reset",
        description: "Refills your 5-hour and weekly limits.",
        availableCount: 1,
      },
    ],
  },
  { instanceId: ProviderInstanceId.make("claudeAgent") },
  Date.parse("2026-12-24T12:00:00Z"),
)[0]!;

const dialog = (keyPrompt: "missing" | "wrong" | null, onConfirm: (key?: string) => void) => (
  <ResetCreditDialog
    open
    onOpenChange={() => {}}
    choice={choice}
    onConfirm={onConfirm}
    keyPrompt={keyPrompt}
  />
);

it("confirms without a key field until the hub asks for one", async () => {
  const onConfirm = vi.fn();
  await using _screen = await render(dialog(null, onConfirm));
  await page.getByRole("button", { name: "Use credit" }).click();
  expect(onConfirm).toHaveBeenCalledWith();
  expect(page.getByLabelText("cpaxi access key").query()).toBeNull();
});

it("asks for the access key, passes it on trimmed, and empties the field", async () => {
  const onConfirm = vi.fn();
  await using screen = await render(dialog("missing", onConfirm));
  await expect
    .element(page.getByText("This cpaxi hub needs an access key to use a reset."))
    .toBeVisible();
  await page.getByRole("button", { name: "Use credit" }).click();
  expect(onConfirm).not.toHaveBeenCalled();

  await page.getByLabelText("cpaxi access key").fill(" right-key ");
  await page.getByRole("button", { name: "Use credit" }).click();
  expect(onConfirm).toHaveBeenCalledWith("right-key");
  await expect.element(page.getByLabelText("cpaxi access key")).toHaveValue("");

  await screen.rerender(dialog("wrong", onConfirm));
  await expect
    .element(page.getByText("cpaxi does not know that access key. Enter it again."))
    .toBeVisible();
});
