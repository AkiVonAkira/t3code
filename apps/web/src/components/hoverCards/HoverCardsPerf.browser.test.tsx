import "~/index.css";
import { RegistryContext } from "@effect/atom-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { presentThreadShell, type EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { Profiler, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { environmentCatalog } from "../../connection/catalog";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { environmentPresentations } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { environmentSession } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { SidebarUsageRings } from "../sidebar/SidebarUsageRings";
import { useSidebarUsage } from "../sidebar/useSidebarUsage";
import { ThreadHoverCardPopup, ThreadHoverCardTrigger } from "../ThreadHoverCard";
import { SharedTooltipProvider, SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarProvider } from "../ui/sidebar";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { LineageCard } from "./LineageCard";
import { MachineCard } from "./MachineCard";
import { ModelHoverCard, ModelPickerContext } from "./ModelHoverCard";
import { PullRequestReadinessCard } from "./PullRequestReadinessCard";
import { SidebarThreadCard } from "./SidebarThreadCard";

function pushAtom<A>(registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<A>, value: A) {
  const nodes = (
    registry as unknown as {
      readonly nodes: Map<Atom.Atom<unknown>, { setValue(value: unknown): void }>;
    }
  ).nodes;
  const node = nodes.get(atom);
  if (!node) throw new Error("Atom is not initialized in registry");
  node.setValue(value);
}

const seedAsync = <A,>(atom: Atom.Atom<AsyncResult.AsyncResult<A, unknown>>, value: A) =>
  Atom.initialValue(atom, AsyncResult.success(value), { skipInitialRun: true });

function makeTarget(environmentId: EnvironmentId, label: string, host: string) {
  return new PrimaryConnectionTarget({
    environmentId,
    label,
    httpBaseUrl: `https://${host}:3773/`,
    wsBaseUrl: `wss://${host}:3773/ws`,
  });
}

function makeProvider(instanceId: string, overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    provider: ProviderDriverKind.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    instanceId: ProviderInstanceId.make(instanceId),
    displayName: "Codex",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-03-01T10:00:00.000Z",
    models: [
      {
        slug: "gpt-5.4",
        name: "GPT-5.4",
        isCustom: false,
      },
    ],
    slashCommands: [],
    skills: [],
    ...overrides,
  } as ServerProvider;
}

function makeConfig(
  environmentId: EnvironmentId,
  label: string,
  providers: ReadonlyArray<ServerProvider>,
  overrides: Partial<ServerConfig> = {},
): ServerConfig {
  return {
    environment: {
      environmentId,
      label,
      platform: { machine: "server", os: "linux", arch: "x64" },
      capabilities: { repositoryIdentity: true },
      serverVersion: "0.0.0-test",
    },
    providers,
    hostPressure: { ...CALM_HOST_PRESSURE, cpu: "severe" },
    keybindings: [],
    settings: {},
    ...overrides,
  } as ServerConfig;
}

function makeThreadSource(
  projectId: ProjectId,
  threadId: ThreadId,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const ts = DateTime.makeUnsafe("2026-03-01T10:00:00.000Z");
  return {
    id: threadId,
    projectId,
    title: "Fix relay reconnect",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      options: [],
    },
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerInstanceHistory: [],
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "relay-reconnect",
    worktreePath: null,
    status: "idle",
    activityRunStatus: null,
    activeProviderThreadId: null,
    latestRunId: null,
    latestUserMessageAt: null,
    pendingRuntimeRequest: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    runtime: null,
    goal: null,
    pullRequests: [],
    linkedPullRequest: null,
    branchPullRequest: null,
    issues: [],
    lineage: { parentThreadId: null, rootThreadId: null, depth: 0, sideChat: false },
    forkedFrom: null,
    snoozedUntil: null,
    snoozedAt: null,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    pinnedAt: null,
    autoSettleDisabledAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    runningSubagentCount: 0,
    blockedOnThreadWait: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  } as unknown as OrchestrationV2ThreadShell;
}

describe("hover cards performance", () => {
  it("SharedTooltipProvider skips closed-popup refreshes, stable open-card refreshes, and non-interactive keydown listeners", async () => {
    let providerRenders = 0;
    let openCardRenders = 0;
    let bumpClosed: (() => void) | null = null;
    let bumpOpen: (() => void) | null = null;

    function DynamicCard({ label }: { label: string }) {
      return <div>{label}</div>;
    }

    function OpenCard({
      threadRef,
      title,
    }: {
      threadRef: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
      title: string;
    }) {
      openCardRenders += 1;
      return (
        <div>
          {title}:{threadRef.threadId}
        </div>
      );
    }

    function Harness() {
      const [closedTick, setClosedTick] = useState(0);
      const [openTick, setOpenTick] = useState(0);
      bumpClosed = () => setClosedTick((n) => n + 1);
      bumpOpen = () => setOpenTick((n) => n + 1);
      return (
        <Profiler
          id="shared-tooltip-provider"
          onRender={() => {
            providerRenders += 1;
          }}
        >
          <SharedTooltipProvider>
            <div className="flex flex-col gap-4 p-8">
              <ThreadHoverCardTrigger
                card={<DynamicCard label={`Streaming ${closedTick}`} />}
                render={<button type="button">Streaming row</button>}
              />
              <ThreadHoverCardTrigger
                card={
                  <OpenCard
                    threadRef={scopeThreadRef(EnvironmentId.make("desk"), ThreadId.make("t-1"))}
                    title="Lineage item"
                  />
                }
                render={<button type="button">Lineage row</button>}
              />
              <SharedTooltipTrigger
                label="Plain label"
                render={<button type="button">Plain button</button>}
              />
              <ThreadHoverCardTrigger
                interactive
                card={
                  <div>
                    <button type="button">Card action</button>
                  </div>
                }
                render={<button type="button">Interactive trigger</button>}
              />
              <button type="button">Outside</button>
              <span data-testid="ticks">
                {closedTick}/{openTick}
              </span>
            </div>
          </SharedTooltipProvider>
        </Profiler>
      );
    }

    await using screen = await render(<Harness />);

    // 1. Hover streaming row, then move away to close it; subsequent row updates must not re-render SharedTooltipProvider.
    await userEvent.hover(screen.getByRole("button", { name: "Streaming row" }));
    await expect.element(page.getByText("Streaming 0")).toBeVisible();
    await userEvent.hover(screen.getByRole("button", { name: "Outside" }));
    await expect.element(page.getByText("Streaming 0")).not.toBeInTheDocument();

    const beforeClosedTicks = providerRenders;
    for (let i = 0; i < 5; i += 1) {
      await act(() => bumpClosed!());
    }
    const closedExtraProviderRenders = providerRenders - beforeClosedTicks;
    // Note: Harness re-renders SharedTooltipProvider via JSX children; only self-commits from setState add extra renders beyond the 5 parent updates,
    // so check how many extra commits SharedTooltipProvider did beyond 5.
    const closedExtraSelfRenders = closedExtraProviderRenders - 5;

    // 2. While Lineage row card is open, parent re-renders with identical card props (and fresh scopeThreadRef) must not re-render OpenCard.
    openCardRenders = 0;
    await userEvent.hover(screen.getByRole("button", { name: "Lineage row" }));
    await expect.element(page.getByText("Lineage item:t-1")).toBeVisible();
    const openRendersAfterHover = openCardRenders;
    for (let i = 0; i < 5; i += 1) {
      await act(() => bumpOpen!());
    }
    const openExtraCardRenders = openCardRenders - openRendersAfterHover;

    // 3. Non-interactive tooltip must neither add nor remove a keydown listener on its trigger anchor.
    await userEvent.hover(screen.getByRole("button", { name: "Outside" }));
    await expect.element(page.getByText("Lineage item:t-1")).not.toBeInTheDocument();
    const plainEl = screen.getByRole("button", { name: "Plain button" }).element();
    const interactiveEl = screen.getByRole("button", { name: "Interactive trigger" }).element();
    let plainKeydownAdds = 0;
    let plainKeydownRemoves = 0;
    let interactiveKeydownAdds = 0;
    let interactiveKeydownRemoves = 0;
    const origPlainAdd = plainEl.addEventListener.bind(plainEl);
    const origPlainRemove = plainEl.removeEventListener.bind(plainEl);
    const origIntAdd = interactiveEl.addEventListener.bind(interactiveEl);
    const origIntRemove = interactiveEl.removeEventListener.bind(interactiveEl);
    using _plainAddSpy = vi
      .spyOn(plainEl, "addEventListener")
      .mockImplementation((type, listener, options) => {
        if (type === "keydown") plainKeydownAdds += 1;
        return origPlainAdd(type, listener, options);
      });
    using _plainRemoveSpy = vi
      .spyOn(plainEl, "removeEventListener")
      .mockImplementation((type, listener, options) => {
        if (type === "keydown") plainKeydownRemoves += 1;
        return origPlainRemove(type, listener, options);
      });
    using _intAddSpy = vi
      .spyOn(interactiveEl, "addEventListener")
      .mockImplementation((type, listener, options) => {
        if (type === "keydown") interactiveKeydownAdds += 1;
        return origIntAdd(type, listener, options);
      });
    using _intRemoveSpy = vi
      .spyOn(interactiveEl, "removeEventListener")
      .mockImplementation((type, listener, options) => {
        if (type === "keydown") interactiveKeydownRemoves += 1;
        return origIntRemove(type, listener, options);
      });

    await userEvent.hover(screen.getByRole("button", { name: "Plain button" }));
    await expect.element(page.getByText("Plain label")).toBeVisible();
    await userEvent.hover(screen.getByRole("button", { name: "Outside" }));
    await expect.element(page.getByText("Plain label")).not.toBeInTheDocument();

    await userEvent.hover(screen.getByRole("button", { name: "Interactive trigger" }));
    await expect.element(page.getByRole("button", { name: "Card action" })).toBeVisible();
    await userEvent.hover(screen.getByRole("button", { name: "Outside" }));
    await expect.element(page.getByRole("button", { name: "Card action" })).not.toBeInTheDocument();

    expect(closedExtraSelfRenders).toBe(0);
    expect(openExtraCardRenders).toBe(0);
    expect(plainKeydownAdds).toBe(0);
    expect(plainKeydownRemoves).toBe(0);
    expect(interactiveKeydownAdds).toBe(1);
    expect(interactiveKeydownRemoves).toBe(1);
  });

  it("MachineCard ignores unrelated telemetry, provider, config and other-environment updates while open", async () => {
    const deskId = EnvironmentId.make("desk");
    const otherId = EnvironmentId.make("other");
    const deskTarget = makeTarget(deskId, "Studio", "studio.example");
    const otherTarget = makeTarget(otherId, "Other", "other.example");
    const deskProviders = [
      makeProvider("codex", { enabled: true, status: "ready" }),
      makeProvider("claude", { enabled: false, status: "disabled" }),
    ];
    const otherProviders = [makeProvider("other-codex", { enabled: true, status: "ready" })];
    const deskConfig = makeConfig(deskId, "Studio", deskProviders);
    const otherConfig = makeConfig(otherId, "Other", otherProviders, {
      hostPressure: { ...CALM_HOST_PRESSURE },
    });

    const deskEntry: ConnectionCatalogEntry = {
      enabled: true,
      target: deskTarget,
      profile: Option.none(),
    };
    const otherEntry: ConnectionCatalogEntry = {
      enabled: true,
      target: otherTarget,
      profile: Option.none(),
    };
    const initialValues = [
      seedAsync(environmentCatalog.catalogAtom, {
        isReady: true,
        entries: new Map([
          [deskId, deskEntry],
          [otherId, otherEntry],
        ]),
      }),
      seedAsync(environmentCatalog.stateAtom(deskId), {
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
      }),
      seedAsync(environmentCatalog.stateAtom(otherId), {
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
      }),
      seedAsync(environmentSession.preparedConnectionAtom(deskId), Option.none()),
      seedAsync(environmentSession.preparedConnectionAtom(otherId), Option.none()),
      seedAsync(environmentSession.initialConfigAtom(deskId), Option.some(deskConfig)),
      seedAsync(environmentSession.initialConfigAtom(otherId), Option.some(otherConfig)),
    ];
    const registry = AtomRegistry.make({ initialValues });
    using cleanup = new DisposableStack();
    cleanup.defer(() => registry.dispose());
    for (const [atom] of initialValues) registry.mount<unknown>(atom);

    let cardRenders = 0;
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <ThreadHoverCardTrigger
            card={
              <Profiler
                id="machine-card"
                onRender={() => {
                  cardRenders += 1;
                }}
              >
                <MachineCard environmentId={deskId} label="Studio" />
              </Profiler>
            }
            render={<button type="button">Studio</button>}
          />
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );

    await userEvent.hover(screen.getByRole("button", { name: "Studio" }));
    await expect.element(page.getByText("1 of 2 providers ready")).toBeVisible();
    await expect.element(page.getByText("Machine overloaded")).toBeVisible();

    cardRenders = 0;
    // 3 host pressure samples on desk with unchanged warning kinds
    for (let i = 1; i <= 3; i += 1) {
      await act(() =>
        pushAtom(
          registry,
          environmentSession.initialConfigAtom(deskId),
          AsyncResult.success(
            Option.some({
              ...deskConfig,
              hostPressure: { ...deskConfig.hostPressure!, diskFreeBytes: i * 1_000_000 },
            }),
          ),
        ),
      );
    }
    // 2 host pressure samples on other
    for (let i = 1; i <= 2; i += 1) {
      await act(() =>
        pushAtom(
          registry,
          environmentSession.initialConfigAtom(otherId),
          AsyncResult.success(
            Option.some({
              ...otherConfig,
              hostPressure: { ...CALM_HOST_PRESSURE, diskFreeBytes: i * 1_000_000 },
            }),
          ),
        ),
      );
    }
    // 1 provider usageLimits update on desk (same 1 of 2 ready)
    const deskConfigWithUsage = {
      ...deskConfig,
      providers: [
        makeProvider("codex", {
          enabled: true,
          status: "ready",
          usageLimits: {
            checkedAt: "2026-03-01T10:01:00.000Z",
            windows: [{ id: "w", label: "5h", kind: "session", usedPercent: 42 }],
          },
        }),
        deskProviders[1]!,
      ],
    };
    await act(() =>
      pushAtom(
        registry,
        environmentSession.initialConfigAtom(deskId),
        AsyncResult.success(Option.some(deskConfigWithUsage)),
      ),
    );
    // 1 provider update on other
    await act(() =>
      pushAtom(
        registry,
        environmentSession.initialConfigAtom(otherId),
        AsyncResult.success(
          Option.some({
            ...otherConfig,
            providers: [makeProvider("other-codex", { enabled: true, status: "disabled" })],
          }),
        ),
      ),
    );
    // 1 serverConfig settings update on desk
    await act(() =>
      pushAtom(
        registry,
        environmentSession.initialConfigAtom(deskId),
        AsyncResult.success(
          Option.some({ ...deskConfigWithUsage, settings: { ...deskConfigWithUsage.settings } }),
        ),
      ),
    );
    // 1 catalog update on other
    const renamedOtherEntry: ConnectionCatalogEntry = {
      enabled: true,
      target: makeTarget(otherId, "Other Renamed", "other.example"),
      profile: Option.none(),
    };
    await act(() =>
      pushAtom(
        registry,
        environmentCatalog.catalogAtom,
        AsyncResult.success({
          isReady: true,
          entries: new Map([
            [deskId, deskEntry],
            [otherId, renamedOtherEntry],
          ]),
        }),
      ),
    );

    const unrelated = cardRenders;

    // Real update still renders
    await act(() =>
      pushAtom(
        registry,
        environmentSession.initialConfigAtom(deskId),
        AsyncResult.success(
          Option.some({
            ...deskConfigWithUsage,
            providers: [
              deskConfigWithUsage.providers[0]!,
              makeProvider("claude", { enabled: true, status: "ready" }),
            ],
          }),
        ),
      ),
    );
    await expect.element(page.getByText("2 of 2 providers ready")).toBeVisible();
    expect(unrelated).toBe(0);
  });

  it("SidebarThreadCard ignores checkedAt refreshes, usageLimits updates, and other-environment provider pushes", async () => {
    const deskId = EnvironmentId.make("desk");
    const otherId = EnvironmentId.make("other");
    const projectId = ProjectId.make("proj");
    const threadId = ThreadId.make("t-1");
    const threadRef = scopeThreadRef(deskId, threadId);
    const deskTarget = makeTarget(deskId, "Studio", "studio.example");
    const otherTarget = makeTarget(otherId, "Other", "other.example");
    const deskConfig = makeConfig(deskId, "Studio", [
      makeProvider("codex", {
        models: [
          { slug: "custom-model", name: "Custom Alpha", isCustom: true, capabilities: null },
        ],
      }),
    ]);
    const otherConfig = makeConfig(otherId, "Other", [makeProvider("other-codex")]);
    const shell = presentThreadShell(
      deskId,
      makeThreadSource(projectId, threadId, {
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "custom-model",
          options: [],
        },
      }),
    );
    const project: EnvironmentProject = {
      id: projectId,
      environmentId: deskId,
      title: "Relay",
      workspaceRoot: "/work/relay",
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-03-01T10:00:00.000Z",
      updatedAt: "2026-03-01T10:00:00.000Z",
      scripts: [],
    };

    const deskEntry = { enabled: true, target: deskTarget, profile: Option.none() };
    const initialValues = [
      seedAsync(environmentCatalog.catalogAtom, {
        isReady: true,
        entries: new Map([
          [deskId, deskEntry],
          [otherId, { enabled: true, target: otherTarget, profile: Option.none() }],
        ]),
      }),
      seedAsync(environmentCatalog.stateAtom(deskId), {
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
      }),
      seedAsync(environmentCatalog.stateAtom(otherId), {
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
      }),
      seedAsync(environmentSession.initialConfigAtom(deskId), Option.some(deskConfig)),
      seedAsync(environmentSession.initialConfigAtom(otherId), Option.some(otherConfig)),
      Atom.initialValue(environmentThreadShells.quietThreadShellAtom(threadRef), shell, {
        skipInitialRun: true,
      }),
      Atom.initialValue(
        environmentProjects.projectAtom(scopeProjectRef(deskId, projectId)),
        project,
        { skipInitialRun: true },
      ),
    ];
    const registry = AtomRegistry.make({ initialValues });
    using cleanup = new DisposableStack();
    cleanup.defer(() => registry.dispose());
    for (const [atom] of initialValues) registry.mount<unknown>(atom);

    let cardRenders = 0;
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <ThreadHoverCardTrigger
            interactive
            card={
              <Profiler
                id="sidebar-thread-card"
                onRender={() => {
                  cardRenders += 1;
                }}
              >
                <SidebarThreadCard
                  threadRef={threadRef}
                  branch="relay-reconnect"
                  worktreePath={null}
                  currentBranch={undefined}
                />
              </Profiler>
            }
            render={<button type="button">Fix relay reconnect</button>}
          />
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );

    await userEvent.hover(screen.getByRole("button", { name: "Fix relay reconnect" }));
    await expect.element(page.getByText("Custom Alpha")).toBeVisible();

    cardRenders = 0;
    // 3 checkedAt-only refreshes on desk
    for (let i = 1; i <= 3; i += 1) {
      await act(() =>
        pushAtom(
          registry,
          environmentSession.initialConfigAtom(deskId),
          AsyncResult.success(
            Option.some({
              ...deskConfig,
              providers: [
                {
                  ...deskConfig.providers[0]!,
                  checkedAt: `2026-03-01T10:00:0${i}.000Z`,
                },
              ],
            }),
          ),
        ),
      );
    }
    // 2 usageLimits updates on desk
    for (const usedPercent of [25, 50]) {
      await act(() =>
        pushAtom(
          registry,
          environmentSession.initialConfigAtom(deskId),
          AsyncResult.success(
            Option.some({
              ...deskConfig,
              providers: [
                {
                  ...deskConfig.providers[0]!,
                  usageLimits: {
                    checkedAt: "2026-03-01T10:02:00.000Z",
                    windows: [{ id: "w", label: "5h", kind: "session", usedPercent }],
                  },
                },
              ],
            }),
          ),
        ),
      );
    }
    // 2 provider updates on other
    for (let i = 1; i <= 2; i += 1) {
      await act(() =>
        pushAtom(
          registry,
          environmentSession.initialConfigAtom(otherId),
          AsyncResult.success(
            Option.some({
              ...otherConfig,
              providers: [
                makeProvider("other-codex", { checkedAt: `2026-03-01T10:03:0${i}.000Z` }),
              ],
            }),
          ),
        ),
      );
    }

    const unrelated = cardRenders;

    // Real model name change still updates
    await act(() =>
      pushAtom(
        registry,
        environmentSession.initialConfigAtom(deskId),
        AsyncResult.success(
          Option.some({
            ...deskConfig,
            providers: [
              makeProvider("codex", {
                models: [
                  { slug: "custom-model", name: "Custom Beta", isCustom: true, capabilities: null },
                ],
              }),
            ],
          }),
        ),
      ),
    );
    await expect.element(page.getByText("Custom Beta")).toBeVisible();
    expect(unrelated).toBe(0);
  });

  it("ModelHoverCard ignores other-environment updates and unrelated serverConfig changes while open", async () => {
    const deskId = EnvironmentId.make("desk");
    const otherId = EnvironmentId.make("other");
    const deskTarget = makeTarget(deskId, "Studio", "studio.example");
    const otherTarget = makeTarget(otherId, "Other", "other.example");
    const deskProvider = makeProvider("codex", {
      usageLimits: {
        checkedAt: "2026-03-01T10:00:00.000Z",
        windows: [{ id: "primary", label: "5h window", kind: "session", usedPercent: 9 }],
      },
    });
    const entries = deriveProviderInstanceEntries([deskProvider]);
    const sources: ServerConfig["usageLimitSources"] = [];
    const deskConfig = makeConfig(deskId, "Studio", [deskProvider], {
      usageLimitSources: sources,
    });
    const otherConfig = makeConfig(otherId, "Other", [makeProvider("other-codex")]);
    const initialValues = [
      seedAsync(environmentCatalog.catalogAtom, {
        isReady: true,
        entries: new Map([
          [deskId, { enabled: true, target: deskTarget, profile: Option.none() }],
          [otherId, { enabled: true, target: otherTarget, profile: Option.none() }],
        ]),
      }),
      seedAsync(environmentCatalog.stateAtom(deskId), {
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
      }),
      seedAsync(environmentCatalog.stateAtom(otherId), {
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
      }),
      seedAsync(environmentSession.initialConfigAtom(deskId), Option.some(deskConfig)),
      seedAsync(environmentSession.initialConfigAtom(otherId), Option.some(otherConfig)),
    ];
    const registry = AtomRegistry.make({ initialValues });
    using cleanup = new DisposableStack();
    cleanup.defer(() => registry.dispose());
    for (const [atom] of initialValues) registry.mount<unknown>(atom);

    let cardRenders = 0;
    const pickerProps = {
      environmentId: deskId,
      activeInstanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      lockedProvider: null,
      instanceEntries: entries,
      modelOptionsByInstance: new Map([[ProviderInstanceId.make("codex"), deskProvider.models]]),
      onInstanceModelChange: () => {},
    };
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <Tooltip>
          <TooltipTrigger render={<button type="button">Choose model</button>} />
          <ThreadHoverCardPopup>
            <ModelPickerContext value={pickerProps}>
              <Profiler
                id="model-hover-card"
                onRender={() => {
                  cardRenders += 1;
                }}
              >
                <ModelHoverCard />
              </Profiler>
            </ModelPickerContext>
          </ThreadHoverCardPopup>
        </Tooltip>
      </RegistryContext.Provider>,
    );

    await userEvent.hover(screen.getByRole("button", { name: "Choose model" }));
    await expect.element(page.getByText("91%")).toBeVisible();

    cardRenders = 0;
    // 3 provider/usage updates on other environment
    for (let i = 1; i <= 3; i += 1) {
      const nextOtherConfig = makeConfig(otherId, "Other", [
        makeProvider("other-codex", { checkedAt: `2026-03-01T10:00:0${i}.000Z` }),
      ]);
      await act(() =>
        pushAtom(
          registry,
          environmentSession.initialConfigAtom(otherId),
          AsyncResult.success(Option.some(nextOtherConfig)),
        ),
      );
    }
    // 2 unrelated serverConfig updates on desk keeping providers & usageLimitSources identical
    for (let i = 1; i <= 2; i += 1) {
      await act(() =>
        pushAtom(
          registry,
          environmentSession.initialConfigAtom(deskId),
          AsyncResult.success(
            Option.some({
              ...deskConfig,
              keybindings: [],
              settings: { ...deskConfig.settings },
            }),
          ),
        ),
      );
    }

    const unrelated = cardRenders;

    // Real quota update on desk still renders
    const updatedDeskProvider = makeProvider("codex", {
      usageLimits: {
        checkedAt: "2026-03-01T10:05:00.000Z",
        windows: [{ id: "primary", label: "5h window", kind: "session", usedPercent: 40 }],
      },
    });
    await act(() =>
      pushAtom(
        registry,
        environmentSession.initialConfigAtom(deskId),
        AsyncResult.success(Option.some({ ...deskConfig, providers: [updatedDeskProvider] })),
      ),
    );
    await expect.element(page.getByText("60%")).toBeVisible();
    expect(unrelated).toBe(0);
  });

  it("LineageCard ignores other-environment provider pushes while open", async () => {
    const deskId = EnvironmentId.make("desk");
    const otherId = EnvironmentId.make("other");
    const projectId = ProjectId.make("proj");
    const threadId = ThreadId.make("t-1");
    const threadRef = scopeThreadRef(deskId, threadId);
    const deskTarget = makeTarget(deskId, "Studio", "studio.example");
    const otherTarget = makeTarget(otherId, "Other", "other.example");
    const deskConfig = makeConfig(deskId, "Studio", [makeProvider("codex")]);
    const otherConfig = makeConfig(otherId, "Other", [makeProvider("other-codex")]);
    const shell = presentThreadShell(deskId, makeThreadSource(projectId, threadId));
    const project: EnvironmentProject = {
      id: projectId,
      environmentId: deskId,
      title: "Relay",
      workspaceRoot: "/work/relay",
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-03-01T10:00:00.000Z",
      updatedAt: "2026-03-01T10:00:00.000Z",
      scripts: [],
    };

    const deskEntry = { enabled: true, target: deskTarget, profile: Option.none() };
    const initialValues = [
      seedAsync(environmentCatalog.catalogAtom, {
        isReady: true,
        entries: new Map([
          [deskId, deskEntry],
          [otherId, { enabled: true, target: otherTarget, profile: Option.none() }],
        ]),
      }),
      seedAsync(environmentCatalog.stateAtom(deskId), {
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
      }),
      seedAsync(environmentCatalog.stateAtom(otherId), {
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
      }),
      seedAsync(environmentSession.initialConfigAtom(deskId), Option.some(deskConfig)),
      seedAsync(environmentSession.initialConfigAtom(otherId), Option.some(otherConfig)),
      Atom.initialValue(environmentThreadShells.quietThreadShellAtom(threadRef), shell, {
        skipInitialRun: true,
      }),
      Atom.initialValue(
        environmentProjects.projectAtom(scopeProjectRef(deskId, projectId)),
        project,
        { skipInitialRun: true },
      ),
    ];
    const registry = AtomRegistry.make({ initialValues });
    using cleanup = new DisposableStack();
    cleanup.defer(() => registry.dispose());
    for (const [atom] of initialValues) registry.mount<unknown>(atom);

    let cardRenders = 0;
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <ThreadHoverCardTrigger
            card={
              <Profiler
                id="lineage-card"
                onRender={() => {
                  cardRenders += 1;
                }}
              >
                <LineageCard threadRef={threadRef} title="Parent" hint="Open parent" />
              </Profiler>
            }
            render={<button type="button">Parent</button>}
          />
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );

    await userEvent.hover(screen.getByRole("button", { name: "Parent" }));
    await expect.element(page.getByText("Open parent")).toBeVisible();
    await expect.element(page.getByText("Relay")).toBeVisible();

    cardRenders = 0;
    for (let i = 1; i <= 3; i += 1) {
      await act(() =>
        pushAtom(
          registry,
          environmentSession.initialConfigAtom(otherId),
          AsyncResult.success(
            Option.some({
              ...otherConfig,
              providers: [
                makeProvider("other-codex", {
                  usageLimits: {
                    checkedAt: `2026-03-01T10:00:0${i}.000Z`,
                    windows: [{ id: "w", label: "5h", kind: "session", usedPercent: i * 10 }],
                  },
                }),
              ],
            }),
          ),
        ),
      );
    }

    expect(cardRenders).toBe(0);
  });

  it("PullRequestReadinessCard ignores unrelated thread shell updates while open", async () => {
    const deskId = EnvironmentId.make("desk");
    const projectId = ProjectId.make("proj");
    const threadId = ThreadId.make("t-1");
    const threadRef = scopeThreadRef(deskId, threadId);
    const prUrl = "https://github.com/example/relay/pull/412";
    const link = {
      host: "github.com",
      repository: "example/relay",
      number: 412,
      url: prUrl,
      source: "manual",
      linkedAt: "2026-01-01T00:00:00.000Z",
      stack: null,
      snapshot: {
        state: "open",
        title: "Resume after reconnect",
        headBranch: "relay-reconnect",
        baseBranch: "main",
        isDraft: false,
        updatedAt: null,
        syncedAt: "2026-01-01T00:00:00.000Z",
        additions: 184,
        deletions: 37,
        changedFiles: 6,
        checksState: "passing",
        reviewDecision: "approved",
        mergeability: "mergeable",
      },
    } as const;
    const baseSource = makeThreadSource(projectId, threadId, {
      pullRequests: [link],
    });
    const shellAtom = environmentThreadShells.quietThreadShellAtom(threadRef);
    const registry = AtomRegistry.make({
      initialValues: [
        Atom.initialValue(shellAtom, presentThreadShell(deskId, baseSource), {
          skipInitialRun: true,
        }),
      ],
    });
    using cleanup = new DisposableStack();
    cleanup.defer(() => registry.dispose());
    registry.mount(shellAtom);

    let cardRenders = 0;
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <ThreadHoverCardTrigger
            card={
              <Profiler
                id="pr-card"
                onRender={() => {
                  cardRenders += 1;
                }}
              >
                <PullRequestReadinessCard threadRef={threadRef} url={prUrl} />
              </Profiler>
            }
            render={<button type="button">PR #412</button>}
          />
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );

    await userEvent.hover(screen.getByRole("button", { name: "PR #412" }));
    await expect.element(page.getByText("#412 Resume after reconnect")).toBeVisible();

    cardRenders = 0;
    // 3 unrelated shell updates (title, runningSubagentCount, snoozedUntil), same pullRequests & projectId
    for (const patch of [
      { title: "Renamed thread" },
      { title: "Renamed thread", runningSubagentCount: 2 },
      {
        title: "Renamed thread",
        runningSubagentCount: 2,
        snoozedUntil: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
      },
    ]) {
      await act(() =>
        pushAtom(registry, shellAtom, presentThreadShell(deskId, { ...baseSource, ...patch })),
      );
    }

    const unrelated = cardRenders;

    // Real PR snapshot update still renders
    await act(() =>
      pushAtom(
        registry,
        shellAtom,
        presentThreadShell(deskId, {
          ...baseSource,
          pullRequests: [
            {
              ...link,
              snapshot: { ...link.snapshot, title: "Reconnect cleanly" },
            },
          ],
        }),
      ),
    );
    await expect.element(page.getByText("#412 Reconnect cleanly")).toBeVisible();
    expect(unrelated).toBe(0);
  });

  it("SidebarUsageRings mounts no UsageHoverCard while closed across updates", async () => {
    const checkedAt = "2026-03-01T10:00:00.000Z";
    using _now = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue(checkedAt.slice(0, 16));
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
                  {
                    id: "main",
                    driver: ProviderDriverKind.make("codex"),
                    usageLimits: {
                      checkedAt,
                      windows: [
                        {
                          id: "primary",
                          label: "5h window",
                          kind: "session" as const,
                          usedPercent: 20,
                          resetsAt: "2026-03-01T12:00:00.000Z",
                          windowDurationMins: 300,
                        },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    const registry = AtomRegistry.make({
      initialValues: [
        seedAsync(environmentCatalog.catalogAtom, { isReady: true, entries: new Map() }),
        Atom.initialValue<LimitPresentations>(
          environmentPresentations.presentationsWithProvidersAtom,
          presentations,
          { skipInitialRun: true },
        ),
      ],
    });
    using cleanup = new DisposableStack();
    cleanup.defer(() => registry.dispose());
    registry.mount(environmentPresentations.presentationsWithProvidersAtom);

    let ringRenders = 0;
    function Rings() {
      const { summaries } = useSidebarUsage();
      return (
        <Profiler
          id="usage-rings"
          onRender={() => {
            ringRenders += 1;
          }}
        >
          <SidebarUsageRings summaries={summaries} />
        </Profiler>
      );
    }

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <SidebarProvider>
            <ul>
              <Rings />
            </ul>
          </SidebarProvider>
        </SharedTooltipProvider>
      </RegistryContext.Provider>,
    );
    await expect.element(screen.getByRole("button", { name: "Codex usage" })).toBeVisible();
    expect(page.getByText("Open Limits").all()).toHaveLength(0);
    expect(ringRenders).toBe(1);
  });
});
