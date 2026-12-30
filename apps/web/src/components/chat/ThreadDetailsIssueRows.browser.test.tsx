import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind, type ThreadIssueLink } from "@t3tools/contracts/issue";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { ThreadDetailsIssueRows } from "./ThreadDetailsIssueRows";

it("lays a right-to-left linked issue title out right to left, with its key under it", async () => {
  const title = "إصلاح تحميل الصور في صفحة الإعدادات (v2)";
  const link = {
    tracker: IssueTrackerKind.make("github"),
    host: "github.com",
    scope: "owner/repo",
    key: "7",
    projectId: ProjectId.make("project"),
    url: "https://github.com/owner/repo/issues/7",
    source: "manual",
    linkedAt: "2026-12-01T00:00:00.000Z",
    displayKey: "#7",
    title,
  } as ThreadIssueLink;
  await using screen = await render(
    <ThreadDetailsIssueRows
      links={[link]}
      threadRef={{
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
      }}
    />,
  );
  const titleText = screen.getByText(title, { exact: true });
  await expect.element(titleText).toHaveAttribute("dir", "rtl");
  const key = screen.getByText("#7", { exact: true }).element().getBoundingClientRect();
  expect(key.top).toBeGreaterThanOrEqual(titleText.element().getBoundingClientRect().bottom - 1);
});
