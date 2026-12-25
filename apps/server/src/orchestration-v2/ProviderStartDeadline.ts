import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

/**
 * Longer than every adapter's own startup limits added up, so a slow start keeps running and an
 * adapter's own error wins. Claude is the longest: three opens of 5 minutes to boot and 90 seconds
 * to register MCP servers.
 */
export const PROVIDER_START_DEADLINE = Duration.minutes(20);

/** How long an abandoned start may take to unwind before its caller goes on without it. */
const ABANDON_TIMEOUT = Duration.seconds(10);

/** The provider may still act on the request, so nothing may send it again by itself. */
export class ProviderStartUnansweredError extends Schema.TaggedError<ProviderStartUnansweredError>()(
  "ProviderStartUnansweredError",
  {},
) {
  override get message() {
    return `The provider did not answer within ${Duration.toMinutes(PROVIDER_START_DEADLINE)} minutes, so T3 Code stopped waiting for this turn to start. Send the message again.`;
  }
}

export const isProviderStartUnansweredError = Schema.is(ProviderStartUnansweredError);

/**
 * Runs a start request in `scope`, so one that ignores interruption cannot hold the caller past the
 * deadline. `exit` is None when the provider has not answered by then; the caller owns the fiber.
 */
export const awaitStart = <A, E, R>(request: Effect.Effect<A, E, R>, scope: Scope.Scope) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const fiber = yield* restore(request).pipe(Effect.forkIn(scope, { startImmediately: true }));
      const exit: Option.Option<Exit.Exit<A, E>> = yield* restore(
        Fiber.await(fiber).pipe(Effect.timeoutOption(PROVIDER_START_DEADLINE)),
      ).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)));
      return { fiber, exit };
    }),
  );

export const abandonStart = (fiber: Fiber.Fiber<unknown, unknown>) =>
  Fiber.interrupt(fiber).pipe(Effect.timeoutOption(ABANDON_TIMEOUT), Effect.asVoid);

/** Fails `request` with ProviderStartUnansweredError when the provider does not answer in time. */
export const withStartDeadline =
  (scope: Scope.Scope) =>
  <A, E, R>(request: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const { fiber, exit } = yield* awaitStart(request, scope);
      if (Option.isSome(exit)) return yield* exit.value;
      yield* abandonStart(fiber);
      return yield* new ProviderStartUnansweredError();
    });
