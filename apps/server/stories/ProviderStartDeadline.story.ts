import { assert, describe, it, vi } from "@effect/vitest";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { Quiescence } from "@t3tools/shared/Quiescence";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import * as ProviderStartDeadline from "../src/orchestration-v2/ProviderStartDeadline.ts";
import { ThreadCommandExecutor } from "../src/orchestration-v2/ThreadCommandExecutor.ts";
import * as TurnStarts from "../src/orchestration-v2/TurnStarts.ts";
import { Provider, Story, type Steps, Thread } from "../testkit/story/Story.ts";

const { isProviderStartUnansweredError, PROVIDER_START_DEADLINE, withStartDeadline } =
  ProviderStartDeadline;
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

  /** The provider's turn is running, seen in a snapshot no run stores. */
  const snapshot = (thread: ThreadId) => Story.emit(Provider.noWait(Provider.turnRunning(thread)));
  const interruptFails = [
    Story.call(Provider.interruptTurn),
    Story.fail(Provider.interruptTurn, Provider.interruptError("busy")),
  ];

  it.effect("interrupts a late turn again when the provider refused the first interrupt", () => {
    const thread = Thread.ref("refused-once");
    return earlyStory(
      unanswered(thread),
      Story.advance(PROVIDER_START_DEADLINE),
      snapshot(thread),
      interruptFails,
      Story.advance("15 seconds"),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      Story.succeed(Provider.interruptTurn),
      // The provider took this one, so a snapshot sent before the turn ended asks for nothing.
      snapshot(thread),
      Story.emit(Provider.noWait(Provider.turnInterrupted(thread))),
      snapshot(thread),
      Story.runs(thread, ["failed"]),
      Story.projection(thread, ({ providerThreads }) =>
        assert.isEmpty(providerThreads[0]?.pendingBackgroundTasks),
      ),
    );
  });

  /** Leaves a late turn that three interrupts did not end; the second one is never answered. */
  const unstoppable = (thread: ThreadId) =>
    [
      unanswered(thread),
      Story.advance(PROVIDER_START_DEADLINE),
      snapshot(thread),
      interruptFails,
      Story.advance("15 seconds"),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      Story.advance("30 seconds"),
      interruptFails,
      Story.projection(thread, ({ providerThreads, providerTurns }) => {
        assert.lengthOf(providerThreads[0]?.pendingBackgroundTasks ?? [], 1);
        assert.equal(providerTurns.at(-1)?.status, "running");
      }),
      // T3 stops asking by itself.
      Story.advance("1 minute"),
      snapshot(thread),
      Story.runs(thread, ["failed"]),
    ].flat();
  const roster = (thread: ThreadId, tasks: ReadonlyArray<string>) =>
    Story.projection(thread, ({ providerThreads }) => {
      const ids = providerThreads[0]?.pendingBackgroundTasks?.map(({ taskId }) =>
        taskId.startsWith("abandoned-turn:") ? "abandoned" : taskId,
      );
      assert.deepEqual(ids, tasks);
    });
  const nothingLeft = (thread: ThreadId) =>
    Story.projection(thread, ({ providerThreads, providerTurns }) => {
      assert.isEmpty(providerThreads[0]?.pendingBackgroundTasks);
      assert.isFalse(providerTurns.some((turn) => turn.status === "running"));
    });

  it.effect.each(["stop", "accepted then stopped", "deadline", "rejection"] as const)(
    "releases the shared session after a silent cancellation or refusal (%s)",
    (end) => {
      const thread = Thread.ref(`silent-${end}`);
      const stopped = end === "stop" || end === "accepted then stopped";
      return Story.make({
        name: `silent-${end}`,
        providers: { codex: { reportsTurnBeforeAnswer: true, idleTimeoutMs: 1000 } },
      })(
        unanswered(thread),
        end === "accepted then stopped" ? Story.succeed(Provider.startTurn) : [],
        stopped
          ? Story.when(Thread.stop(thread))
          : end === "deadline"
            ? Story.advance(PROVIDER_START_DEADLINE)
            : [
                Story.emit(Provider.turnRunning(thread)),
                Story.fail(Provider.startTurn, Provider.startError("refused")),
              ],
        Story.runs(thread, [stopped ? "interrupted" : "failed"]),
        Story.browserFocus(thread, false),
        Story.advance("2 minutes"),
        Story.projection(thread, ({ providerSessions }) =>
          assert.equal(providerSessions[0]?.status, "stopped"),
        ),
      );
    },
  );

  it.effect.each(["unanswered", "answer first", "snapshot first", "close session"] as const)(
    "Stop wins the thread lock before the first turn snapshot is stored (%s)",
    (order) =>
      Effect.gen(function* () {
        const thread = Thread.ref("stop-wins-lock");
        const resume = yield* Deferred.make<void>();
        let pause = false;
        let paused = false;
        using _lock = vi.spyOn(ThreadCommandExecutor, "of").mockImplementation((executor) => ({
          ...executor,
          withLock: (id, effect) => {
            const locked = executor.withLock(id, effect);
            if (!pause || paused || id !== thread) return locked;
            paused = true;
            return Effect.flatMap(Quiescence, (tracker) =>
              tracker.waiting(Deferred.await(resume)).pipe(Effect.andThen(locked)),
            );
          },
        }));
        const close = order === "close session";
        const interrupt = Story.call(Provider.interruptTurn, {
          threadId: thread,
          requestRuntimeRestart: close ? true : undefined,
        });
        yield* Story.make({
          name: "stop-wins-lock",
          providers: {
            codex: {
              reportsTurnBeforeAnswer: true,
              ...(close && { closeSessionOnStop: true as const }),
            },
          },
        })(
          unanswered(thread),
          order === "answer first" ? Story.succeed(Provider.startTurn) : [],
          Story.projection(thread, () => {
            pause = true;
          }),
          snapshot(thread),
          Story.projection(thread, ({ providerTurns }) => {
            assert.isTrue(paused);
            assert.isEmpty(providerTurns);
          }),
          order === "snapshot first" || close ? Story.succeed(Provider.startTurn) : [],
          Story.when(Thread.stop(thread)),
          Story.projection(thread, () => {
            Deferred.doneUnsafe(resume, Exit.void);
          }),
          Story.advance("0 millis"),
          interrupt,
          close
            ? Story.succeed(Provider.interruptTurn)
            : Story.fail(Provider.interruptTurn, Provider.interruptError("busy")),
          roster(thread, ["abandoned"]),
          Story.advance("15 seconds"),
          interrupt,
          Story.succeed(Provider.interruptTurn),
          Story.emit(Provider.noWait(Provider.turnInterrupted(thread))),
          nothingLeft(thread),
        );
      }),
  );

  it.effect.each(["ensureThread", "resumeThread"] as const)(
    "Stop while the provider loads the thread (%s)",
    (step) => {
      const thread = Thread.ref(`stop-${step}`);
      const resume = step === "resumeThread";
      return Story.make({
        name: "stop-loading",
        providers: { codex: { scriptEnsureThread: !resume, scriptResumeThread: resume } },
      })(
        resume
          ? [
              ...Story.runningTurn(thread, "First"),
              Story.emit(Provider.turnCompleted(thread)),
              Story.when(Thread.send(thread, "Second")),
              Story.call(Provider.startTurn),
              Story.fail(Provider.startTurn, Provider.startError("transient")),
            ]
          : Story.when(Thread.create(thread)),
        Story.when(Thread.send(thread, "Load")),
        Story.call(resume ? Provider.resumeThread : Provider.ensureThread, { threadId: thread }),
        Story.when(Thread.stop(thread)),
        Story.runs(thread, resume ? ["completed", "failed", "interrupted"] : ["interrupted"]),
        Story.browserFocus(thread, false),
      );
    },
  );

  it.effect("Stop before the start is claimed cancels delivery", () => {
    const thread = Thread.ref("stop-before-claim");
    return story(
      Story.when(Thread.create(thread), Thread.send(thread, "First request"), Thread.stop(thread)),
      Story.runs(thread, ["interrupted"]),
      Story.browserFocus(thread, false),
    );
  });

  it.effect(
    "Stop after acceptance and before a snapshot lets a second Stop reach the late turn",
    () => {
      const thread = Thread.ref("accepted-late");
      return story(
        unanswered(thread),
        Story.succeed(Provider.startTurn),
        Story.when(Thread.stop(thread)),
        Story.runs(thread, ["interrupted"]),
        snapshot(thread),
        interruptFails,
        roster(thread, ["abandoned"]),
        Story.when(Thread.stop(thread)),
        Story.call(Provider.interruptTurn),
        Story.succeed(Provider.interruptTurn),
        Story.emit(Provider.noWait(Provider.turnInterrupted(thread))),
        Story.advance("2 seconds"),
        nothingLeft(thread),
      );
    },
  );

  it.effect(
    "Stop after the first snapshot is stored interrupts the turn before the start returns",
    () => {
      const thread = Thread.ref("stop-stored");
      return earlyStory(
        unanswered(thread),
        Story.emit(Provider.turnRunning(thread)),
        Story.when(Thread.stop(thread)),
        interruptFails,
        Story.runs(thread, ["running"]),
        Story.advance("100 millis"),
        Story.turnInterrupts(thread),
        Story.runs(thread, ["interrupted"]),
        nothingLeft(thread),
      );
    },
  );

  it.effect(
    "Stop keeps the final output and checkpoint when a terminal snapshot beats cancellation",
    () =>
      Effect.gen(function* () {
        const thread = Thread.ref("stop-terminal-snapshot");
        const resume = yield* Deferred.make<void>();
        const awaitStart = ProviderStartDeadline.awaitStart;
        let cancelling = false;
        const pauseCancellation: typeof awaitStart = (request, scope, limit, onCancel) =>
          awaitStart(
            request,
            scope,
            limit,
            Effect.gen(function* () {
              cancelling = true;
              yield* Deferred.await(resume);
              yield* onCancel ?? Effect.void;
            }),
          );
        using _start = vi
          .spyOn(ProviderStartDeadline, "awaitStart")
          .mockImplementation(pauseCancellation);
        yield* earlyStory(
          unanswered(thread),
          Story.emit(Provider.turnRunning(thread)),
          Story.when(Thread.stop(thread)),
          Story.call(Provider.interruptTurn, { threadId: thread }),
          Story.emit(Provider.turnEndedSnapshot(thread)),
          Story.projection(thread, ({ providerTurns }) => {
            Deferred.doneUnsafe(resume, Exit.void);
            assert.isTrue(cancelling);
            assert.equal(providerTurns[0]?.status, "interrupted");
          }),
          Story.advance("0 millis"),
          Story.emit(Provider.noWait(Provider.assistantMessage(thread, "Last output"))),
          Story.emit(Provider.noWait(Provider.turnInterrupted(thread))),
          Story.runs(thread, ["interrupted"]),
          Story.succeed(Provider.interruptTurn),
          Story.projection(thread, ({ runs, messages, checkpoints }) => {
            assert.deepEqual(
              messages.filter((m) => m.role === "assistant").map((m) => m.text),
              ["Last output"],
            );
            assert.equal(
              checkpoints.find((c) => c.ordinalWithinScope === 1)?.id,
              runs[0]!.checkpointId,
            );
            assert.deepEqual(checkpoints.map((c) => c.ordinalWithinScope).toSorted(), [0, 1]);
          }),
          Story.events(thread, (events) =>
            assert.lengthOf(
              events.filter(
                (e) => e.type === "run-attempt.updated" && e.payload.status === "interrupted",
              ),
              1,
            ),
          ),
        );
      }),
  );

  it.effect("Stop on a newer turn preserves the pending retry of an abandoned turn", () => {
    const thread = Thread.ref("retry-during-stop");
    return earlyStory(
      unanswered(thread),
      Story.advance(PROVIDER_START_DEADLINE),
      snapshot(thread),
      interruptFails,
      Story.when(Thread.send(thread, "Second request")),
      Story.when(Thread.resumeQueue(thread)),
      Story.call(Provider.interruptTurn),
      Story.succeed(Provider.interruptTurn),
      Story.turnStarts(thread, /Second request$/),
      Story.advance("5 seconds"),
      Story.when(Thread.stop(thread)),
      Story.call(Provider.interruptTurn),
      Story.call(Provider.interruptTurn),
      Story.succeed(Provider.interruptTurn),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.advance("10 seconds"),
      Story.call(Provider.interruptTurn, { threadId: thread, requestRuntimeRestart: undefined }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.noWait(Provider.fromPreviousTurn(Provider.turnInterrupted(thread)))),
      nothingLeft(thread),
    );
  });

  it.effect("a replacement message stops an accepted start before its first snapshot", () => {
    const thread = Thread.ref("stop-for-replacement");
    return Story.make({
      name: "stop-for-replacement",
      providers: {
        codex: { capabilities: { turns: { supportsSteeringByInterruptRestart: false } } },
      },
    })(
      unanswered(thread),
      Story.succeed(Provider.startTurn),
      Story.when(Thread.restart(thread, "Replacement")),
      Story.turnStarts(thread, /Replacement$/),
      Story.runs(thread, ["interrupted", "running"]),
      Story.emit(Provider.turnCompleted(thread)),
      Story.browserFocus(thread, false),
    );
  });

  it.effect("keeps a late turn busy across the session idle timeout", () => {
    const thread = Thread.ref("late-idle");
    return Story.make({
      name: "late-idle",
      providers: { codex: { reportsTurnBeforeAnswer: true, idleTimeoutMs: 1000 } },
    })(
      unanswered(thread),
      Story.advance(PROVIDER_START_DEADLINE),
      snapshot(thread),
      interruptFails,
      Story.advance("2 seconds"),
      roster(thread, ["abandoned"]),
      Story.emit(Provider.noWait(Provider.turnCompleted(thread))),
      nothingLeft(thread),
    );
  });

  it.effect("Stop during an unanswered start owns the late turn until it ends", () => {
    const thread = Thread.ref("late-stop");
    return earlyStory(
      unanswered(thread),
      Story.when(Thread.stop(thread)),
      Story.runs(thread, ["interrupted"]),
      Story.browserFocus(thread, false),
      snapshot(thread),
      interruptFails,
      roster(thread, ["abandoned"]),
      Story.advance("15 seconds"),
      Story.call(Provider.interruptTurn),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.noWait(Provider.turnInterrupted(thread))),
      nothingLeft(thread),
    );
  });

  it.effect("skips roster lookups for sessions with no abandoned turn", () =>
    Effect.gen(function* () {
      const thread = Thread.ref("empty-roster");
      using lookup = vi.spyOn(TurnStarts, "joinRoster");
      yield* story(
        Story.runningTurn(thread, "normal"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.projection(thread, () => assert.equal(lookup.mock.calls.length, 0)),
      );
    }),
  );

  it.effect("stores a late answer alongside the deadline failure until the turn ends", () => {
    const thread = Thread.ref("late-output");
    return earlyStory(
      unanswered(thread),
      Story.advance(PROVIDER_START_DEADLINE),
      snapshot(thread),
      interruptFails,
      Story.emit(Provider.noWait(Provider.assistantMessage(thread, "Late answer"))),
      Story.projection(thread, ({ messages }) =>
        assert.isTrue(messages.some((message) => message.text === "Late answer")),
      ),
      Story.emit(Provider.noWait(Provider.turnCompleted(thread))),
      Story.runs(thread, ["failed"]),
      Story.projection(thread, failedUnanswered),
      Story.projection(thread, ({ messages, turnItems }) => {
        assert.isTrue(
          turnItems.some(
            (item) => item.type === "assistant_message" && item.text === "Late answer",
          ),
        );
        assert.isTrue(messages.some((message) => message.text === "Late answer"));
      }),
      nothingLeft(thread),
    );
  });

  it.effect("shows a late turn after one refusal and retries without another snapshot", () => {
    const thread = Thread.ref("late-silent");
    return earlyStory(
      unanswered(thread),
      Story.advance(PROVIDER_START_DEADLINE),
      snapshot(thread),
      interruptFails,
      roster(thread, ["abandoned"]),
      Story.advance("15 seconds"),
      interruptFails,
      Story.advance("15 seconds"),
      interruptFails,
      Story.advance("1 minute"),
      Story.when(Thread.stop(thread)),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.noWait(Provider.turnInterrupted(thread))),
      nothingLeft(thread),
    );
  });

  it.effect("holds a new send until a late turn ends or the user explicitly resumes", () => {
    const thread = Thread.ref("late-blocks");
    return earlyStory(
      unstoppable(thread),
      Story.when(Thread.send(thread, "Second request")),
      Story.runs(thread, ["failed", "queued:held"]),
      Story.emit(Provider.noWait(Provider.turnCompleted(thread))),
      nothingLeft(thread),
      Story.when(Thread.resumeQueue(thread)),
      Story.turnStarts(thread, /Second request$/),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, ["failed", "completed"]),
    );
  });

  it.effect("shows a late turn no interrupt could end as background work that Stop reaches", () => {
    const thread = Thread.ref("unstoppable");
    const server = { taskId: "dev-server", kind: "command" } as const;
    return earlyStory(
      unstoppable(thread),
      // A provider snapshot replaces its own tasks and neither drops nor repeats the turn.
      Story.emit(Provider.sessionRoster(thread, [])),
      roster(thread, ["abandoned"]),
      Story.emit(Provider.sessionRoster(thread, [server], { namesTurn: true })),
      roster(thread, ["dev-server", "abandoned"]),
      Story.emit(Provider.sessionRoster(thread, [])),
      roster(thread, ["abandoned"]),
      Story.when(Thread.stop(thread)),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.noWait(Provider.turnInterrupted(thread))),
      Story.advance("2 seconds"),
      nothingLeft(thread),
    );
  });

  it.effect("takes a late turn off the background work when it ends by itself", () => {
    const thread = Thread.ref("unstoppable-ends");
    return earlyStory(
      unstoppable(thread),
      Story.emit(Provider.sessionRoster(thread, [{ taskId: "dev-server", kind: "command" }])),
      Story.emit(Provider.noWait(Provider.turnCompleted(thread))),
      roster(thread, ["dev-server"]),
      Story.emit(Provider.sessionRoster(thread, [])),
      nothingLeft(thread),
    );
  });

  it.effect("takes a late turn off the background work when its thread detaches", () => {
    const thread = Thread.ref("unstoppable-detached");
    return earlyStory(
      unstoppable(thread),
      // Deleting stops the turn first, and here the provider never says that it ended.
      Story.when(Thread.delete(thread)),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      Story.succeed(Provider.interruptTurn),
      Story.call(Provider.unloadThread, { threadId: thread }),
      Story.succeed(Provider.unloadThread),
      nothingLeft(thread),
    );
  });

  it.effect("takes a late turn off the background work when its session ends", () => {
    const thread = Thread.ref("unstoppable-released");
    return earlyStory(
      unstoppable(thread),
      Story.emit(Provider.streamEnded(thread)),
      nothingLeft(thread),
      Story.runs(thread, ["failed"]),
    );
  });

  it.effect("drops a late turn at a server restart without continuing the thread for it", () =>
    Effect.gen(function* () {
      const thread = Thread.ref("unstoppable-restart");
      const { joinRoster } = TurnStarts;
      let restarted = false;
      // The harness keeps its memory over a restart, and a new process knows no starts.
      using _join = vi
        .spyOn(TurnStarts, "joinRoster")
        .mockImplementation((roster, turns) => joinRoster(roster, restarted ? [] : turns));
      yield* Story.make({
        name: "provider-start-early-restart",
        providers: { codex: { reportsTurnBeforeAnswer: true } },
        continueThreadsAfterServerUpdate: true,
      })(
        unstoppable(thread),
        Story.when(Thread.send(thread, "Second request")),
        Story.runs(thread, ["failed", "queued:held"]),
        Story.when(Thread.resumeQueue(thread)),
        Story.call(Provider.interruptTurn, { threadId: thread }),
        Story.succeed(Provider.interruptTurn),
        Story.turnStarts(thread, /Second request$/),
        Story.emit(Provider.turnCompleted(thread)),
        roster(thread, ["abandoned"]),
        Story.projection(thread, () => {
          restarted = true;
        }),
        Story.reconcile("startup"),
        nothingLeft(thread),
        Story.runs(thread, ["failed", "completed"]),
        Story.projection(thread, ({ runs }) => {
          assert.isUndefined(runs.at(-1)?.restartCancelledBackgroundWork);
        }),
      );
    }),
  );

  it.effect("never interrupts a newer turn for the late one, and Stop ends both", () => {
    const thread = Thread.ref("unstoppable-newer");
    const turnIds: Array<string> = [];
    return earlyStory(
      unstoppable(thread),
      Story.projection(thread, ({ providerTurns }) => {
        turnIds.push(String(providerTurns.at(-1)?.id));
      }),
      Story.when(Thread.send(thread, "Second request")),
      Story.runs(thread, ["failed", "queued:held"]),
      Story.when(Thread.resumeQueue(thread)),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      Story.succeed(Provider.interruptTurn),
      Story.turnStarts(thread, /Second request$/),
      Story.advance("1 minute"),
      Story.emit(Provider.noWait(Provider.fromPreviousTurn(Provider.turnRunning(thread)))),
      Story.runs(thread, ["failed", "running"]),
      Story.when(Thread.stop(thread)),
      Story.projection(thread, ({ providerTurns }) => {
        turnIds.push(String(providerTurns.at(-1)?.id));
        assert.lengthOf(new Set(turnIds), 2);
      }),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      Story.succeed(Provider.interruptTurn),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.noWait(Provider.fromPreviousTurn(Provider.turnInterrupted(thread)))),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.advance("2 seconds"),
      Story.runs(thread, ["failed", "interrupted"]),
      nothingLeft(thread),
    );
  });

  const stubbornStory = Story.make({
    name: "provider-start-stubborn",
    providers: { codex: { reportsTurnBeforeAnswer: true, startIgnoresInterruption: true } },
  });

  it.effect("forgets an abandoned start that the provider refuses in the end", () => {
    const thread = Thread.ref("refused-late");
    return stubbornStory(
      unanswered(thread),
      Story.advance(PROVIDER_START_DEADLINE),
      Story.advance("10 seconds"),
      Story.runs(thread, ["failed"]),
      Story.fail(Provider.startTurn, Provider.startError("refused")),
      // Nothing waits for a turn of this start, so a stray snapshot interrupts nothing.
      snapshot(thread),
      Story.runs(thread, ["failed"]),
    );
  });

  it.effect("forgets an abandoned start whose first snapshot says the turn is over", () => {
    const thread = Thread.ref("ended-first");
    return earlyStory(
      unanswered(thread),
      Story.advance(PROVIDER_START_DEADLINE),
      Story.emit(Provider.turnEndedSnapshot(thread)),
      snapshot(thread),
      Story.runs(thread, ["failed"]),
    );
  });

  it.effect("keeps no record of a hundred abandoned starts on one shared session", () =>
    Effect.gen(function* () {
      using make = vi.spyOn(TurnStarts, "make");
      const threads = Array.from({ length: 100 }, (_, index) => Thread.ref(`many-${index}`));
      const silent = threads.filter((_, index) => index % 4 === 3);
      yield* stubbornStory(
        threads.flatMap((thread) => [
          Story.when(Thread.create(thread), Thread.send(thread, "First request")),
          Story.call(Provider.startTurn, { threadId: thread }),
        ]),
        Story.advance(PROVIDER_START_DEADLINE),
        Story.advance("10 seconds"),
        threads.flatMap((thread, index): Steps => {
          switch (index % 4) {
            case 0:
              return Story.fail(Provider.startTurn, Provider.startError("refused"));
            case 1:
              return [
                Story.succeed(Provider.startTurn),
                Story.emit(Provider.turnEndedSnapshot(thread)),
              ];
            case 2:
              return [
                Story.succeed(Provider.startTurn),
                snapshot(thread),
                Story.call(Provider.interruptTurn, { threadId: thread }),
                Story.succeed(Provider.interruptTurn),
                Story.emit(Provider.noWait(Provider.turnInterrupted(thread))),
              ];
            default:
              // The provider took it and says no more, so only detaching the thread ends it.
              return Story.succeed(Provider.startTurn);
          }
        }),
        silent.flatMap((thread) => [
          Story.when(Thread.delete(thread)),
          Story.call(Provider.unloadThread),
          Story.succeed(Provider.unloadThread),
        ]),
        // Nothing waits for these any more, so no snapshot interrupts anything.
        threads.slice(0, 4).map(snapshot),
        Story.projection(threads[0]!, () => {
          assert.deepEqual(
            make.mock.results.map(({ value }) => value.size()),
            [0],
          );
        }),
      );
    }),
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
