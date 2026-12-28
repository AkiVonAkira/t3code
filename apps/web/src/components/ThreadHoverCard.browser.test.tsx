import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { BranchMismatchCard } from "./hoverCards/BranchMismatchCard";
import { ThreadHoverCard } from "./ThreadHoverCard";

it("lays a right-to-left thread title out right to left", async () => {
  const title = "إصلاح صفحة تسجيل الدخول في التطبيق";
  await using screen = await render(
    <ThreadHoverCard title={title}>
      <div>details</div>
    </ThreadHoverCard>,
  );

  await expect.element(screen.getByText(title)).toHaveAttribute("dir", "rtl");
});

it("keeps long branch names inside the card, with each branch's label still readable", async () => {
  const segment = "a-branch-name-that-keeps-going-";
  await using screen = await render(
    <div data-testid="card" className="w-fit">
      <BranchMismatchCard
        threadBranch={`feature/${segment.repeat(4)}thread`}
        currentBranch={`feature/${segment.repeat(4)}checkout`}
      />
    </div>,
  );

  const card = screen.getByTestId("card").element().getBoundingClientRect();
  expect(card.width).toBeLessThanOrEqual(320);
  for (const label of ["Thread", "Checked out"]) {
    const trailing = screen.getByText(label, { exact: true });
    await expect.element(trailing).toBeVisible();
    expect(trailing.element().getBoundingClientRect().right).toBeLessThanOrEqual(card.right);
  }
});
