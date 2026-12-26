import { assert, describe, it } from "@effect/vitest";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import {
  isProviderStartUnansweredError,
  PROVIDER_START_DEADLINE,
  withStartDeadline,
} from "../src/orchestration-v2/ProviderStartDeadline.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const UNANSWERED = /did not answer within 20 minutes/;

const failedUnanswered = ({ turnItems }: OrchestrationV2ThreadProjection) => {
  const error = turnItems.findLast((item) => item.type === "error");
  assert.match(error?.failure?.message ?? "", UNANSWERED);
};

describe("Spec: Provider start deadline", () => {
  const story = Story.make({ name: "provider-start-deadline" });
  const earlyStory = Story.make({
    name: "provider-start-early-report",
    providers: { codex: { reportsTurnBeforeAnswer: true } },
  });
  const justBefore = Duration.subtract(PROVIDER_START_DEADLINE, Duration.millis(1));

  /** Leaves the first message with a provider that has not answered it. */
  const unanswered = (thread: ThreadId) => [
    Story.when(Thread.create(thread)),
    Story.when(Thread.send(thread, "First request")),
    Story.call(Provider.startTurn, { threadId: thread, text: "First request" }),
  ];

  it.effect("fails a turn the provider never answers and frees the queue", () => {
    const thread = Thread.ref("silent");
    return story(
      unanswered(thread),
      Story.when(Thread.queue(thread, "Second request")),
      Story.advance(justBefore),
      Story.runs(thread, ["running", "queued"]),
      Story.advance("1 millis"),
      // A failed turn holds its queue, as every failure does.
      Story.runs(thread, ["failed", "queued:held"]),
      Story.projection(thread, failedUnanswered),
      Story.when(Thread.resumeQueue(thread)),
      Story.turnStarts(thread, /Second request$/),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, ["failed", "completed"]),
    );
  });

  it.effect.each(["openSession", "ensureThread"] as const)(
    "fails a run whose %s the provider never answers, without asking again",
    (step) => {
      const thread = Thread.ref(`silent-${step}`);
      return Story.make({
        name: `silent-${step}`,
        providers: {
          codex: { scriptOpenSession: true, scriptEnsureThread: true },
        },
      })(
        Story.when(Thread.create(thread)),
        Story.when(Thread.send(thread, "First request")),
        Story.call(Provider.openSession, { threadId: thread }),
        step === "openSession"
          ? []
          : [
              Story.succeed(Provider.openSession),
              Story.call(Provider.ensureThread, { threadId: thread }),
            ],
        Story.advance(justBefore),
        Story.runs(thread, ["starting"]),
        Story.advance("1 millis"),
        Story.runs(thread, ["failed"]),
        Story.projection(thread, failedUnanswered),
      );
    },
  );

  it.effect("fails a follow-up whose resumeThread the provider never answers", () => {
    const thread = Thread.ref("silent-resume");
    return Story.make({
      name: "silent-resume",
      providers: { codex: { scriptResumeThread: true } },
    })(
      Story.runningTurn(thread, "First request"),
      Story.emit(Provider.turnCompleted(thread)),
      // A failed start makes the next one load the thread again.
      Story.when(Thread.send(thread, "Second request")),
      Story.call(Provider.startTurn, { threadId: thread }),
      Story.fail(Provider.startTurn, Provider.startError("transient")),
      Story.when(Thread.send(thread, "Third request")),
      Story.call(Provider.resumeThread, { threadId: thread }),
      Story.advance(PROVIDER_START_DEADLINE),
      Story.runs(thread, ["completed", "failed", "failed"]),
      Story.projection(thread, failedUnanswered),
    );
  });

  it.effect("opens a new process after one that serves only this thread stayed silent", () => {
    const thread = Thread.ref("silent-exclusive");
    return Story.make({
      name: "silent-exclusive",
      providers: {
        codex: {
          scriptOpenSession: true,
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
        },
      },
    })(
      Story.when(Thread.create(thread)),
      Story.when(Thread.send(thread, "First request")),
      Story.call(Provider.openSession, { threadId: thread }),
      Story.succeed(Provider.openSession),
      Story.call(Provider.startTurn, { threadId: thread }),
      Story.advance(PROVIDER_START_DEADLINE),
      Story.runs(thread, ["failed"]),
      Story.projection(thread, failedUnanswered),
      Story.when(Thread.send(thread, "Second request")),
      Story.call(Provider.openSession, { threadId: thread }),
      Story.succeed(Provider.openSession),
      Story.turnStarts(thread, /Second request/),
      Story.runs(thread, ["failed", "running"]),
    );
  });

  it.effect("keeps a slow start that the provider answers just before the deadline", () => {
    const thread = Thread.ref("slow");
    return story(
      unanswered(thread),
      Story.advance(justBefore),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(thread)),
      Story.advance(PROVIDER_START_DEADLINE),
      Story.runs(thread, ["running"]),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, ["completed"]),
    );
  });

  it.effect(
    "ends the agent's activity with the run, and interrupts a turn that starts later",
    () => {
      const thread = Thread.ref("late");
      return earlyStory(
        unanswered(thread),
        Story.browserFocus(thread, true),
        Story.advance(PROVIDER_START_DEADLINE),
        Story.runs(thread, ["failed"]),
        Story.browserFocus(thread, false),
        Story.emit(Provider.noWait(Provider.turnRunning(thread))),
        Story.call(Provider.interruptTurn, { threadId: thread }),
        Story.succeed(Provider.interruptTurn),
        Story.emit(Provider.noWait(Provider.turnRunning(thread, 100))),
        Story.runs(thread, ["failed"]),
        Story.browserFocus(thread, false),
      );
    },
  );

  it.effect("fails a run whose prepared compaction the provider never applies", () => {
    const thread = Thread.ref("silent-apply");
    return Story.make({
      name: "silent-apply",
      providers: { codex: { scriptPreparedCompaction: true } },
      settings: { backgroundCompactionEnabled: true },
    })(
      Story.runningTurn(thread, "First request"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.compactionReady(thread),
      Story.when(Thread.send(thread, "/compact")),
      Story.call(Provider.applyPreparedCompaction, { threadId: thread }),
      Story.advance(PROVIDER_START_DEADLINE),
      // The copy is still removed, and a provider that ignores that too cannot hold the run either.
      Story.call(Provider.discardPreparedCompaction, { threadId: thread }),
      Story.advance("1 minute"),
      Story.runs(thread, ["completed", "failed"]),
      Story.projection(thread, failedUnanswered),
      Story.when(Thread.send(thread, "Third request")),
      Story.turnStarts(thread, /Third request$/),
      Story.runs(thread, ["completed", "failed", "running"]),
    );
  });

  it.effect.each(["reached the deadline", "was cancelled"] as const)(
    "does not wait at shutdown for a request that ignores interruption and %s",
    (ending) =>
      Effect.gen(function* () {
        const server = yield* Scope.make();
        const answer = yield* Deferred.make<void>();
        yield* Effect.addFinalizer(() => Deferred.succeed(answer, undefined));
        const start = yield* Deferred.await(answer).pipe(
          Effect.uninterruptible,
          withStartDeadline(server),
          Effect.flip,
          Effect.forkDetach({ startImmediately: true }),
        );
        if (ending === "was cancelled") start.interruptUnsafe();
        else yield* TestClock.adjust(PROVIDER_START_DEADLINE);
        yield* TestClock.adjust("10 seconds");
        const ended = start.pollUnsafe();
        assert.isDefined(ended);
        if (ending === "reached the deadline") {
          assert.isTrue(Exit.isSuccess(ended) && isProviderStartUnansweredError(ended.value));
        }

        const closing = yield* Scope.close(server, Exit.void).pipe(
          Effect.forkDetach({ startImmediately: true }),
        );
        yield* TestClock.adjust("10 seconds");
        assert.isDefined(closing.pollUnsafe());
      }),
  );

  it.effect("interrupts a turn announced before the deadline that never did any work", () => {
    const thread = Thread.ref("announced");
    return earlyStory(
      unanswered(thread),
      Story.emit(Provider.turnRunning(thread)),
      Story.advance(PROVIDER_START_DEADLINE),
      Story.runs(thread, ["failed"]),
      Story.projection(thread, failedUnanswered),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      Story.succeed(Provider.interruptTurn),
      Story.runs(thread, ["failed"]),
    );
  });

  it.effect("adopts a turn that is already working when its answer is missing", () => {
    const thread = Thread.ref("adopted");
    return earlyStory(
      unanswered(thread),
      Story.emit(Provider.turnRunning(thread)),
      Story.emit(Provider.assistantMessage(thread, "WORKING")),
      Story.advance(PROVIDER_START_DEADLINE),
      Story.runs(thread, ["running"]),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, ["completed"]),
    );
  });

  it.effect("fails at once when the provider dies while starting", () => {
    const thread = Thread.ref("dies");
    return story(
      unanswered(thread),
      Story.fail(Provider.startTurn, Provider.startError("process exited")),
      Story.runs(thread, ["failed"]),
      Story.advance(PROVIDER_START_DEADLINE),
      Story.projection(thread, ({ turnItems }) => {
        const errors = turnItems.filter((item) => item.type === "error");
        assert.lengthOf(errors, 1);
        assert.notMatch(errors[0]?.failure?.message ?? "", UNANSWERED);
      }),
    );
  });

  it.effect("stays interrupted when the user stops an unanswered start", () => {
    const thread = Thread.ref("stopped");
    return story(
      unanswered(thread),
      Story.when(Thread.interrupt(thread)),
      Story.runs(thread, ["interrupted"]),
      Story.advance(PROVIDER_START_DEADLINE),
      Story.runs(thread, ["interrupted"]),
      Story.projection(thread, ({ turnItems }) => {
        assert.isFalse(turnItems.some((item) => item.type === "error"));
      }),
    );
  });

  it.effect("tells a waiting parent that its child never started", () => {
    const parent = Thread.ref("parent");
    const child = Thread.ref("child");
    return story(
      Story.runningTurn(parent, "delegate a review"),
      Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
      Story.call(Provider.startTurn, { threadId: child, text: /review diff/ }),
      Story.emit(Provider.turnCompleted(parent)),
      Story.advance(PROVIDER_START_DEADLINE),
      Story.runs(child, ["failed"]),
      Story.projection(parent, ({ subagents }) => assert.equal(subagents[0]?.status, "failed")),
      Story.turnStarts(parent, UNANSWERED),
      Story.emit(Provider.turnCompleted(parent)),
    );
  });

  it.effect.each([
    { first: "clock", outcome: "failed" },
    { first: "command", outcome: "interrupted" },
  ] as const)(
    "settles a child once when its cancel meets the deadline ($first first)",
    ({ first, outcome }) => {
      const parent = Thread.ref(`race-parent-${first}`);
      const child = Thread.ref(`race-child-${first}`);
      const next = Thread.ref(`race-next-${first}`);
      return Story.make({ name: "cancel-at-deadline", delegateCapacity: 1 })(
        Story.runningTurn(parent, "delegate two reviews"),
        Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
        Story.call(Provider.startTurn, { threadId: child, text: /review diff/ }),
        Story.emit(Provider.turnCompleted(parent)),
        Story.advance(PROVIDER_START_DEADLINE, { command: Thread.interrupt(child), first }),
        Story.runs(child, [outcome]),
        Story.events(child, (events) => {
          const endings = events.flatMap((event) =>
            event.type === "run.updated" && event.payload.completedAt !== null
              ? [event.payload.status]
              : [],
          );
          assert.deepEqual([...new Set(endings)], [outcome]);
        }),
        Story.turnStarts(parent),
        // The only slot is free again, or this child would never start.
        Story.when(Thread.delegate(parent, "review tests", { as: next })),
        Story.turnStarts(next, /review tests/),
        // One wake: neither the cancel nor the deadline that came second starts another run.
        Story.emit(Provider.turnCompleted(parent)),
        Story.runs(parent, ["completed", "completed"]),
      );
    },
  );

  it.effect("gives the start after a server restart its own deadline", () => {
    const thread = Thread.ref("restarted");
    return Story.make({
      name: "restarted-start",
      continueThreadsAfterServerUpdate: true,
    })(
      unanswered(thread),
      Story.advance("15 minutes"),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      // Recovery keeps the unsent message queued instead of sending it again by itself.
      Story.runs(thread, ["queued:held"]),
      Story.advance("15 minutes"),
      Story.runs(thread, ["queued:held"]),
      Story.when(Thread.resumeQueue(thread)),
      Story.call(Provider.startTurn, { threadId: thread }),
      Story.advance("15 minutes"),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(thread)),
      Story.runs(thread, ["running"]),
    );
  });
});
