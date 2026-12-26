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
import * as Clock from "effect/Clock";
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
  abandoned: boolean;
  /** The provider has not answered the request yet. */
  requested: boolean;
  turn: OrchestrationV2ProviderTurn | undefined;
  tries: number;
  /** Infinite while an interrupt is on its way. */
  quietUntil: number;
  shown: boolean;
}

export interface AbandonedTurn {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly turn: OrchestrationV2ProviderTurn;
}

type Roster = OrchestrationV2ProviderThread["pendingBackgroundTasks"];

const ABANDONED_TASK = "abandoned-turn:";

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
      description: "A message that failed to start is still running",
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
  readonly interrupt: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly providerTurnId: ProviderTurnId;
  }) => Effect.Effect<void, InterruptError>;
  /** Stores the turn and its provider thread, whose roster is joined with `outstanding`. */
  readonly store: (turn: AbandonedTurn) => Effect.Effect<void, ShowError>;
}) => {
  const starts = new Map<StartInput["attemptId"], TurnStart>();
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
    ending?: Pick<OrchestrationV2ProviderTurn, "status">,
  ) {
    if (!isOpen(start)) return;
    starts.delete(start.attemptId);
    if (!start.shown || start.turn === undefined) return;
    if (ending !== undefined && !hasEnded(start.turn)) {
      start.turn = { ...start.turn, status: ending.status, completedAt: yield* DateTime.now };
    }
    yield* store(start);
  });

  const interrupt = Effect.fn("TurnStarts.interrupt")(function* (start: TurnStart) {
    const { turn } = start;
    const now = yield* Clock.currentTimeMillis;
    if (!isOpen(start) || turn === undefined || now < start.quietUntil) return;
    if (start.tries < INTERRUPT_TRIES) {
      start.tries += 1;
      start.quietUntil = Infinity;
      const exit = yield* session
        .interrupt({ providerThread: start.providerThread, providerTurnId: turn.id })
        .pipe(Effect.exit);
      start.quietUntil = Exit.isSuccess(exit) ? (yield* Clock.currentTimeMillis) + SETTLE_MS : 0;
      if (Exit.isSuccess(exit)) return;
      yield* Effect.logWarning("orchestration-v2.abandoned-turn-interrupt-failed", {
        threadId: start.threadId,
        providerTurnId: turn.id,
        tries: start.tries,
        cause: exit.cause,
      });
      if (start.tries < INTERRUPT_TRIES) return;
    }
    start.quietUntil = (yield* Clock.currentTimeMillis) + SETTLE_MS;
    start.shown = true;
    yield* store(start);
  });
  // Forked: the provider's answer to an interrupt arrives through the caller's event pump.
  const interruptLater = (start: TurnStart) =>
    Effect.flatMap(Quiescence, (tracker) =>
      tracker
        .busy(interrupt(start))
        .pipe(Effect.forkIn(session.scope, { startImmediately: true }), Effect.asVoid),
    );

  return {
    size: () => starts.size,

    /** Turns nothing could interrupt. They show as background work, which Stop ends. */
    outstanding: (providerThreadId: ProviderThreadId): ReadonlyArray<AbandonedTurn> =>
      [...starts.values()].flatMap(({ turn, ...start }) =>
        start.shown && turn !== undefined && start.providerThread.id === providerThreadId
          ? [{ ...start, turn }]
          : [],
      ),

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
          quietUntil: 0,
          shown: false,
        };
        starts.set(start.attemptId, start);
        return request.pipe(
          Effect.onExit((exit) => {
            start.requested = false;
            if (Exit.isSuccess(exit)) return Effect.void;
            // The provider may have read a request T3 stopped waiting for; a refused one is over.
            const mayRun = Cause.hasInterruptsOnly(exit.cause) || start.turn !== undefined;
            return start.abandoned && mayRun ? Effect.void : finish(start);
          }),
        );
      }),

    abandon: (attemptId: StartInput["attemptId"]) =>
      Effect.suspend(() => {
        const start = starts.get(attemptId);
        if (start === undefined) return Effect.void;
        start.abandoned = true;
        return interruptLater(start);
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
        if (hasEnded(providerTurn)) return finish(start);
        return start.abandoned ? interruptLater(start) : Effect.void;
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
              start.shown &&
              start.quietUntil !== Infinity &&
              start.providerThread.id === providerThreadId &&
              start.turn?.id !== stopping,
          ),
          (start) => {
            start.tries = INTERRUPT_TRIES - 1;
            start.quietUntil = 0;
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
