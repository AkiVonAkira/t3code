import { assert, it } from "@effect/vitest";
import {
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeController, Quiescence } from "@t3tools/shared/Quiescence";
import * as Deferred from "effect/Deferred";
import * as TestClock from "effect/testing/TestClock";
import * as Effect from "effect/Effect";

import * as TurnStarts from "./TurnStarts.ts";

type StartInput = Parameters<TurnStarts.TurnStarts["during"]>[0];

// The deadline waits for the thread lock before it abandons a start, and the answer can come then.
it.effect("interrupts the turn of a start abandoned just after the provider answered", () =>
  Effect.gen(function* () {
    const interrupted: Array<ProviderTurnId> = [];
    const starts = TurnStarts.make({
      scope: yield* Effect.scope,
      track: () => () => {},
      interrupt: ({ providerTurnId }) => Effect.sync(() => interrupted.push(providerTurnId)),
      store: () => Effect.void,
    });
    const attemptId = RunAttemptId.make("attempt");
    const providerThreadId = ProviderThreadId.make("provider-thread");
    const turnId = ProviderTurnId.make("turn");
    const snapshot = (status: "running" | "completed") =>
      starts.observe({
        type: "provider_turn.updated",
        providerTurn: { id: turnId, runAttemptId: attemptId, providerThreadId, status },
      } as ProviderAdapter.ProviderAdapterEvent);

    yield* starts.during(
      {
        attemptId,
        threadId: ThreadId.make("thread"),
        runOrdinal: 1,
        providerThread: { id: providerThreadId },
      } as StartInput,
      Effect.void,
    );
    yield* starts.abandon(attemptId);
    yield* snapshot("running");
    assert.deepEqual(interrupted, [turnId]);
    yield* snapshot("completed");
    assert.equal(starts.size(), 0);
  }).pipe(Effect.scoped),
);

it.effect("a failed third interrupt cannot restore a turn that detached while waiting", () =>
  Effect.gen(function* () {
    const controller = makeController();
    const reply = yield* Deferred.make<void>();
    const pending = yield* Deferred.make<void>();
    const stored: string[] = [];
    let calls = 0;
    const starts = TurnStarts.make({
      scope: yield* Effect.scope,
      track: () => () => {},
      interrupt: () =>
        Effect.gen(function* () {
          if (++calls === 3) {
            yield* Deferred.succeed(pending, undefined);
            yield* Deferred.await(reply);
          }
          return yield* Effect.fail("busy");
        }),
      store: ({ turn }) =>
        Effect.sync(() => {
          stored.push(turn.status);
        }),
    });
    const attemptId = RunAttemptId.make("attempt");
    const providerThreadId = ProviderThreadId.make("provider-thread");
    yield* starts.during(
      {
        attemptId,
        threadId: ThreadId.make("thread"),
        runOrdinal: 1,
        providerThread: { id: providerThreadId },
      } as StartInput,
      Effect.void,
    );
    yield* starts.abandon(attemptId);
    for (let i = 0; i < 3; i++) {
      if (i > 0) yield* TestClock.adjust("15 seconds");
      yield* starts
        .observe({
          type: "provider_turn.updated",
          providerTurn: {
            id: ProviderTurnId.make("turn"),
            runAttemptId: attemptId,
            providerThreadId,
            status: "running",
          },
        } as ProviderAdapter.ProviderAdapterEvent)
        .pipe(Effect.provideService(Quiescence, controller.tracker));
    }
    yield* Deferred.await(pending);
    yield* starts.detach();
    const before = stored.slice();
    yield* Deferred.succeed(reply, undefined);
    yield* controller.awaitIdle;
    assert.deepEqual(stored, before);
    assert.equal(starts.size(), 0);
  }).pipe(Effect.scoped),
);
