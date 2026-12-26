import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  MessageId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshot } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { VcsProcessExitError } from "@t3tools/contracts/vcs";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlError from "effect/sql/SqlError";
import * as TestClock from "effect/testing/TestClock";

import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "./ProviderTurnStartService.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const threadId = ThreadId.make("thread:effect-worker-restart");
const providerThreadId = ProviderThreadId.make("provider-thread:effect-worker-restart");
const runId = RunId.make("run:effect-worker-restart");
const { layerAll: layerPersistence } = makePersistenceLayers();

function makeExecutorLayer(input: {
  readonly continueAfterRestart?: boolean;
  readonly rollback?: CheckpointRollbackService.CheckpointRollbackServiceV2Shape["execute"];
  readonly steer?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["steer"];
  readonly decorateThreads: (
    threads: ThreadManagementService.ThreadManagementService["Service"],
  ) => ThreadManagementService.ThreadManagementService["Service"];
}) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const baseRuntime = ProviderReplayHarness.layerWithRegistry(
    { name: "effect-worker-executor" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings:
        input.continueAfterRestart === true ? { continueThreadsAfterServerUpdate: true } : {},
    },
  );
  const decoratedThreads = Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      return ThreadManagementService.ThreadManagementService.of(input.decorateThreads(threads));
    }),
  ).pipe(Layer.provide(baseRuntime));
  const overrides = Layer.mergeAll(
    decoratedThreads,
    ServerSettings.layerTest(
      input.continueAfterRestart === true ? { continueThreadsAfterServerUpdate: true } : {},
    ),
    Layer.effect(
      ProviderTurnControlService.ProviderTurnControlServiceV2,
      Effect.map(ProviderTurnControlService.ProviderTurnControlServiceV2, (control) => ({
        ...control,
        ...(input.steer === undefined ? {} : { steer: input.steer }),
      })),
    ).pipe(
      Layer.provide(ProviderTurnControlService.layer),
      Layer.provide(McpAppModelContext.layer.pipe(Layer.provide(layerDatabase))),
      Layer.provide(baseRuntime),
    ),
    Layer.succeed(
      ProviderTurnStartService.ProviderTurnStartServiceV2,
      ProviderTurnStartService.ProviderTurnStartServiceV2.of({
        failStartingRun: () => Effect.void,
        start: () => Effect.void,
      }),
    ),
    Layer.succeed(
      RunFinalizationService.RunFinalizationService,
      RunFinalizationService.RunFinalizationService.of({ finalize: () => Effect.void }),
    ),
    Layer.succeed(
      RuntimeRequestService.RuntimeRequestServiceV2,
      RuntimeRequestService.RuntimeRequestServiceV2.of({ respond: () => Effect.void }),
    ),
    Layer.succeed(
      CheckpointRollbackService.CheckpointRollbackServiceV2,
      CheckpointRollbackService.CheckpointRollbackServiceV2.of({
        execute: input.rollback ?? (() => Effect.void),
      }),
    ),
  );
  return Layer.fresh(EffectWorker.layerExecutor).pipe(
    Layer.provide(Layer.merge(baseRuntime, overrides)),
  );
}

it.effect(
  "a 429 delays only that provider and retries rotate parents at the configured capacity",
  () =>
    Effect.gen(function* () {
      const launches = yield* DelegateLaunches.DelegateLaunches;
      const instance = ProviderInstanceId.make("codex");
      const context = { timedRetries: new Map<string, number>() };
      const limit = {
        id: TurnItemId.make("retry"),
        providerThreadId,
        startedAt: yield* DateTime.now,
        failure: {
          class: "transport_error",
          code: "responseStreamDisconnected",
          message: "exceeded retry limit, last status: 429 Too Many Requests",
          retryable: true,
        },
        retry: { attempt: 1, maxAttempts: null, retryDelayMs: 10_000 },
      } as const;
      yield* launches.observe(
        instance,
        {
          ...limit,
          status: "running",
          updatedAt: yield* DateTime.now,
        },
        context,
      );
      const slot = { capacity: 1, release: Effect.void };
      const started: number[] = [];
      const first = yield* Deferred.make<void>();
      const batch = yield* Effect.forEach(
        [threadId, threadId, ThreadId.make("other-parent")],
        (parent, index) =>
          Effect.gen(function* () {
            const attempt = RunAttemptId.make(String(index));
            const { valid } = yield* launches.acquire(instance, parent, attempt, slot);
            assert.isTrue(yield* valid);
            started.push(index);
            if (index === 0) yield* Deferred.await(first);
            yield* launches.finish(attempt, true);
          }).pipe(Effect.scoped),
        { concurrency: "unbounded" },
      ).pipe(Effect.forkScoped);
      yield* TestClock.adjust(9_999);
      // A failed continuation emits both a failed retry item and the turn terminal.
      const failed = { ...limit, status: "failed", updatedAt: yield* DateTime.now } as const;
      yield* launches.observe(instance, failed, context);
      yield* launches.observe(
        instance,
        { ...failed, id: TurnItemId.make("continuation") },
        context,
      );
      const independent = yield* launches
        .acquire(ProviderInstanceId.make("other"), threadId, RunAttemptId.make("other"), slot)
        .pipe(
          Effect.flatMap((admission) => admission.valid),
          Effect.scoped,
        );
      assert.isTrue(independent);
      assert.deepEqual(started, []);
      yield* TestClock.adjust(1);
      assert.deepEqual(started, [0]);
      yield* TestClock.adjust("65 seconds");
      assert.deepEqual(started, [0]);
      yield* Deferred.succeed(first, undefined);
      yield* TestClock.adjust(1);
      assert.deepEqual(started, [0, 2]);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(batch);
      assert.deepEqual(started, [0, 2, 1]);
    }).pipe(
      Effect.provide(
        DelegateLaunches.layer.pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
      ),
    ),
);

type QuotaAccounts = NonNullable<UsageLimitSourceSnapshot["quotaAccounts"]>;

const quotaAccount = (
  id: string,
  windows: Record<string, number>,
  instance = "antigravity",
): QuotaAccounts[number] => ({
  id,
  label: id,
  providerInstanceId: ProviderInstanceId.make(instance),
  windows: Object.entries(windows).map(([window, usedPercent]) => ({
    id: window,
    kind: "weekly",
    label: window,
    usedPercent,
  })),
});

// The launch queue needs several fiber turns to answer, and each step gives it some.
const settleQueue = TestClock.adjust("1 second").pipe(Effect.repeat({ times: 9 }));

/** Holds a gateway's model behind a usage limit. Only the server's own reads reach the source. */
const withLimitedGateway = <E>(
  resetIn: Duration.Input | null,
  body: (input: {
    readonly hitLimit: (model: string, duration: Duration.Input | null) => Effect.Effect<void>;
    readonly send: (model: string) => Effect.Effect<number | "waiting" | "started">;
    /** What the source answers next. Null fails the read. */
    readonly answer: (accounts: QuotaAccounts | null) => Effect.Effect<void>;
    readonly refresh: Effect.Effect<void>;
    readonly reads: Effect.Effect<number>;
    /** Sends a delegate and returns a reader of its outcome. */
    readonly delegate: Effect.Effect<Effect.Effect<"waiting" | "started" | "limited">>;
  }) => Effect.Effect<void, E>,
  { driverKind, model } = { driverKind: "antigravity", model: "gemini-4-neon" },
) =>
  Effect.gen(function* () {
    const instanceId = ProviderInstanceId.make(driverKind);
    const driver = ProviderDriverKind.make(driverKind);
    const provider = {
      instanceId,
      driver,
      auth: { status: "authenticated", type: "gateway" },
      checkedAt: DateTime.formatIso(yield* DateTime.now),
      models: [{ slug: "gemini-4-neon", aliases: ["antigravity-default"] }],
    } as unknown as ServerProvider;
    const instance = {
      instanceId,
      driverKind: driver,
      snapshot: { getSnapshot: Effect.succeed(provider) },
    } as unknown as ProviderInstance;
    const layerInstances = Layer.effect(
      ProviderInstanceRegistry.ProviderInstanceRegistry,
      Effect.map(ProviderInstanceRegistry.ProviderInstanceRegistry, (registry) => ({
        ...registry,
        getInstance: () => Effect.succeed(instance),
        listInstances: Effect.succeed([instance]),
      })),
    ).pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty));
    const next = yield* Ref.make<QuotaAccounts | null>(null);
    const current = yield* Ref.make<ReadonlyArray<UsageLimitSourceSnapshot>>([]);
    const reads = yield* Ref.make(0);
    const changes = yield* Queue.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();
    const refresh = Effect.gen(function* () {
      const quotaAccounts = yield* Ref.get(next);
      const snapshot: UsageLimitSourceSnapshot = {
        id: UsageLimitSourceId.make("gateway"),
        kind: "http",
        label: "Gateway",
        checkedAt: DateTime.formatIso(yield* DateTime.now),
        accounts: [],
        ...(quotaAccounts ? { quotaAccounts } : { error: "Could not read the HTTP quota source." }),
      };
      yield* Ref.update(reads, (count) => count + 1);
      yield* Ref.set(current, [snapshot]);
      yield* Queue.offer(changes, [snapshot]);
    });
    const layerSources = Layer.succeed(UsageLimitSources.UsageLimitSources, {
      current: Ref.get(current),
      refresh,
      consumeResetCredit: () => Effect.die("unused"),
      streamChanges: Stream.fromQueue(changes),
    });

    yield* Effect.gen(function* () {
      const launches = yield* DelegateLaunches.DelegateLaunches;
      const failedAt = yield* DateTime.now;
      const hitLimit = (model: string, resetIn: Duration.Input | null) =>
        launches.observe(
          instanceId,
          {
            id: TurnItemId.make("limited"),
            providerThreadId,
            startedAt: failedAt,
            updatedAt: failedAt,
            status: "failed",
            failure: {
              class: "usage_limit",
              code: null,
              message: "Usage limit reached for every credential.",
              retryable: false,
              resetAt:
                resetIn === null
                  ? null
                  : DateTime.formatIso(DateTime.addDuration(failedAt, resetIn)),
            },
          },
          { timedRetries: new Map(), model },
        );
      yield* hitLimit(model, resetIn);
      const resetAt = DateTime.toEpochMillis(DateTime.addDuration(failedAt, resetIn ?? 0));
      const scope = yield* Effect.scope;
      let sent = 0;
      const start = (model: string) =>
        Effect.gen(function* () {
          const outcome = yield* Ref.make<"waiting" | "started" | number>("waiting");
          yield* launches
            .acquire(
              instanceId,
              threadId,
              RunAttemptId.make(`gateway-${++sent}`),
              { capacity: 1, release: Effect.void },
              model,
            )
            .pipe(
              Effect.tap(({ refusedUntil, valid }) =>
                Effect.gen(function* () {
                  if (refusedUntil !== undefined) {
                    yield* Ref.set(outcome, refusedUntil);
                  } else if (yield* valid) yield* Ref.set(outcome, "started");
                }),
              ),
              Effect.scoped,
              Effect.forkIn(scope),
            );
          yield* settleQueue;
          return Ref.get(outcome);
        });
      const delegate = start(model).pipe(
        Effect.map((result) =>
          result.pipe(
            Effect.map((outcome) => {
              if (typeof outcome !== "number") return outcome;
              assert.equal(outcome, resetAt);
              return "limited" as const;
            }),
          ),
        ),
      );
      yield* body({
        hitLimit,
        send: (name) => start(name).pipe(Effect.flatten),
        answer: (accounts) => Ref.set(next, accounts),
        refresh,
        reads: Ref.get(reads),
        delegate,
      });
    }).pipe(
      Effect.provide(
        DelegateLaunches.layer.pipe(Layer.provide(Layer.merge(layerInstances, layerSources))),
      ),
    );
  }).pipe(Effect.scoped);

it.effect("Gemini can start while Antigravity's third-party pool is exhausted", () =>
  withLimitedGateway(
    "4 minutes",
    ({ send }) =>
      Effect.gen(function* () {
        assert.equal(yield* send("gemini-4-neon"), "started");
        assert.equal(yield* send("gpt-5"), "waiting");
      }),
    { driverKind: "antigravity", model: "claude-sonnet-4" },
  ),
);

it.effect("Gemini and third-party quota holds retain separate deadlines and refills", () =>
  withLimitedGateway("48 hours", ({ hitLimit, send, answer, refresh }) =>
    Effect.gen(function* () {
      const claude = "claude-sonnet-4";
      assert.equal(yield* send("antigravity-default"), 48 * 60 * 60_000);
      assert.equal(yield* send(claude), "started");
      yield* hitLimit(claude, "12 hours");
      const reset = yield* send(claude);
      yield* answer([quotaAccount("mixed", { "gemini-weekly": 0, "3p-weekly": 100 })]);
      yield* refresh;
      yield* settleQueue;
      assert.equal(yield* send("gemini-4-neon"), "started");
      assert.equal(yield* send(claude), 12 * 60 * 60_000);
      assert.equal(yield* send("gpt-5"), 12 * 60 * 60_000);
      assert.equal(reset, 12 * 60 * 60_000);
      yield* TestClock.adjust("12 hours");
      assert.equal(yield* send(claude), "started");
    }),
  ),
);

it.effect.each(["gemini-4-neon", "unresolved"])(
  "retries %s after an undated limit when no quota source answers",
  (model) =>
    withLimitedGateway(
      null,
      ({ delegate }) =>
        Effect.gen(function* () {
          const outcome = yield* delegate;
          assert.equal(yield* outcome, "waiting");
          yield* TestClock.adjust("10 minutes");
          assert.equal(yield* outcome, "started");
        }),
      { driverKind: "antigravity", model },
    ),
);

it.effect("retries an unmapped quota at its reset without a quota source", () =>
  withLimitedGateway(
    "2 minutes",
    ({ delegate }) =>
      Effect.gen(function* () {
        const outcome = yield* delegate;
        assert.equal(yield* outcome, "waiting");
        yield* TestClock.adjust("2 minutes");
        assert.equal(yield* outcome, "started");
      }),
    { driverKind: "antigravity", model: "unresolved" },
  ),
);

it.effect("a quota without a reset waits for a matching reading", () =>
  withLimitedGateway("48 hours", ({ hitLimit, send, answer, refresh }) =>
    Effect.gen(function* () {
      yield* hitLimit("gpt-5", null);
      yield* answer([quotaAccount("partial", { "gemini-weekly": 0 })]);
      yield* refresh;
      yield* TestClock.adjust("6 minutes");
      assert.equal(yield* send("claude-sonnet-4"), "waiting");
      yield* answer([quotaAccount("refill", { "3p-weekly": 0 })]);
      yield* refresh;
      yield* settleQueue;
      assert.equal(yield* send("gpt-5"), "started");
    }),
  ),
);

it.effect("an unidentified Antigravity quota needs fresh room in both pools", () =>
  withLimitedGateway(
    "48 hours",
    ({ answer, delegate, refresh }) =>
      Effect.gen(function* () {
        yield* answer([quotaAccount("stale", { "gemini-weekly": 0, "3p-weekly": 0 })]);
        yield* refresh;
        assert.equal(yield* yield* delegate, "limited");
        yield* answer([quotaAccount("partial", { "gemini-weekly": 0 })]);
        yield* refresh;
        yield* settleQueue;
        assert.equal(yield* yield* delegate, "limited");
        yield* answer([quotaAccount("full", { "gemini-weekly": 0, "3p-weekly": 0 })]);
        yield* refresh;
        yield* settleQueue;
        assert.equal(yield* yield* delegate, "started");
      }),
    { driverKind: "antigravity", model: "unresolved" },
  ),
);

it.effect("a quota source showing room lets the next delegate start before a long reset", () =>
  withLimitedGateway("48 hours", ({ answer, delegate, refresh }) =>
    Effect.gen(function* () {
      const spent = quotaAccount("spent", { "gemini-weekly": 100, "3p-weekly": 0 });
      yield* answer([spent]);
      yield* refresh;
      assert.equal(yield* yield* delegate, "limited");
      yield* TestClock.adjust("1 hour");
      assert.equal(yield* yield* delegate, "limited", "Claude and GPT room does not serve Gemini");
      yield* answer([spent, quotaAccount("other", { "gemini-weekly": 0 })]);
      yield* TestClock.adjust("5 minutes");
      assert.equal(yield* yield* delegate, "started");
    }),
  ),
);

it.effect("a quota source showing room lifts the limit of an OpenCode upstream", () =>
  withLimitedGateway(
    "48 hours",
    ({ answer, delegate, reads, refresh }) =>
      Effect.gen(function* () {
        yield* answer([quotaAccount("account", { weekly: 100 }, "opencode")]);
        yield* refresh;
        assert.equal(yield* yield* delegate, "limited");
        yield* answer([quotaAccount("account", { weekly: 0 }, "opencode")]);
        yield* TestClock.adjust("5 minutes");
        assert.equal(yield* reads, 2);
        assert.equal(yield* yield* delegate, "started");
      }),
    { driverKind: "opencode", model: "anthropic/claude-test" },
  ),
);

it.effect("a quota source showing room releases a delegate waiting for a short reset", () =>
  withLimitedGateway("4 minutes", ({ answer, delegate, refresh }) =>
    Effect.gen(function* () {
      const outcome = yield* delegate;
      assert.equal(yield* outcome, "waiting");
      yield* answer([quotaAccount("account", { "gemini-weekly": 0 })]);
      yield* refresh;
      yield* settleQueue;
      assert.equal(yield* outcome, "started");
    }),
  ),
);

it.effect("a reading without the held model's windows keeps the limit", () =>
  withLimitedGateway("48 hours", ({ answer, delegate, refresh }) =>
    Effect.gen(function* () {
      yield* answer([quotaAccount("partial", { "3p-weekly": 100 })]);
      yield* refresh;
      yield* TestClock.adjust("5 minutes");
      assert.equal(yield* yield* delegate, "limited");
    }),
  ),
);

it.effect("a failed read of a bound quota source does not end the reads", () =>
  withLimitedGateway("48 hours", ({ answer, delegate, refresh }) =>
    Effect.gen(function* () {
      yield* answer([quotaAccount("account", { "gemini-weekly": 100 })]);
      yield* refresh;
      yield* answer(null);
      yield* TestClock.adjust("5 minutes");
      yield* answer([quotaAccount("account", { "gemini-weekly": 0 })]);
      yield* TestClock.adjust("5 minutes");
      assert.equal(yield* yield* delegate, "started");
    }),
  ),
);

it.effect("a quota source is read only while it serves a limited instance", () =>
  withLimitedGateway("48 hours", ({ answer, delegate, reads, refresh }) =>
    Effect.gen(function* () {
      yield* answer([quotaAccount("other", { "gemini-weekly": 0 }, "antigravity_2")]);
      yield* refresh;
      yield* answer(null);
      yield* refresh;
      yield* TestClock.adjust("1 hour");
      assert.equal(yield* reads, 2);
      assert.equal(yield* yield* delegate, "limited");
      yield* answer([quotaAccount("account", { "gemini-weekly": 100 })]);
      yield* refresh;
      yield* TestClock.adjust("49 hours");
      const afterReset = yield* reads;
      yield* TestClock.adjust("1 hour");
      assert.isAbove(afterReset, 3);
      assert.equal(yield* reads, afterReset);
    }),
  ),
);

const lockedIndexMessage =
  "Git's index is locked. Wait for other Git operations to finish, then try again.";
const rollbackCheckpointId = CheckpointId.make("checkpoint:effect-worker-rollback");
const rollbackScopeId = CheckpointScopeId.make("checkpoint-scope:effect-worker-rollback");

it.effect("reports a rollback blocked by a held Git index lock only after the last attempt", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const timestamp = DateTime.formatIso(now);
    const failures = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = makeExecutorLayer({
      rollback: () =>
        Effect.fail(
          new CheckpointRollbackService.CheckpointRollbackExecutionError({
            reason: "unexpected-failure",
            threadId,
            providerThreadId,
            checkpointId: rollbackCheckpointId,
            cause: new CheckpointService.CheckpointRestoreError({
              scopeId: rollbackScopeId,
              checkpointId: rollbackCheckpointId,
              cause: new VcsProcessExitError({
                operation: "GitVcsDriverCore.restoreCheckpoint",
                command: "git",
                cwd: "/private/repo",
                exitCode: 128,
                detail: lockedIndexMessage,
                failureKind: "command-failed",
              }),
            }),
          }),
        ),
      decorateThreads: (threads) => ({
        ...threads,
        dispatch: (command) =>
          Ref.update(failures, (current) =>
            command.type === "checkpoint.rollback.fail" ? [...current, command.message] : current,
          ).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
      }),
    });
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      const rollback: EffectOutbox.OrchestrationEffectV2 = {
        id: "effect:rollback:git-lock",
        commandId: CommandId.make("command:rollback:git-lock"),
        threadId,
        request: {
          type: "provider-thread.rollback",
          providerThreadId,
          checkpointId: rollbackCheckpointId,
          scopeId: rollbackScopeId,
          restoreFiles: true,
        },
        status: "running",
        attemptCount: 1,
        availableAt: timestamp,
        leaseOwner: "test-worker",
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        lastError: null,
      };
      yield* Effect.flip(executor.execute(rollback, { willRetry: true }));
      assert.deepEqual(yield* Ref.get(failures), []);
      yield* Effect.flip(executor.execute(rollback, { willRetry: false }));
    }).pipe(Effect.provide(layer));
    assert.deepEqual(yield* Ref.get(failures), [lockedIndexMessage]);
  }),
);

it.effect("settles a delegated child once its restart continuation fails for good", () =>
  Effect.gen(function* () {
    const timestamp = DateTime.formatIso(yield* DateTime.now);
    const recovered = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
    const layer = makeExecutorLayer({
      continueAfterRestart: true,
      decorateThreads: (threads) => ({
        ...threads,
        getThreadRecords: () => Effect.fail(new Error("provider instance removed") as never),
        recoverDelegatedTask: (childThreadId) =>
          Ref.update(recovered, (ids) => [...ids, childThreadId]),
      }),
    });
    const effect: EffectOutbox.OrchestrationEffectV2 = {
      id: `effect:restart-continuation:${runId}`,
      commandId: CommandId.make("command:restart-continuation-failure"),
      threadId,
      request: { type: "provider-runtime.continue", sourceRunId: runId },
      status: "running",
      attemptCount: 1,
      availableAt: timestamp,
      leaseOwner: "test-worker",
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
      lastError: null,
    };
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(executor.execute(effect, { willRetry: true }))),
      );
      assert.deepEqual(yield* Ref.get(recovered), []);
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(executor.execute(effect, { willRetry: false }))),
      );
      assert.deepEqual(yield* Ref.get(recovered), [threadId]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a steer never reads every run of the thread", () =>
  Effect.gen(function* () {
    const timestamp = DateTime.formatIso(yield* DateTime.now);
    const providerTurnId = ProviderTurnId.make("provider-turn:steer");
    const steer: EffectOutbox.OrchestrationEffectV2 = {
      id: "effect:steer",
      commandId: CommandId.make("command:steer"),
      threadId,
      request: {
        type: "provider-turn.steer",
        providerSessionId: ProviderSessionId.make("provider-session:steer"),
        providerThreadId,
        providerTurnId,
        messageId: MessageId.make("message:steer"),
      },
      status: "running",
      attemptCount: 1,
      availableAt: timestamp,
      leaseOwner: "test-worker",
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
      lastError: null,
    };
    const readsAfter = Effect.fnUntraced(function* (
      outcome: Effect.Effect<void, ProviderTurnControlService.ProviderTurnControlError>,
    ) {
      const reads = yield* Ref.make<ReadonlyArray<"every run" | "narrowed">>([]);
      yield* Effect.gen(function* () {
        const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
        yield* Effect.exit(executor.execute(steer, { willRetry: true }));
      }).pipe(
        Effect.provide(
          makeExecutorLayer({
            steer: () => outcome,
            decorateThreads: (threads) => ({
              ...threads,
              getThreadRecords: (id, fields, filter) =>
                Ref.update(reads, (current) => [
                  ...current,
                  fields.some((field) => field === "runs") &&
                  filter?.runForMessageId === undefined &&
                  filter?.runIds === undefined
                    ? ("every run" as const)
                    : ("narrowed" as const),
                ]).pipe(Effect.andThen(threads.getThreadRecords(id, fields, filter))),
            }),
          }),
        ),
      );
      return yield* Ref.get(reads);
    });

    const accepted = yield* readsAfter(Effect.void);
    const turnEnded = yield* readsAfter(
      Effect.fail(
        new ProviderTurnControlService.ProviderTurnControlError({
          threadId,
          operation: "steer",
          providerTurnId,
          turnCompleted: true,
        }),
      ),
    );
    assert.notInclude(accepted, "every run");
    assert.notInclude(turnEnded, "every run");
  }),
);

it.effect("keeps requeueing a failed claim while the database is locked", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const effectId = "effect:worker-requeue-lock-timeout";
    const workerId = "worker-requeue-lock-timeout";
    yield* outbox.enqueue([
      {
        id: effectId,
        commandId: CommandId.make("command:worker-requeue-lock-timeout"),
        threadId,
        request: { type: "provider-runtime.continue", sourceRunId: runId },
      },
    ]);

    const lockedWrites = yield* Ref.make(3);
    const requeued = yield* Ref.make(false);
    const firstLockTimeout = yield* Deferred.make<void>();
    const layerOutbox = Layer.succeed(
      EffectOutbox.EffectOutboxV2,
      EffectOutbox.EffectOutboxV2.of({
        ...outbox,
        retry: (input) =>
          Effect.gen(function* () {
            if ((yield* Ref.getAndUpdate(lockedWrites, (count) => count - 1)) > 0) {
              yield* Deferred.succeed(firstLockTimeout, undefined);
              return yield* new EffectOutbox.EffectOutboxError({
                operation: "retry",
                effectId,
                cause: new SqlError.SqlError({
                  reason: new SqlError.LockTimeoutError({ cause: null }),
                }),
              });
            }
            const result = yield* outbox.retry(input);
            yield* Ref.set(requeued, true);
            return result;
          }),
      }),
    );
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.fail(
            new EffectWorker.OrchestrationEffectExecutionError({
              effectId,
              effectType: "provider-runtime.continue",
              cause: "simulated database is locked",
            }),
          ),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const workerFiber = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.forkChild,
    );
    yield* Deferred.await(firstLockTimeout);
    yield* TestClock.adjust(Duration.millis(99));
    assert.isFalse(yield* Ref.get(requeued));
    yield* TestClock.adjust(Duration.seconds(1));
    yield* Effect.exit(Fiber.join(workerFiber));

    assert.isTrue(yield* Ref.get(requeued));
    const stored = yield* outbox.get(effectId);
    assert.isTrue(Option.isSome(stored));
    if (Option.isSome(stored)) {
      assert.equal(stored.value.status, "pending");
    }
  }).pipe(Effect.provide(Layer.fresh(layerPersistence))),
);

it.effect("arms cancellation before the durable pre-execution check", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const effectId = "effect:worker-cancellation-registration-race";
    const workerId = "worker-cancellation-registration-race";
    yield* outbox.enqueue([
      {
        id: effectId,
        commandId: CommandId.make("command:worker-cancellation-registration-race"),
        threadId: ThreadId.make("thread:worker-cancellation-registration-race"),
        request: { type: "terminal.cleanup" },
      },
    ]);

    const signal = yield* Deferred.make<void>();
    let cancellationArmed = false;
    const executionCount = yield* Ref.make(0);
    const settlementCount = yield* Ref.make(0);
    const layerOutbox = Layer.succeed(
      EffectOutbox.EffectOutboxV2,
      EffectOutbox.EffectOutboxV2.of({
        ...outbox,
        awaitCancellation: () => {
          cancellationArmed = true;
          return Deferred.await(signal);
        },
        get: (id) =>
          Effect.gen(function* () {
            if (id === effectId && cancellationArmed) {
              yield* Deferred.succeed(signal, undefined);
            }
            return yield* outbox.get(id);
          }),
        succeed: (input) =>
          outbox
            .succeed(input)
            .pipe(Effect.tap(() => Ref.update(settlementCount, (count) => count + 1))),
      }),
    );
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.yieldNow.pipe(Effect.andThen(Ref.update(executionCount, (count) => count + 1))),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    if (Exit.isFailure(exit)) {
      assert.fail(Cause.pretty(exit.cause));
    }
    assert.equal(yield* Ref.get(executionCount), 0);
    assert.equal(yield* Ref.get(settlementCount), 0);
  }).pipe(Effect.provide(Layer.fresh(layerPersistence))),
);

it.effect("terminalizes a process-bound claim when success settlement fails", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const effectId = "effect:worker-process-bound-settlement-failure";
    const workerId = "worker-process-bound-settlement-failure";
    yield* outbox.enqueue([
      {
        id: effectId,
        commandId: CommandId.make("command:worker-process-bound-settlement-failure"),
        threadId: ThreadId.make("thread:worker-process-bound-settlement-failure"),
        request: {
          type: "provider-turn.start",
          runId: RunId.make("run:worker-process-bound-settlement-failure"),
        },
      },
    ]);

    const retries = yield* Ref.make(0);
    const executionCount = yield* Ref.make(0);
    const layerOutbox = Layer.succeed(
      EffectOutbox.EffectOutboxV2,
      EffectOutbox.EffectOutboxV2.of({
        ...outbox,
        succeed: () =>
          Effect.fail(
            new EffectOutbox.EffectOutboxError({
              operation: "succeed",
              effectId,
              cause: "simulated success settlement failure",
            }),
          ),
        retry: (input) =>
          outbox.retry(input).pipe(Effect.tap(() => Ref.update(retries, (count) => count + 1))),
      }),
    );
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () => Ref.update(executionCount, (count) => count + 1),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    assert.isTrue(Exit.isFailure(exit));
    assert.equal(yield* Ref.get(executionCount), 1);
    assert.equal(yield* Ref.get(retries), 0);
    const stored = yield* outbox.get(effectId);
    assert.isTrue(Option.isSome(stored));
    if (Option.isSome(stored)) {
      assert.equal(stored.value.status, "failed");
      assert.include(stored.value.lastError ?? "", "after execution started");
      assert.include(stored.value.lastError ?? "", "simulated success settlement failure");
    }
  }).pipe(Effect.provide(Layer.fresh(layerPersistence))),
);
