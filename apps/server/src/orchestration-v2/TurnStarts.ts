import type {
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
} from "@t3tools/contracts/orchestrationV2";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { Quiescence } from "@t3tools/shared/Quiescence";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

const INTERRUPT_TRIES = 3;
/** An accepted interrupt can still be followed by a few running snapshots. */
const SETTLE_MS = 15_000;

type StartInput = Pick<
  ProviderAdapter.ProviderAdapterTurnInput,
  "attemptId" | "threadId" | "runId" | "runOrdinal" | "providerThread"
>;

interface TurnStart extends StartInput {
  /** No run waits for this start any more. */
  abandoned: false | Pick<ProviderAdapter.ProviderAdapterInterruptInput, "requestRuntimeRestart">;
  /** The provider has not answered the request yet. */
  requested: boolean;
  turn: OrchestrationV2ProviderTurn | undefined;
  tries: number;
  interrupting: boolean;
  untrack: (() => void) | undefined;
}

export interface AbandonedTurn {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly turn: OrchestrationV2ProviderTurn;
}

type Roster = OrchestrationV2ProviderThread["pendingBackgroundTasks"];

const ABANDONED_TASK = "abandoned-turn:";

export const abandonedRun = (roster: Roster) =>
  roster?.find((task) => task.taskId.startsWith(ABANDONED_TASK))?.runId;

/**
 * What the provider reports plus the abandoned turns still running, each once. A roster can come
 * back from its stored row, so entries this added earlier are replaced, not kept.
 */
export const joinRoster = (roster: Roster, abandoned: ReadonlyArray<AbandonedTurn>): Roster => {
  const named = new Set(abandoned.flatMap(({ turn }) => [turn.id, turn.nativeTurnRef?.nativeId]));
  const reported = roster?.filter(
    (task) => !task.taskId.startsWith(ABANDONED_TASK) && !named.has(task.taskId),
  );
  if (abandoned.length === 0) return reported;
  return [
    ...(reported ?? []),
    ...abandoned.map(({ turn, runId }) => ({
      taskId: `${ABANDONED_TASK}${turn.id}`,
      runId,
      kind: "background_task" as const,
      description:
        "A turn is still running after T3 Code stopped waiting for it. Stop it or resume the queue to continue.",
    })),
  ];
};

const hasEnded = (turn: OrchestrationV2ProviderTurn) =>
  turn.status !== "pending" && turn.status !== "running";

/**
 * One session's turn starts. A record lasts from the request until its turn has ended, so a start
 * can be abandoned at any point and its turn is still interrupted. `finish` is the only place that
 * removes a record.
 */
export const make = <InterruptError, ShowError>(session: {
  readonly scope: Scope.Scope;
  readonly release?: (input: StartInput, rejected: boolean) => Effect.Effect<void>;
  readonly interrupt: (
    input: ProviderAdapter.ProviderAdapterInterruptInput,
  ) => Effect.Effect<void, InterruptError>;
  readonly track: (turn: AbandonedTurn) => () => void;
  readonly store: (turn: AbandonedTurn) => Effect.Effect<void, ShowError>;
}) => {
  const starts = new Map<StartInput["attemptId"], TurnStart>();
  const abandoned = new Map<RunId, TurnStart>();
  const storing = Semaphore.makeUnsafe(1);
  const isOpen = (start: TurnStart) => starts.get(start.attemptId) === start;

  /** Reads the turn under the permit, so a late write cannot put a running turn back. */
  const store = (start: TurnStart) =>
    storing
      .withPermit(
        Effect.suspend(() =>
          start.turn === undefined ? Effect.void : session.store({ ...start, turn: start.turn }),
        ),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.abandoned-turn-store-failed", {
            threadId: start.threadId,
            cause,
          }),
        ),
      );

  const finish = Effect.fn("TurnStarts.finish")(function* (
    start: TurnStart,
    ending: Pick<OrchestrationV2ProviderTurn, "status"> | "rejected",
  ) {
    if (!isOpen(start)) return;
    starts.delete(start.attemptId);
    if (abandoned.get(start.runId) === start) abandoned.delete(start.runId);
    start.untrack?.();
    // Ordinary turns release after turn.terminal is delivered. A rejection or abandoned turn
    // can end without a terminal event.
    if (start.abandoned || ending === "rejected")
      yield* session.release?.(start, ending === "rejected") ?? Effect.void;
    if (!start.untrack || start.turn === undefined) return;
    if (ending !== "rejected" && !hasEnded(start.turn)) {
      start.turn = { ...start.turn, status: ending.status, completedAt: yield* DateTime.now };
    }
    yield* store(start);
  });

  const interrupt = Effect.fn("TurnStarts.interrupt")(function* (
    start: TurnStart,
  ): Effect.fn.Return<void> {
    const { turn } = start;
    if (
      !isOpen(start) ||
      turn === undefined ||
      start.interrupting ||
      start.tries >= INTERRUPT_TRIES
    )
      return;
    start.interrupting = true;
    start.tries += 1;
    const exit = yield* session
      .interrupt({
        providerThread: start.providerThread,
        providerTurnId: turn.id,
        ...start.abandoned,
      })
      .pipe(Effect.exit);
    if (!isOpen(start)) return;
    start.interrupting = false;
    if (Exit.isFailure(exit)) {
      yield* Effect.logWarning("orchestration-v2.abandoned-turn-interrupt-failed", {
        threadId: start.threadId,
        providerTurnId: turn.id,
        tries: start.tries,
        cause: exit.cause,
      });
    }
    if (start.tries < INTERRUPT_TRIES && isOpen(start)) {
      const tracker = yield* Quiescence;
      yield* Effect.sleep(SETTLE_MS).pipe(
        Effect.andThen(tracker.busy(Effect.suspend(() => interrupt(start)))),
        Effect.forkIn(session.scope),
      );
    }
  });
  // An interrupt can need the event pump that reported the turn.
  const interruptLater = (start: TurnStart) =>
    Effect.flatMap(Quiescence, (tracker) =>
      tracker
        .busy(interrupt(start))
        .pipe(Effect.forkIn(session.scope, { startImmediately: true }), Effect.asVoid),
    );

  const show = (start: TurnStart) =>
    Effect.suspend(() => {
      if (!isOpen(start) || start.turn === undefined || start.untrack !== undefined)
        return Effect.void;
      start.untrack = session.track({ ...start, turn: start.turn });
      return store(start).pipe(Effect.andThen(interruptLater(start)));
    });

  return {
    size: () => starts.size,

    /** Late output outlives the run subscription, but never its original run. */
    outputOwner: (event: ProviderAdapter.ProviderAdapterEvent) => {
      if (abandoned.size === 0) return;
      const item =
        event.type === "turn_item.updated"
          ? event.turnItem
          : event.type === "message.updated"
            ? event.message
            : event.type === "node.updated"
              ? event.node
              : undefined;
      if (item?.runId == null) return;
      const start = abandoned.get(item.runId);
      if (
        start !== undefined &&
        start.threadId === item.threadId &&
        (event.type !== "turn_item.updated" ||
          (event.turnItem.providerThreadId === start.providerThread.id &&
            (start.turn === undefined || event.turnItem.providerTurnId === start.turn.id)))
      ) {
        return { threadId: start.threadId, runId: start.runId };
      }
    },

    during: <E>(input: StartInput, request: Effect.Effect<void, E>) =>
      Effect.suspend(() => {
        const start: TurnStart = {
          attemptId: input.attemptId,
          threadId: input.threadId,
          runId: input.runId,
          runOrdinal: input.runOrdinal,
          providerThread: input.providerThread,
          abandoned: false,
          requested: true,
          turn: undefined,
          tries: 0,
          interrupting: false,
          untrack: undefined,
        };
        starts.set(start.attemptId, start);
        return request.pipe(
          Effect.onExit((exit) => {
            start.requested = false;
            if (Exit.isSuccess(exit) || start.untrack !== undefined) return Effect.void;
            // The provider may have read a request T3 stopped waiting for; a refused one is over.
            if (
              Cause.hasInterruptsOnly(exit.cause) &&
              (start.abandoned || start.turn !== undefined)
            )
              return Effect.void;
            return finish(start, "rejected");
          }),
        );
      }),

    abandon: (
      attemptId: StartInput["attemptId"],
      options?: { readonly requestRuntimeRestart: true },
    ) =>
      Effect.suspend(() => {
        const start = starts.get(attemptId);
        if (start === undefined || start.abandoned) return Effect.void;
        start.abandoned = options ?? {};
        abandoned.set(start.runId, start);
        if (start.turn !== undefined) return show(start);
        // An interrupted request may never produce a turn or a terminal event.
        return Effect.sleep("1 minute").pipe(
          Effect.andThen(
            Effect.suspend(() =>
              start.turn === undefined ? finish(start, "rejected") : Effect.void,
            ),
          ),
          Effect.forkIn(session.scope, { startImmediately: true }),
          Effect.asVoid,
        );
      }),

    /** Runs for every provider event of the session. */
    observe: (event: ProviderAdapter.ProviderAdapterEvent): Effect.Effect<void> => {
      if (starts.size === 0) return Effect.void;
      if (event.type === "provider_turn.updated") {
        const { providerTurn } = event;
        const start =
          providerTurn.runAttemptId === null ? undefined : starts.get(providerTurn.runAttemptId);
        if (start?.providerThread.id !== providerTurn.providerThreadId) return Effect.void;
        start.turn = providerTurn;
        if (hasEnded(providerTurn)) return finish(start, providerTurn);
        return start.abandoned ? show(start) : Effect.void;
      }
      if (event.type !== "turn.terminal") return Effect.void;
      for (const start of starts.values()) {
        const ended =
          start.turn === undefined
            ? (start.abandoned || !start.requested) &&
              start.providerThread.id === event.providerThreadId &&
              start.runOrdinal === event.runOrdinal
            : start.turn.id === event.providerTurnId;
        if (ended) return finish(start, event);
      }
      return Effect.void;
    },

    /** Stop on a provider thread also tries its abandoned turns once more. */
    stopOthers: (providerThreadId: ProviderThreadId, stopping: ProviderTurnId) =>
      Effect.suspend(() =>
        Effect.forEach(
          [...starts.values()].filter(
            (start) =>
              start.untrack !== undefined &&
              !start.interrupting &&
              start.providerThread.id === providerThreadId &&
              start.turn?.id !== stopping,
          ),
          (start) => {
            start.tries = Math.min(start.tries, INTERRUPT_TRIES - 1);
            return interruptLater(start);
          },
          { discard: true },
        ),
      ),

    /** Ends the starts of one thread, or of every thread when the session closes. */
    detach: (threadId?: ThreadId) =>
      Effect.suspend(() =>
        Effect.forEach(
          [...starts.values()].filter(
            (start) => threadId === undefined || start.threadId === threadId,
          ),
          (start) => finish(start, { status: "interrupted" }),
          { discard: true },
        ),
      ),
  };
};

export type TurnStarts = ReturnType<typeof make>;
