import { assert, it } from "@effect/vitest";
import {
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

import * as TurnStarts from "./TurnStarts.ts";

type StartInput = Parameters<TurnStarts.TurnStarts["during"]>[0];

// The deadline waits for the thread lock before it abandons a start, and the answer can come then.
it.effect("interrupts the turn of a start abandoned just after the provider answered", () =>
  Effect.gen(function* () {
    const interrupted: Array<ProviderTurnId> = [];
    const starts = TurnStarts.make({
      scope: yield* Effect.scope,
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
