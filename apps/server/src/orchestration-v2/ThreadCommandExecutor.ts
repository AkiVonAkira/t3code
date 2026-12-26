import type { RunAttemptId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

export class ThreadCommandExecutor extends Context.Service<
  ThreadCommandExecutor,
  KeyedLock.KeyedLock<ThreadId> & {
    /** Stop can commit after the start effect has returned but before its first turn is stored. */
    readonly onStopBeforeTurn: (attemptId: RunAttemptId, stop: Effect.Effect<void>) => () => void;
    readonly stopBeforeTurn: (attemptId: RunAttemptId) => Effect.Effect<void> | undefined;
    /**
     * One thread deletion plans and commits at a time: each decides what its deleted fork
     * sources keep for the forks still alive. A fork takes it too, as it can add to what is kept.
     * Take it before any thread lock.
     */
    readonly withDeletionLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("t3/orchestration-v2/ThreadCommandExecutor") {}

export const make = Effect.gen(function* () {
  const deletion = yield* Semaphore.make(1);
  const starts = new Map<RunAttemptId, Effect.Effect<void>>();
  return ThreadCommandExecutor.of({
    onStopBeforeTurn: (attemptId, stop) => {
      starts.set(attemptId, stop);
      return () => {
        if (starts.get(attemptId) === stop) starts.delete(attemptId);
      };
    },
    stopBeforeTurn: (attemptId) => starts.get(attemptId),
    ...(yield* KeyedLock.make<ThreadId>()),
    withDeletionLock: Effect.fn("ThreadCommandExecutor.withDeletionLock")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* deletion.withPermit(effect);
    }),
  });
});

export const layer = Layer.effect(ThreadCommandExecutor, make);
