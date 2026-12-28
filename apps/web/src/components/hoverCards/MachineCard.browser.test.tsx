import "~/index.css";
import { environmentCatalog } from "~/connection/catalog";
import { environmentSession } from "~/state/session";
import { RegistryContext } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EnvironmentContextChip } from "../EnvironmentContextChip";
import { SharedTooltipProvider } from "../ui/shared-tooltip";

it("shows the machine's route, host warning and ready provider count on hover", async () => {
  const environmentId = EnvironmentId.make("desk");
  const target = new PrimaryConnectionTarget({
    environmentId,
    label: "Studio",
    httpBaseUrl: "https://studio.example:3773/",
    wsBaseUrl: "wss://studio.example:3773/ws",
  });
  const providers = [
    { enabled: true, status: "ready" },
    { enabled: false, status: "disabled" },
  ] as ServerProvider[];
  const config: Partial<ServerConfig> = {
    environment: {
      environmentId,
      label: target.label,
      platform: { machine: "server", os: "linux", arch: "x64" },
      capabilities: { repositoryIdentity: true },
      serverVersion: "0.0.0-test",
    },
    providers,
    hostPressure: { ...CALM_HOST_PRESSURE, cpu: "severe" },
  };
  const seed = <A,>(atom: Atom.Atom<AsyncResult.AsyncResult<A, unknown>>, value: A) =>
    Atom.initialValue(atom, AsyncResult.success(value), { skipInitialRun: true });
  const initialValues = [
    seed(environmentCatalog.catalogAtom, {
      isReady: true,
      entries: new Map([[environmentId, { enabled: true, target, profile: Option.none() }]]),
    }),
    seed(environmentCatalog.stateAtom(environmentId), {
      ...AVAILABLE_CONNECTION_STATE,
      phase: "connected",
    }),
    seed(environmentSession.preparedConnectionAtom(environmentId), Option.none()),
    seed(environmentSession.initialConfigAtom(environmentId), Option.some(config as ServerConfig)),
  ];
  const registry = AtomRegistry.make({ initialValues });
  using cleanup = new DisposableStack();
  cleanup.defer(() => registry.dispose());
  for (const [atom] of initialValues) registry.mount<unknown>(atom);
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <SharedTooltipProvider>
        <EnvironmentContextChip record={{ environmentId, label: "Studio" }} />
      </SharedTooltipProvider>
    </RegistryContext.Provider>,
  );
  await screen.getByText("Studio").hover();
  await expect.element(page.getByText("Connected")).toBeVisible();
  await expect.element(page.getByText("Direct")).toBeVisible();
  await expect.element(page.getByText("studio.example:3773")).toBeVisible();
  await expect.element(page.getByText("Machine overloaded")).toBeVisible();
  await expect.element(page.getByText("1 of 2 providers ready")).toBeVisible();
});
