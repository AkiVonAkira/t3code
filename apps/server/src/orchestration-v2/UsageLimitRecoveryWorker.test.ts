import { assert, describe, it, vi } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderFailure,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CodexSettings } from "@t3tools/contracts/settings";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as CodexAdapter from "./Adapters/CodexAdapter.ts";
import { makeFakeCodexClient } from "./Adapters/CodexFakeClient.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const startAt = DateTime.makeUnsafe(startMs);
    const queries = yield* Queue.unbounded<number>();
    const settings = {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: false,
    };

    const databaseLayer = SqlitePersistence.layerMemory;
    const baseRuntime = ProviderReplayHarness.layerWithRegistry(
      { name: "usage-limit-recovery-worker" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer, runEffectWorker: false, settings },
    );
    const observedProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: (now) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
              Effect.andThen(store.getLimitRecoveryCandidates(now)),
            ),
        });
      }),
    ).pipe(Layer.provide(baseRuntime));

    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedProjectionStore,
      Scheduler.layer,
      ServerSettings.layerTest(settings),
    );

    const threadId = ThreadId.make("thread:limit-recovery-idle-sweep");
    const armedRunId = RunId.make("run:limit-recovery-armed");
    const failedRunId = RunId.make("run:limit-recovery-failed");

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      // Seed one armed thread whose resetAt is 60s ahead so SQLite reports a 60s wake time.
      const thread = makeThread(threadId, startAt, {
        limitRecovery: {
          runId: armedRunId,
          resetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000)),
          autoResume: true,
        },
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("event:limit-sweep:thread", thread, startAt),
          runEvent(
            "event:limit-sweep:armed-run",
            "run.created",
            makeRun(threadId, armedRunId, startAt, {
              status: "completed",
              completedAt: startAt,
            }),
            startAt,
          ),
        ],
      });

      yield* Layer.build(UsageLimitRecoveryWorker.layer);

      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);

      const streamingEvent: OrchestrationV2DomainEvent = turnItemUpdatedEvent(
        "event:limit-sweep:assistant-delta",
        {
          id: TurnItemId.make("item:limit-sweep:assistant"),
          threadId,
          runId: armedRunId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: DateTime.makeUnsafe(startMs + 60_000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(startMs + 60_000),
          type: "assistant_message",
          messageId: MessageId.make("message:limit-sweep:assistant"),
          text: "working",
          streaming: true,
        },
        DateTime.makeUnsafe(startMs + 60_000),
      );
      yield* sink.write({ events: [streamingEvent] });
      yield* TestClock.adjust("30 seconds");

      const failedAt = DateTime.makeUnsafe(startMs + 90_000);
      yield* sink.write({
        events: [
          runEvent(
            "event:limit-sweep:failed-run",
            "run.updated",
            makeRun(threadId, failedRunId, failedAt, {
              ordinal: 2,
              status: "failed",
              completedAt: failedAt,
            }),
            failedAt,
          ),
        ],
      });
      yield* TestClock.adjust("5 seconds");
      // A streaming item does not wake the worker; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(workerDeps));
  }),
);

it.effect(
  "a Codex usage limit ends its waiting delegates with the reset time, then resumes them",
  () =>
    Effect.gen(function* () {
      const settings = { autoResumeLimitedThreads: true, snoozeLimitedThreads: false };
      const resetAt = "1970-01-01T03:00:00.000Z";
      const prompts = yield* Queue.unbounded<string>();
      const wakes = yield* Queue.unbounded<string>();
      const histories = yield* Queue.unbounded<string>();
      let limited = true;
      const fake = yield* makeFakeCodexClient({
        onTurnStart: ({ threadId, turnId, prompt, controller }) =>
          Effect.gen(function* () {
            yield* Queue.offer(prompts, prompt);
            if (prompt.includes("Delegate two reviews")) return;
            yield* controller.completeTurn(
              limited && prompt.includes("Review part")
                ? {
                    threadId,
                    turnId,
                    status: "failed",
                    error: { message: "Usage limit reached", codexErrorInfo: "usageLimitExceeded" },
                  }
                : { threadId, turnId },
            );
          }),
        onRequest: (method, params, _controller, fallback) => {
          if (method === "turn/steer") {
            return Queue.offer(wakes, JSON.stringify(params)).pipe(Effect.andThen(fallback()));
          }
          if (method === "thread/inject_items") {
            return Queue.offer(histories, JSON.stringify(params)).pipe(Effect.andThen(fallback()));
          }
          if (method !== "account/rateLimits/read") return fallback();
          return Effect.succeed({
            rateLimits: {
              limitId: "codex",
              primary: { usedPercent: 100, resetsAt: 3 * 60 * 60, windowDurationMins: 300 },
            },
          });
        },
      });
      const adapter = yield* CodexAdapter.createCodexAdapter({
        instanceId: ProviderInstanceId.make("codex"),
        displayName: undefined,
        environment: [],
        enabled: true,
        config: DEFAULT_CODEX_SETTINGS,
      }).pipe(Effect.provide(Layer.merge(fake.factoryLayer, ServerSettings.layerTest())));
      const runtime = ProviderReplayHarness.layerWithRegistry(
        { name: "codex-limit-waiting-delegate" },
        ProviderAdapterRegistry.layerSingle(adapter),
        { databaseLayer: SqlitePersistence.layerMemory, settings },
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const parentThreadId = ThreadId.make("thread:codex-limit-parent");
        const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-test" };
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-parent"),
          threadId: parentThreadId,
          projectId: ProjectId.make("project:codex-limit"),
          title: "Parent",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("start-parent"),
          threadId: parentThreadId,
          messageId: MessageId.make("message:start-parent"),
          text: "Delegate two reviews",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        assert.include(yield* Queue.take(prompts), "Delegate two reviews");
        const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
        const failedTask = Effect.fnUntraced(function* (task: string) {
          const failed = yield* orchestrator
            .streamDomainEventsFrom(yield* eventSink.latestSequence())
            .pipe(
              Stream.filterMap((event) =>
                event.type === "subagent.updated" &&
                event.payload.prompt === task &&
                event.payload.status === "failed"
                  ? Result.succeed(event.payload)
                  : Result.failVoid,
              ),
              Stream.runHead,
              Effect.forkScoped({ startImmediately: true }),
            );
          yield* orchestrator.dispatch({
            type: "delegated_task.request",
            commandId: CommandId.make(task),
            parentThreadId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          });
          return Option.getOrThrow(yield* Fiber.join(failed));
        });

        const stopped = yield* failedTask("Review part one");
        assert.include(yield* Queue.take(prompts), "Review part one");
        const refused = yield* failedTask("Review part two");
        assert.equal(yield* Queue.size(prompts), 0);
        for (const task of [stopped, refused]) {
          assert.match(task.result ?? "", /usage limit/i);
          assert.include(task.result ?? "", resetAt);
          assert.include(yield* Queue.take(wakes), task.id);
        }

        yield* Layer.build(UsageLimitRecoveryWorker.layer);
        limited = false;
        yield* TestClock.adjust("181 minutes");
        assert.deepEqual(
          [yield* Queue.take(prompts), yield* Queue.take(prompts)],
          ["Continue where you left off.", "Continue where you left off."],
        );
        // Codex never saw the refused task, so its history carries it into the resumed turn.
        assert.include(yield* Queue.take(histories), "Review part two");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(runtime, Scheduler.layer, ServerSettings.layerTest(settings)),
        ),
      );
    }).pipe(
      Effect.provide(
        Layer.merge(
          PortScanner.layerTest,
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-codex-limit-" }),
        ).pipe(Layer.provideMerge(AdapterHarness.testLayer())),
      ),
    ),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it.effect.each([
    { cancel: "after its limit", cancelStatus: "failed", resumed: false },
    { cancel: "as its limit lands", cancelStatus: "cancel_requested", resumed: false },
    { cancel: "never", cancelStatus: null, resumed: true },
  ] as const)(
    "a delegated child whose task is cancelled $cancel resumes at the reset: $resumed",
    ({ cancel, cancelStatus, resumed }) =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("claudeAgent");
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const modelSelection = { instanceId, model: "claude-test" };
        const cwd = yield* checkpointWorkspace("task-cancel-usage-limit");
        let limitInFlight: Effect.Effect<void> = Effect.void;
        const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
        const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd,
          capabilities: ClaudeProviderCapabilities,
          turns,
          onInterrupt: () => Effect.suspend(() => limitInFlight),
        });
        const sweeps = new Map<string, Effect.Effect<void>>();
        const base = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-task-cancel-usage-limit-",
          name: "task-cancel-usage-limit",
          adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
          settings: { autoResumeLimitedThreads: true },
          environmentDescriptor: descriptorOf(
            EnvironmentId.make("environment:task-cancel-limit"),
            "Task Cancel Limit",
          ),
        });
        const layerTest = Layer.merge(
          OrchestratorMcpService.layer,
          UsageLimitRecoveryWorker.layer.pipe(
            Layer.provide(
              Layer.succeed(Scheduler.Scheduler, {
                register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                  Effect.gen(function* () {
                    const context = yield* Effect.context<R>();
                    sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                  }),
              }),
            ),
          ),
        ).pipe(Layer.provideMerge(base));

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const parentThreadId = ThreadId.make("thread:task-cancel-limit-parent");
          // Read the cursor before forking: `streamDomainEvents` reads it only once the fiber
          // runs, so an event committed in between would be missed and the join would hang.
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            eventSink
              .latestSequence()
              .pipe(
                Effect.flatMap((afterSequence) =>
                  orchestrator
                    .streamDomainEventsFrom(afterSequence)
                    .pipe(
                      Stream.filter(predicate),
                      Stream.take(1),
                      Stream.runDrain,
                      Effect.forkScoped,
                    ),
                ),
              );
          const turnRunning = () =>
            watch(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-parent"),
            threadId: parentThreadId,
            projectId: ProjectId.make("project:task-cancel-limit"),
            title: "Parent",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const parentRunning = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-parent"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:start-parent"),
            text: "Delegate a review",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(parentRunning);
          const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
          const childRunning = yield* turnRunning();
          const delegation = {
            type: "delegated_task.request",
            commandId: CommandId.make("delegate"),
            parentThreadId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task: "Review the change",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          } as const;
          yield* orchestrator.dispatch(delegation);
          yield* worker.drain();
          yield* Fiber.join(childRunning);
          const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
          const childThreadId = task.childThreadId!;
          const child = turns.find((entry) => entry.turn.threadId === childThreadId)!;
          const childTurn = (yield* orchestrator.getThreadProjection(childThreadId))
            .providerTurns[0]!;
          const sweep = Effect.andThen(
            Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
            worker.drain(),
          );
          const scope: McpInvocationScope = {
            environmentId: EnvironmentId.make("environment:task-cancel-limit"),
            requestNamespace: "provider-session:task-cancel-limit",
            thread: {
              threadId: parentThreadId,
              providerSessionId: "provider-session:task-cancel-limit",
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };
          const cancelTask = Effect.gen(function* () {
            const result = yield* service.cancelTask(scope, {
              taskId: task.id,
              clientRequestId: "cancel-task",
            });
            yield* worker.drain();
            return result.status;
          });
          const now = yield* DateTime.now;
          const childFailed = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === child.turn.runId &&
              event.payload.status === "failed",
          );
          const hitLimit = Effect.forEach(
            [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: { ...childTurn, status: "failed", completedAt: now },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: childTurn.providerThreadId,
                providerTurnId: childTurn.id,
                runOrdinal: child.turn.runOrdinal,
                failureItemOrdinal: 1,
                status: "failed",
                failure: {
                  class: "usage_limit",
                  message: "Claude usage limit reached.",
                  code: null,
                  retryable: null,
                  resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
                },
                threadDisposition: "reusable",
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
            (event) => Queue.offer(child.events, event),
            { discard: true },
          );
          let cancelled: string | null = null;
          if (cancel === "as its limit lands") {
            limitInFlight = hitLimit;
            cancelled = yield* cancelTask;
          } else {
            yield* hitLimit;
          }
          yield* Fiber.join(childFailed);
          yield* worker.drain();
          yield* sweep;
          if (cancel === "after its limit") cancelled = yield* cancelTask;
          if (cancel === "never") {
            const sibling = { ...delegation, commandId: CommandId.make("waiting-sibling") };
            yield* orchestrator.dispatch(sibling);
            const siblings = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents;
            const parked = yield* Deferred.make<void>();
            const start = yield* worker
              .runOnce({
                launchSlot: { capacity: 1, release: Deferred.succeed(parked, undefined) },
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(parked);
            yield* TestClock.adjust("59 seconds");
            yield* orchestrator.dispatch(sibling);
            assert.deepEqual(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.map(
                (item) => item.id,
              ),
              siblings.map((item) => item.id),
            );
            assert.lengthOf(turns, 2);
            yield* service.cancelTask(scope, {
              taskId: siblings.find((item) => item.id !== task.id)!.id,
              clientRequestId: "cancel-waiting",
            });
            yield* Fiber.join(start);
            yield* worker.drain();

            // The provider already did a wake's work, so its run never waits for the reset.
            const wakeRunning = yield* turnRunning();
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("provider-wake"),
              threadId: siblings.find((item) => item.id !== task.id)!.childThreadId!,
              messageId: MessageId.make("message:provider-wake"),
              text: "Background task completed.",
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
              createdBy: "agent",
              creationSource: "provider",
            });
            const wakeParked = yield* Deferred.make<void>();
            const wake = yield* worker
              .runOnce({
                delegateFilter: [[instanceId, null]],
                launchSlot: { capacity: 1, release: Deferred.succeed(wakeParked, undefined) },
              })
              .pipe(Effect.forkScoped);
            assert.equal(
              yield* Effect.raceAllFirst([
                Deferred.await(wakeParked).pipe(Effect.as("held")),
                Fiber.join(wake).pipe(Effect.map((claimed) => (claimed ? "started" : "skipped"))),
              ]),
              "started",
            );
            yield* Fiber.join(wakeRunning);
            assert.lengthOf(turns, 3);
            yield* TestClock.adjust("1 second");
          }
          assert.equal(cancelled, cancelStatus);
          if (cancel !== "never") yield* TestClock.adjust("1 minute");
          yield* sweep;
          const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
          assert.deepEqual(
            childAfter.messages.flatMap((message) =>
              message.role === "user" ? [message.text] : [],
            ),
            resumed ? ["Review the change", "Continue where you left off."] : ["Review the change"],
          );
        }).pipe(Effect.provide(layerTest));
      }),
  );
});

// The gateway reports a reset 13 minutes after the first failure. A background wake then starts a
// second turn, which hits the same limit, and a message is queued behind that turn.
describe("a message queued behind a turn that ends on a usage limit", () => {
  const RESET_MINUTES = 13;
  it.effect.each([
    {
      name: "starts at once when the reset passed during the turn",
      autoResume: false,
      createdBy: "agent",
      endsAt: 14,
      resetAt: RESET_MINUTES,
      starts: [["Follow-up"], ["Follow-up"]],
    },
    {
      name: "starts at the reset when a person sent it and nothing resumes the thread",
      autoResume: false,
      createdBy: "user",
      endsAt: 5,
      resetAt: RESET_MINUTES,
      starts: [[], ["Follow-up"]],
    },
    {
      name: "starts after the limited turn continues when the thread resumes by itself",
      autoResume: true,
      createdBy: "user",
      endsAt: 5,
      resetAt: RESET_MINUTES,
      starts: [[], ["Continue where you left off.", "Follow-up"]],
    },
    {
      name: "retries automatic recovery after a transient dispatch error",
      autoResume: true,
      createdBy: "user",
      endsAt: 5,
      resetAt: RESET_MINUTES,
      transient: true,
      starts: [[], ["Continue where you left off.", "Follow-up"]],
    },
    {
      name: "releases the queue after startup recovery at reset",
      autoResume: false,
      createdBy: "user",
      endsAt: 5,
      resetAt: RESET_MINUTES,
      restart: "before",
      starts: [[], ["Follow-up"]],
    },
    {
      name: "keeps continuation first across startup recovery at reset",
      autoResume: true,
      createdBy: "user",
      endsAt: 5,
      resetAt: RESET_MINUTES,
      restart: "before",
      starts: [[], ["Continue where you left off.", "Follow-up"]],
    },
    {
      name: "sends once when startup recovery finds an unclaimed reset start",
      autoResume: false,
      createdBy: "user",
      endsAt: 5,
      resetAt: RESET_MINUTES,
      restart: "unclaimed",
      starts: [[], ["Follow-up"]],
    },
    {
      name: "sends once when a continuation finished just before restart",
      autoResume: true,
      createdBy: "user",
      endsAt: 5,
      resetAt: RESET_MINUTES,
      restart: "continued",
      starts: [[], ["Continue where you left off.", "Follow-up"]],
    },
    {
      name: "requires review after a reset start was claimed before the crash",
      autoResume: false,
      createdBy: "user",
      endsAt: 5,
      resetAt: RESET_MINUTES,
      restart: "claimed",
      starts: [[], []],
    },
    ...(["before", "after"] as const).map((stop) => ({
      name: `honors Stop ${stop} the reset start commits`,
      autoResume: false,
      createdBy: "user" as const,
      endsAt: 5,
      resetAt: RESET_MINUTES,
      stop,
      starts: [[], []] as const,
    })),
    {
      name: "releases another project when a disabled provider cannot resume",
      autoResume: false,
      createdBy: "user",
      endsAt: 5,
      resetAt: RESET_MINUTES,
      disabled: true,
      starts: [[], ["Follow-up"]],
    },
    {
      name: "keeps waiting when the provider gives no reset",
      autoResume: false,
      createdBy: "user",
      endsAt: 5,
      resetAt: null,
      starts: [[], []],
    },
    {
      name: "keeps waiting when the turn started after the reset it reports",
      autoResume: false,
      createdBy: "user",
      endsAt: 5,
      resetAt: -1,
      starts: [[], []],
    },
    {
      name: "keeps the next message waiting when the provider refuses the released one",
      autoResume: false,
      createdBy: "user",
      endsAt: 5,
      resetAt: RESET_MINUTES,
      starts: [[], []],
      refused: true,
    },
  ] as const)("$name", ({ autoResume, createdBy, endsAt, resetAt, starts, ...rest }) =>
    Effect.gen(function* () {
      const refused = "refused" in rest;
      const driver = ProviderDriverKind.make("claudeAgent");
      const instanceId = ProviderInstanceId.make("claudeAgent");
      const modelSelection = { instanceId, model: "claude-test" };
      const cwd = yield* checkpointWorkspace("limited-queue");
      const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
      const sweeps = new Map<string, Effect.Effect<void>>();
      const base = McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "t3-limited-queue-",
        name: "limited-queue",
        adapterRegistry: ProviderAdapterRegistry.layerSingle(
          McpToolkitSupport.makeScriptedProviderAdapter({
            instanceId,
            driver,
            model: modelSelection.model,
            cwd,
            capabilities: ClaudeProviderCapabilities,
            turns,
          }),
        ),
        settings: {
          autoResumeLimitedThreads: autoResume,
          projectSettingsOverrides: {
            [ProjectId.make("project:offline")]: {
              providerInstances: { [instanceId]: { enabled: false } },
            },
          },
        },
        environmentDescriptor: descriptorOf(
          EnvironmentId.make("environment:limited-queue"),
          "Limited Queue",
        ),
      });
      const layerTest = UsageLimitRecoveryWorker.layer.pipe(
        Layer.provide(
          Layer.succeed(Scheduler.Scheduler, {
            register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
              Effect.gen(function* () {
                const context = yield* Effect.context<R>();
                sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
              }),
          }),
        ),
        Layer.provideMerge(base),
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make("thread:limited-queue");
        const startMs = DateTime.toEpochMillis(yield* DateTime.now);
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          eventSink
            .latestSequence()
            .pipe(
              Effect.flatMap((afterSequence) =>
                orchestrator
                  .streamDomainEventsFrom(afterSequence)
                  .pipe(
                    Stream.filter(predicate),
                    Stream.take(1),
                    Stream.runDrain,
                    Effect.forkScoped,
                  ),
              ),
            );
        const send = Effect.fnUntraced(function* (
          text: string,
          sender: {
            readonly createdBy: "user" | "agent";
            readonly creationSource: "web" | "mcp" | "provider";
          },
          mode: "start_immediately" | "queue_after_active",
        ) {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`send:${text}`),
            threadId,
            messageId: MessageId.make(`message:${text}`),
            text,
            attachments: [],
            dispatchMode: { type: mode },
            ...sender,
          });
          yield* worker.drain();
        });
        const runningTurn = watch(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        );
        const endTurn = Effect.fnUntraced(function* (
          { turn, events }: McpToolkitSupport.ScriptedStartedTurn,
          outcome:
            | { readonly status: "completed"; readonly failure: null }
            | {
                readonly status: "failed";
                readonly failure: OrchestrationV2ProviderFailure;
                readonly failureItemOrdinal: number;
              },
        ) {
          const completedAt = yield* DateTime.now;
          const { providerTurns } = yield* orchestrator.getThreadProjection(threadId);
          const providerTurn = providerTurns.find((item) => item.runAttemptId === turn.attemptId)!;
          const ended = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === turn.runId &&
              event.payload.status === outcome.status,
          );
          yield* Effect.forEach(
            [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: { ...providerTurn, status: outcome.status, completedAt },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: providerTurn.providerThreadId,
                providerTurnId: providerTurn.id,
                runOrdinal: turn.runOrdinal,
                threadDisposition: "reusable",
                ...outcome,
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
            (event) => Queue.offer(events, event),
            { discard: true },
          );
          yield* Fiber.join(ended);
          if (
            "restart" in rest &&
            rest.restart === "continued" &&
            outcome.status === "completed" &&
            turns.length === 3
          ) {
            yield* worker.runOnce({ lane: "housekeeping" });
          } else yield* worker.drain();
        });
        const hitLimit = (index: number) =>
          endTurn(turns[index]!, {
            status: "failed",
            failureItemOrdinal: 1,
            failure: {
              class: "usage_limit",
              message: "Claude API rate limit reached. Try again later.",
              code: null,
              retryable: true,
              resetAt:
                resetAt === null
                  ? null
                  : DateTime.formatIso(DateTime.makeUnsafe(startMs + resetAt * 60_000)),
            },
          });
        const sweep = Effect.suspend(() => sweeps.get("usage-limit-recovery")!).pipe(
          Effect.andThen(worker.drain()),
        );
        // The messages whose runs started after the background wake.
        const texts = Effect.map(orchestrator.getThreadProjection(threadId), ({ messages, runs }) =>
          runs
            .filter((run) => run.status !== "queued")
            .slice(2)
            .map((run) => messages.find((message) => message.id === run.userMessageId)!.text),
        );
        let completed = 2;
        const completeNext = Effect.gen(function* () {
          const next = turns[completed];
          if (next === undefined) return;
          completed++;
          yield* orchestrator.getThreadProjection(threadId).pipe(
            Effect.repeat({
              until: ({ providerTurns }) =>
                providerTurns.some(
                  (item) => item.runAttemptId === next.turn.attemptId && item.status === "running",
                ),
              times: 200,
            }),
          );
          yield* endTurn(next, { status: "completed", failure: null });
        });
        // Run-end reactions start the queue on their own fiber.
        const settledTexts = (expected: ReadonlyArray<string>) =>
          texts.pipe(
            Effect.repeat({ until: (sent) => sent.length >= expected.length, times: 200 }),
            Effect.tap(() => worker.drain()),
            Effect.andThen(texts),
          );

        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:limited-queue"),
          title: "Limited",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        const first = yield* runningTurn;
        yield* send("Work", { createdBy: "user", creationSource: "web" }, "start_immediately");
        yield* Fiber.join(first);
        yield* hitLimit(0);
        const second = yield* runningTurn;
        yield* send(
          "Background task completed.",
          { createdBy: "agent", creationSource: "provider" },
          "queue_after_active",
        );
        yield* Fiber.join(second);
        assert.lengthOf(turns, 2);

        yield* TestClock.setTime(startMs + endsAt * 60_000 - 1000);
        yield* send(
          "Follow-up",
          { createdBy, creationSource: createdBy === "user" ? "web" : "mcp" },
          "queue_after_active",
        );
        yield* TestClock.setTime(startMs + endsAt * 60_000);
        yield* hitLimit(1);
        const offline = ThreadId.make("offline");
        if ("disabled" in rest) {
          const now = yield* DateTime.now;
          const runId = RunId.make("offline-run");
          const error = (yield* orchestrator.getThreadProjection(threadId)).turnItems.findLast(
            (item) => item.type === "error",
          )!;
          const thread = makeThread(offline, now, {
            providerInstanceId: instanceId,
            modelSelection,
            limitRecovery: { runId, resetAt: error.failure.resetAt!, autoResume: true },
          });
          yield* eventSink.write({
            events: [
              threadCreatedEvent("event:offline", thread, now),
              runEvent(
                "event:offline-run",
                "run.created",
                makeRun(offline, runId, now, {
                  providerInstanceId: instanceId,
                  modelSelection,
                  status: "failed",
                  completedAt: now,
                }),
                now,
              ),
              turnItemUpdatedEvent(
                "event:offline-error",
                {
                  ...error,
                  id: TurnItemId.make("item:offline"),
                  threadId: offline,
                  runId,
                  nodeId: null,
                  providerThreadId: null,
                  providerTurnId: null,
                },
                now,
              ),
            ],
          });
        }
        yield* sweep;
        assert.deepEqual(yield* settledTexts(starts[0]), [...starts[0]]);

        if ("restart" in rest && rest.restart === "before") {
          const recovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;
          yield* recovery.prepareForShutdown;
          yield* recovery.reconcile("shutdown");
        }
        // The sweeps before the reset record when to look again; nothing else wakes the worker.
        yield* sweep;
        yield* TestClock.setTime(startMs + (RESET_MINUTES + 2) * 60_000);
        const store = yield* ProjectionStore.ProjectionStoreV2;
        assert.deepEqual(
          (yield* store.getLimitedQueues(yield* DateTime.now)).threadIds,
          resetAt === RESET_MINUTES && endsAt < resetAt ? [threadId] : [],
          "only a reset after the thread's last run needs the sweep",
        );

        if ("transient" in rest) {
          const threads = yield* ThreadManagement.ThreadManagementService;
          using dispatch = vi.spyOn(threads, "dispatch").mockReturnValueOnce(
            Effect.fail(
              new Orchestrator.OrchestratorDispatchError({
                commandId: CommandId.make("transient"),
                commandType: "run.start",
                cause: new Error("SQLITE_BUSY"),
              }),
            ),
          );
          yield* sweep;
          assert.equal(dispatch.mock.calls.length, 1);
          assert.isTrue(
            (yield* orchestrator.getThreadProjection(threadId)).thread.limitRecovery?.autoResume,
          );
        }
        if ("restart" in rest || "stop" in rest) {
          if ("restart" in rest && rest.restart === "continued") {
            yield* sweep;
            const stored = yield* watch(
              (event) => event.type === "run.updated" && event.payload.status === "starting",
            );
            yield* completeNext;
            yield* Fiber.join(stored);
            assert.lengthOf(turns, 3);
            assert.deepEqual(yield* texts, [...starts[1]]);
          } else if (
            ("restart" in rest && rest.restart !== "before") ||
            ("stop" in rest && rest.stop === "after")
          ) {
            yield* orchestrator.releaseLimitedQueues();
            assert.deepEqual(yield* texts, ["Follow-up"]);
          }
          if ("restart" in rest && rest.restart === "claimed") {
            const outbox = yield* EffectOutbox.EffectOutboxV2;
            const claim = yield* outbox.claimNext({ workerId: "lost", lane: "recovery" });
            assert.equal(Option.getOrThrow(claim).threadId, threadId);
          }
          if ("stop" in rest) {
            yield* orchestrator.dispatch({
              type: "thread.stop",
              commandId: CommandId.make("stop"),
              threadId,
            });
          }
          const recovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;
          yield* recovery.recover;
          yield* recovery.recover;
          if ("stop" in rest || ("restart" in rest && rest.restart === "claimed")) {
            yield* sweep;
            yield* sweep;
            assert.lengthOf(turns, 2);
            return;
          }
        }
        if (refused) {
          yield* send("Later", { createdBy, creationSource: "web" }, "queue_after_active");
          const { runs, messages, turnItems } = yield* orchestrator.getThreadProjection(threadId);
          const released = runs.find(
            (run) =>
              messages.find((message) => message.id === run.userMessageId)?.text === "Follow-up",
          )!;
          const occurredAt = yield* DateTime.now;
          const error = turnItems.findLast((item) => item.type === "error")!;
          yield* eventSink.write({
            events: [
              turnItemUpdatedEvent(
                "event:limited-queue:refused-item",
                {
                  ...error,
                  id: TurnItemId.make("item:limited-queue:refused"),
                  runId: released.id,
                  nodeId: released.rootNodeId,
                  updatedAt: occurredAt,
                },
                occurredAt,
              ),
              runEvent(
                "event:limited-queue:refused-run",
                "run.updated",
                { ...released, status: "failed", startedAt: null, completedAt: occurredAt },
                occurredAt,
              ),
            ],
          });
          yield* orchestrator.resumeQueuedRuns;
          yield* worker.drain();
          assert.deepEqual(yield* texts, ["Follow-up"]);
          return;
        }
        for (let round = 0; round < 3; round++) {
          yield* sweep;
          yield* completeNext;
          yield* settledTexts(starts[1]);
        }
        assert.deepEqual(yield* texts, [...starts[1]]);
        if ("disabled" in rest) {
          const failed = yield* orchestrator.getThreadProjection(offline);
          assert.isFalse(failed.thread.limitRecovery?.autoResume);
          const notices = failed.turnItems.filter((item) => item.type === "system_notice");
          assert.lengthOf(notices, 1);
          assert.match(notices[0]!.message, /disabled/i);
        }
        if ("restart" in rest) assert.equal(turns.length, 2 + starts[1].length);
      }).pipe(Effect.provide(layerTest));
    }),
  );
});
