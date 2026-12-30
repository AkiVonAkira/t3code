import "~/index.css";
import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadFamily } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  commandSucceeds: false,
  relatedShells: [] as unknown[],
  remoteShells: new Map<string, { title: string }>(),
  connectedEnvironment: null as EnvironmentId | null,
  family: null as OrchestrationV2ThreadFamily | null,
  familyQuery: {},
  providers: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
  threadTitles: {} as Record<string, string>,
  threadTitlesLookup: "settled" as "settled" | "pending" | "failed",
  archivedThreads: [] as unknown[],
  providersAtom: {},
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) =>
    atom === null
      ? { data: null, isSuccess: false, isPending: false }
      : atom === state.familyQuery || state.threadTitlesLookup === "settled"
        ? {
            data: atom === state.familyQuery ? state.family : state.threadTitles,
            isSuccess: true,
            isPending: false,
            error: null,
          }
        : {
            data: null,
            isSuccess: false,
            isPending: state.threadTitlesLookup === "pending",
            error: state.threadTitlesLookup === "failed" ? "Lookup failed" : null,
          }) as never,
}));

vi.mock(import("../../state/orchestration"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      threadFamily: () => state.familyQuery as never,
    },
  };
});

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: ((atom: unknown) => (atom === state.providersAtom ? [] : null)) as never,
}));

vi.mock(import("../../state/server"), async (original) => ({
  ...(await original()),
  providersIgnoringCheckedAtAtom: (() => state.providersAtom) as never,
}));

vi.mock(import("../../state/entities"), () => ({
  useReopenedRemoteTasks: () => new Set(),
  useQuietThreadShell: ((ref: { environmentId: EnvironmentId; threadId: ThreadId } | null) =>
    ref ? (state.remoteShells.get(`${ref.environmentId}/${ref.threadId}`) ?? null) : null) as never,
  useQuietThreadShellSelector: ((
    ref: { environmentId: EnvironmentId; threadId: ThreadId } | null,
    select: (shell: { title: string } | null) => unknown,
  ) =>
    select(
      ref ? (state.remoteShells.get(`${ref.environmentId}/${ref.threadId}`) ?? null) : null,
    )) as never,
  useQuietThreadProjection: () => null,
  useThreadOutline: ((ref: unknown) =>
    ref === null ? null : { projection: state.projection }) as never,
  useThreadRelationshipShells: (() =>
    state.projection === null
      ? []
      : [(state.projection as { thread: unknown }).thread, ...state.relatedShells]) as never,
  useProjects: (() => []) as never,
  useThreadShell: (() => null) as never,
  useProject: ((ref: unknown) => (ref ? { title: "Workspace" } : null)) as never,
  useHiddenThreadKeys: (() => new Set()) as never,
  useAnyEnvironmentHiding: (() => false) as never,
  useExcludedSubagentIds: () => null,
  useThreadHasSubagents: (() => false) as never,
}));
vi.mock(import("../../state/environments"), () => ({
  // The click rule reads the client setting, whose module asks for these.
  useEnvironments: (() => []) as never,
  usePrimaryEnvironment: (() => null) as never,
  useEnvironmentLabel: ((id: EnvironmentId | null) =>
    id !== null && id === state.connectedEnvironment ? "Linked machine" : null) as never,
  useEnvironmentConnected: ((id: EnvironmentId | null) =>
    id !== null && id === state.connectedEnvironment) as never,
  useEnvironmentProvidersIgnoringCheckedAt: () => state.providers,
}));
vi.mock(import("../../state/peerLinks"), () => ({
  peerLinkEnvironment: { readThread: {} } as never,
  useLinkedEnvironments: (() => new Map()) as never,
}));
vi.mock(import("../../lib/archivedThreadsState"), () => ({
  useArchivedThreadSnapshots: (() => ({
    snapshots: [{ environmentId: "environment", snapshot: { threads: state.archivedThreads } }],
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => async () =>
    state.commandSucceeds
      ? AsyncResult.success(undefined)
      : AsyncResult.failure(Cause.fail(new Error("Connection lost")))) as never,
}));

import { scopeThreadRef } from "@t3tools/client-runtime/environment";

import { render } from "../../../test/render";
import { isMacPlatform } from "../../lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { ToastProvider } from "../ui/toast";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("fork");

function setup() {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  state.commandSucceeds = false;
  state.relatedShells = [];
  state.remoteShells.clear();
  state.connectedEnvironment = null;
  state.family = null;
  state.providers = new Map();
  state.threadTitles = { source: "Source" };
  state.threadTitlesLookup = "settled";
  state.archivedThreads = [];
  state.projection = {
    thread: {
      id: threadId,
      title: "Fork",
      activeProviderThreadId: null,
      lineage: { parentThreadId: ThreadId.make("source"), relationshipToParent: "fork" },
      forkedFrom: null,
    },
    runs: [{ id: "run", ordinal: 1, status: "completed" }],
    subagents: [],
    contextTransfers: [],
    providerThreads: [],
    providerSessions: [{ id: "session", status: "ready" }],
  };
}

it.each([["merge", "Could not merge back"]])(
  "clears the previous %s error after a successful retry",
  async (action, title) => {
    setup();
    await using screen = await render(
      <ToastProvider timeout={0}>
        <ThreadRelationshipsPanel
          environmentId={environmentId}
          threadId={threadId}
          showLineage
          showSideChats
        />
      </ToastProvider>,
      { router: "/environment/fork" },
    );

    const runAction = async () => {
      if (action === "merge") {
        await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
      } else {
        await screen.getByRole("button", { name: "More thread actions" }).click();
        await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
      }
    };

    await runAction();
    await expect.element(page.getByText(title, { exact: true })).toBeVisible();
    expect(screen.router?.state.location.pathname).toBe("/environment/fork");

    state.commandSucceeds = true;
    await runAction();

    await expect.element(page.getByText(title, { exact: true })).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe(
        action === "merge" ? "/environment/source" : "/environment/fork",
      );
    });
    if (action === "disconnect") {
      await expect
        .element(screen.getByRole("button", { name: "More thread actions" }))
        .toBeEnabled();
    }
  },
);

it("waits for the title lookup before showing a transfer whose thread has no shell", async () => {
  setup();
  const deletedSideChat = "deleted-side-chat";
  state.projection = {
    ...(state.projection as object),
    contextTransfers: [
      {
        sourceThreadId: threadId,
        targetThreadId: ThreadId.make(deletedSideChat),
        status: "completed",
      },
    ],
  };
  const panel = (
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />
  );

  state.threadTitlesLookup = "pending";
  const pending = await render(panel);
  await expect.element(pending.getByText("source", { exact: true })).toBeVisible();
  expect(pending.container.textContent).not.toContain(deletedSideChat);
  await pending[Symbol.asyncDispose]();

  state.threadTitlesLookup = "failed";
  await using failed = await render(panel);
  await expect.element(failed.getByText(deletedSideChat, { exact: true })).toBeVisible();
});

it("opens an idle child beside the thread, and in its place with the modifier", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("omitted-child");
  const environmentId = EnvironmentId.make("local");
  state.projection = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: childId,
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title: "Idle child",
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: projection.thread.updatedAt,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /^Finished, / }).click();
  const child = screen.getByRole("button", { name: /Idle child/ });
  await expect.element(child).toBeEnabled();
  const panelRef = scopeThreadRef(environmentId, projection.thread.id);
  const panel = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, panelRef);
  await child.click();
  expect(panel()).toMatchObject({
    isOpen: true,
    activeSurfaceId: "thread:omitted-child",
    surfaces: [{ kind: "thread", threadId: childId }],
  });
  expect(screen.router?.state.location.pathname).toBe("/");
  // Idle children can be omitted from the shell; the route loads the child's own detail.
  await child.click({ modifiers: [isMacPlatform(navigator.platform) ? "Meta" : "Control"] });
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/local/omitted-child"),
  );
  expect(panel().surfaces).toHaveLength(1);
});

it("lays a right-to-left parent thread title out right to left", async () => {
  setup();
  const parentTitle = "مراجعة صفحة الإعدادات قبل إطلاق النسخة الجديدة";
  state.threadTitles = { source: parentTitle };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />,
  );
  const title = screen.getByText(parentTitle, { exact: true });
  await expect.element(title).toBeVisible();
  expect(title.element().getAttribute("dir")).toBe("rtl");
});

it("lays a right-to-left title out right to left in the Lineage row tooltip", async () => {
  setup();
  const parentTitle = "مراجعة صفحة الإعدادات قبل إطلاق النسخة الجديدة (v2)";
  state.threadTitles = { source: parentTitle };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />,
  );
  await screen.getByText(parentTitle, { exact: true }).hover();
  const tooltipTitle = page.getByText(parentTitle, { exact: true }).last();
  await vi.waitFor(() => {
    expect(page.getByText(parentTitle, { exact: true }).all()).toHaveLength(2);
  });
  await expect.element(tooltipTitle).toBeVisible();
  expect(tooltipTitle.element().closest("button")).toBeNull();
  expect(tooltipTitle.element().getAttribute("dir")).toBe("rtl");
});

it("shows a queued follow-up to a linked-environment thread in that thread's one row", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const remoteChild = {
    environmentId: EnvironmentId.make("linked"),
    threadId: ThreadId.make("remote-thread"),
    label: "Linked machine",
  };
  const task = (id: string, status: string, startedAt: string, completedAt: string | null) => ({
    id: NodeId.make(id),
    threadId: projection.thread.id,
    runId: null,
    parentNodeId: NodeId.make("parent"),
    origin: "app_owned",
    createdBy: "agent",
    driver: "claudeAgent",
    providerInstanceId: projection.thread.providerInstanceId,
    providerThreadId: null,
    childThreadId: null,
    remoteChild,
    nativeTaskRef: null,
    prompt: id,
    title: "Remote work",
    model: null,
    status,
    result: null,
    startedAt: DateTime.makeUnsafe(startedAt),
    completedAt: completedAt === null ? null : DateTime.makeUnsafe(completedAt),
    updatedAt: DateTime.makeUnsafe(startedAt),
  });
  state.remoteShells.set("linked/remote-thread", { title: "Remote work" });
  state.projection = {
    ...projection,
    subagents: [
      task("delegate", "completed", "2026-12-17T12:45:00.000Z", "2026-12-17T13:10:59.000Z"),
      task("follow-up-1", "running", "2026-12-17T13:11:37.000Z", null),
      task("follow-up-2", "pending", "2026-12-17T13:15:09.000Z", null),
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Subagents, 1 running", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  // Finished stays collapsed, so every visible row is in the active group.
  expect(screen.getByRole("button", { name: /Remote work/ }).all()).toHaveLength(1);
});

it("shows a linked-environment task's model in its Lineage hover card", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const startedAt = DateTime.makeUnsafe("2026-12-17T12:45:00.000Z");
  state.remoteShells.set("linked/remote-thread", { title: "Remote work" });
  state.projection = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("delegate"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: null,
        remoteChild: {
          environmentId: EnvironmentId.make("linked"),
          threadId: ThreadId.make("remote-thread"),
          label: "Linked machine",
        },
        nativeTaskRef: null,
        prompt: "delegate",
        title: "Remote work",
        model: "gpt-remote-test",
        status: "running",
        result: null,
        startedAt,
        completedAt: null,
        updatedAt: startedAt,
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Remote work/ }).hover();
  await vi.waitFor(() => {
    const popup = document.querySelector("[data-slot='tooltip-popup']")?.textContent ?? "";
    expect(popup).toContain("gpt-remote-test");
    expect(popup).toContain("Read the thread on Linked machine");
  });
});

it("formats subagent tooltip previews as plain text and hides completion placeholders", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const completed = (id: string, title: string, result: string) => ({
    id: NodeId.make(id),
    threadId: projection.thread.id,
    runId: null,
    parentNodeId: NodeId.make("parent"),
    origin: "app_owned",
    createdBy: "agent",
    driver: "codex",
    providerInstanceId: projection.thread.providerInstanceId,
    providerThreadId: null,
    childThreadId: ThreadId.make(id),
    nativeTaskRef: null,
    prompt: title,
    title,
    model: null,
    status: "completed",
    result,
    startedAt: null,
    completedAt: projection.thread.updatedAt,
    updatedAt: projection.thread.updatedAt,
  });
  state.projection = {
    ...projection,
    subagents: [
      completed("md-child", "Markdown child", "## Heading\n**Result:** fixed `src/*.ts`"),
      completed("placeholder-child", "Placeholder child", "Child task ended with status completed"),
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /^Finished, / }).click();

  const waitForTooltip = async (title: string) => {
    let text = "";
    await vi.waitFor(() => {
      const popup = document.querySelector("[data-slot='tooltip-popup']");
      expect(popup?.textContent).toContain(title);
      text = popup?.textContent ?? "";
    });
    return text;
  };

  await screen.getByRole("button", { name: /Markdown child/ }).hover();
  const markdownTooltip = await waitForTooltip("Markdown child");
  expect(markdownTooltip).toContain("Heading Result: fixed src/*.ts");
  expect(markdownTooltip).not.toContain("## Heading");
  expect(markdownTooltip).not.toContain("**Result:**");

  await screen.getByRole("button", { name: /Placeholder child/ }).hover();
  const placeholderTooltip = await waitForTooltip("Placeholder child");
  expect(placeholderTooltip).not.toContain("Child task ended with status completed");
});

it("shows the parent thread model, project, branch and opening hint on hover", async () => {
  setup();
  const { thread } = makeThreadProjectionFixture();
  state.relatedShells = [
    {
      ...thread,
      id: ThreadId.make("source"),
      title: "Source",
      branch: "main",
      status: "idle",
      modelSelection: {
        ...thread.modelSelection,
        model: "atlas",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
      pullRequests: [
        {
          host: "github.com",
          repository: "example/workspace",
          number: 88,
          url: "https://github.com/example/workspace/pull/88",
          source: "manual",
          stack: null,
          snapshot: null,
          linkedAt: "2026-01-01T00:00:00Z",
        },
      ],
    },
  ];
  await using screen = await render(
    <div className="ms-auto w-64">
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats
      />
    </div>,
  );
  await screen.getByText("Source", { exact: true }).hover();
  await expect.element(page.getByText("Open parent thread in this chat")).toBeVisible();
  await expect.element(page.getByText(/atlas/i)).toBeVisible();
  await expect.element(page.getByText(/high/)).toBeVisible();
  await expect.element(page.getByText("Workspace")).toBeVisible();
  await expect.element(page.getByText("main")).toBeVisible();
  await expect.element(page.getByText("#88")).toBeVisible();
});

const sideChat = (id: string, title: string, status: string) => {
  const { thread } = makeThreadProjectionFixture();
  return {
    ...thread,
    id: ThreadId.make(id),
    title,
    status,
    activityRunStatus: null,
    lineage: {
      ...thread.lineage,
      parentThreadId: threadId,
      relationshipToParent: "fork",
      sideChat: true,
    },
    forkedFrom: null,
  };
};

it("lists running work first and folds finished agents and chats under one line", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const agent = (id: string, title: string, status: string) => ({
    id: NodeId.make(id),
    threadId,
    runId: null,
    parentNodeId: NodeId.make("parent"),
    origin: "app_owned",
    createdBy: "agent",
    driver: "codex",
    providerInstanceId: projection.thread.providerInstanceId,
    providerThreadId: null,
    childThreadId: ThreadId.make(id),
    nativeTaskRef: null,
    prompt: title,
    title,
    model: null,
    status,
    result: null,
    startedAt: null,
    completedAt: null,
    updatedAt: projection.thread.updatedAt,
  });
  state.projection = {
    ...(state.projection as object),
    subagents: [
      agent("a", "Look at small screens", "completed"),
      agent("b", "Write time zone tests", "completed"),
      agent("c", "Queued work", "pending"),
      agent("d", "Check tide tables", "running"),
    ],
  };
  state.relatedShells = [
    sideChat("done", "Which time zone wins?", "completed"),
    sideChat("busy", "Should the chart start at midnight?", "running"),
  ];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />,
  );
  const list = (name: string) => screen.getByRole("list", { name });
  await expect.element(list("Subagents, 1 running")).toBeVisible();
  expect(
    list("Subagents, 1 running")
      .getByRole("listitem")
      .all()
      .map((row) => row.element().textContent),
  ).toEqual([expect.stringContaining("Check tide tables"), expect.stringContaining("Queued work")]);
  await expect
    .element(list("Side chats, 1 running").getByText("Should the chart start at midnight?"))
    .toBeVisible();

  const finished = screen.getByRole("button", { name: "Finished, 2 agents and 1 chat 3" });
  await expect.element(finished).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("Which time zone wins?")).not.toBeInTheDocument();
  await finished.click();
  expect(list("Finished, 2 agents and 1 chat").getByRole("listitem").all()).toHaveLength(3);
});

it.each(["completed", "rolled_back"] as const)(
  "folds one %s side chat under a line that names only chats",
  async (status) => {
    setup();
    state.relatedShells = [sideChat("quiet", "Which time zone wins?", status)];
    await using screen = await render(
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage={false}
        showSideChats
      />,
    );
    const fold = screen.getByRole("button", { name: "Finished, 1 chat 1" });
    await expect.element(fold).toHaveAttribute("aria-expanded", "false");
    const chat = screen.getByRole("button", { name: /Which time zone wins/ });
    await fold.click();
    await expect.element(chat).toBeVisible();
    await fold.click();
    await expect.element(chat).not.toBeInTheDocument();
  },
);

it("keeps Disconnect reachable when the only related threads are side chats the card hides", async () => {
  setup();
  const projection = state.projection as { thread: object };
  state.projection = {
    ...projection,
    thread: { ...projection.thread, lineage: { parentThreadId: null, relationshipToParent: null } },
  };
  state.relatedShells = [sideChat("quiet", "Which time zone wins?", "completed")];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "More thread actions" })).toBeVisible();
  await expect.element(screen.getByText(/Side chats|Finished/)).not.toBeInTheDocument();
});

it("opens the side chats row while one is running", async () => {
  setup();
  state.relatedShells = [sideChat("busy", "Should the chart start at midnight?", "running")];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage={false}
      showSideChats
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Side chats, 1 running", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  await expect
    .element(screen.getByRole("button", { name: /Should the chart start at midnight/ }))
    .toBeVisible();
});
