import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useState } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { PortalContainerContext } from "../ui/portal-container";
import { ModelPickerEffortScope } from "./ComposerModelEffort";
import { ProviderModelPicker } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("codex");

function Picker({
  keybindings = [],
  onToggleModel,
}: {
  keybindings?: ResolvedKeybindingsConfig;
  onToggleModel?: (instance: ProviderInstanceId, model: string) => void;
}) {
  const [model, setModel] = useState("original");
  return (
    <>
      <output aria-label="Selected model">{model}</output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          {
            instanceId,
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          },
        ])}
        keybindings={keybindings}
        modelOptionsByInstance={
          new Map([
            [
              instanceId,
              [
                { slug: "original", name: "Original model" },
                { slug: "target", name: "Target model" },
              ],
            ],
          ])
        }
        settingLabel="Fallback model"
        {...(onToggleModel ? { onToggleModel } : {})}
        onInstanceModelChange={(_, selected) => setModel(selected)}
      />
    </>
  );
}

it("keeps composition, modified and repeated keys out of model selection and dismissal", async () => {
  await using screen = await render(<Picker />);
  await page.getByRole("button", { name: "Fallback model: Original model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Target");
  await expect.element(page.getByRole("option", { name: /Target model/ })).toBeVisible();

  for (const nativeEvent of [
    { isComposing: true },
    { keyCode: 229 },
    { ctrlKey: true },
    { repeat: true },
  ]) {
    for (const key of ["Enter", "Escape"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        ...nativeEvent,
        bubbles: true,
        cancelable: true,
      });
      await act(() => search.element().dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      await expect.element(search).toBeVisible();
      await expect
        .element(screen.getByRole("status", { name: "Selected model" }))
        .toHaveTextContent("original");
    }
  }

  await userEvent.keyboard("{Enter}");
  await expect.element(search).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("target");
  await page.getByRole("button", { name: "Fallback model: Target model" }).click();
  await expect.element(search).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("toggles the highlighted model with Shift+Enter", async () => {
  const onToggleModel = vi.fn();
  await using _screen = await render(<Picker onToggleModel={onToggleModel} />);
  await page.getByRole("button", { name: "Fallback model: Original model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Target");
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect(onToggleModel).toHaveBeenCalledExactlyOnceWith(instanceId, "target");
  await expect.element(search).toBeVisible();
});

it("locks background scroll on the owning pop-out window instead of the main window", async () => {
  const popout = window.open("about:blank", "", "popup,width=640,height=480");
  if (popout === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popout.close() };

  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popout}>
        <PortalContainerContext value={popout.document.body}>
          <Picker />
        </PortalContainerContext>
      </OwnerWindowContext>,
      popout.document.body,
    ),
  );

  const trigger = popout.document.querySelector<HTMLButtonElement>(
    'button[aria-label="Fallback model: Original model"]',
  );
  if (trigger === null) throw new Error("expected model picker trigger in pop-out");
  await act(() => trigger.click());
  const pickerContent = await vi.waitFor(() => {
    const node = popout.document.querySelector<HTMLElement>("[data-model-picker-content]");
    expect(node).not.toBeNull();
    return node!;
  });

  const PopoutWheelEvent = (popout as typeof window).WheelEvent;
  const wheel = (target: EventTarget, Wheel: typeof WheelEvent = PopoutWheelEvent) => {
    const event = new Wheel("wheel", { bubbles: true, cancelable: true, deltaY: 120 });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };

  expect(wheel(popout.document.body)).toBe(true);
  expect(popout.document.body.style.overflow).toBe("hidden");
  expect(wheel(pickerContent)).toBe(false);
  expect(wheel(document.body, WheelEvent)).toBe(false);
  expect(document.body.style.overflow).not.toBe("hidden");

  await act(() => trigger.click());
  await vi.waitFor(() =>
    expect(popout.document.querySelector("[data-model-picker-content]")).toBeNull(),
  );
  expect(wheel(popout.document.body)).toBe(false);
  expect(popout.document.body.style.overflow).toBe("");
});

const effort = {
  id: "effort",
  label: "Effort",
  type: "select",
  currentValue: "medium",
  options: [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium", isDefault: true },
    { id: "high", label: "High" },
  ],
} as const;
// Cursor ACP can default Fast to on, but T3 only turns it on when the user picks it.
const effortModels: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "original",
    name: "Original model",
    isCustom: false,
    capabilities: createModelCapabilities({ optionDescriptors: [effort] }),
  },
  {
    slug: "target",
    name: "Target model",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        effort,
        { id: "fastMode", label: "Fast", type: "boolean", currentValue: true },
      ],
    }),
  },
];
const effortEntries = deriveProviderInstanceEntries([
  {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: effortModels,
    slashCommands: [],
    skills: [],
  },
]);

function EffortPicker() {
  const [model, setModel] = useState("original");
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  return (
    <ModelPickerEffortScope
      traits={{
        provider: ProviderDriverKind.make("codex"),
        instanceId,
        models: effortModels,
        model,
        modelOptions: options,
        onModelOptionsChange: (next) => setOptions(next ?? []),
      }}
      instanceEntries={effortEntries}
    >
      <output aria-label="Selected model">
        {[model, ...options.map((option) => `${option.id}=${String(option.value)}`)].join(" ")}
      </output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={effortEntries}
        keybindings={[]}
        modelOptionsByInstance={new Map([[instanceId, effortModels]])}
        settingLabel="Choose model"
        onInstanceModelChange={(_, selected) => {
          setModel(selected);
          setOptions(
            useComposerDraftStore.getState().stickyOptionsByModelByProvider[instanceId]?.[
              selected
            ] ?? [],
          );
        }}
      />
    </ModelPickerEffortScope>
  );
}

it("sets a model's effort from its row and applies it when that model is picked", async () => {
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  await using screen = await render(<EffortPicker />);
  const selected = screen.getByRole("status", { name: "Selected model" });
  const levelBar = (name: RegExp, level: string) =>
    page
      .getByRole("option", { name })
      .element()
      .querySelector<HTMLElement>(`[data-level="${level}"]`)!;
  await page.getByRole("button", { name: /^Choose model:/ }).click();
  await expect.element(page.getByPlaceholder("Search models...")).toHaveFocus();

  await userEvent.keyboard("{ArrowDown}");
  await expect
    .element(page.getByRole("option", { name: /Target model/ }))
    .toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(selected).toHaveTextContent("original");
  await userEvent.keyboard("{Enter}");
  await expect.element(selected).toHaveTextContent("target effort=high fastMode=false");

  await page.getByRole("button", { name: /^Choose model:/ }).click();
  await userEvent.hover(page.getByRole("option", { name: /Original model/ }));
  await userEvent.click(levelBar(/Original model/, "low"));
  await expect.element(selected).toHaveTextContent("original effort=low");

  await page.getByRole("button", { name: /^Choose model:/ }).click();
  await userEvent.hover(page.getByRole("option", { name: /Original model/ }));
  await userEvent.click(levelBar(/Original model/, "high"));
  await expect.element(selected).toHaveTextContent("original effort=high");
});

it.each([
  [1416, 549],
  [1280, 800],
  [380, 800],
])("opens the docked picker over its trigger and on screen at %ix%i", async (width, height) => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  await using _screen = await render(
    <div style={{ display: "flex", justifyContent: "flex-end", width: "100vw", paddingTop: 320 }}>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model="original"
        lockedProvider={null}
        instanceEntries={effortEntries}
        keybindings={[]}
        modelOptionsByInstance={new Map([[instanceId, effortModels]])}
        settingLabel="Choose model"
        effortSection={<div>Effort</div>}
        onInstanceModelChange={() => {}}
      />
    </div>,
  );
  try {
    const trigger = page.getByRole("button", { name: /^Choose model:/ });
    await trigger.click();
    await expect.element(page.getByPlaceholder("Search models...")).toHaveFocus();
    const popup = page.getByRole("dialog", { name: "Choose model" }).element();
    const triggerBox = trigger.element().getBoundingClientRect();
    await expect
      .poll(() => {
        const box = popup.getBoundingClientRect();
        return {
          overTrigger: box.left <= triggerBox.right && box.right >= triggerBox.left,
          onScreen: box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height,
          fullHeight: box.height > 400,
        };
      })
      .toEqual({ overTrigger: true, onScreen: true, fullHeight: true });
  } finally {
    await page.viewport(viewport.width, viewport.height);
  }
});

it("shows the next turn's models, traits, quota and rebound picker shortcut on hover", async () => {
  const snapshot = effortEntries[0]!.snapshot;
  const secondId = ProviderInstanceId.make("codex_spare");
  const models = [
    { ...effortModels[0]!, name: "GPT-5.5" },
    { ...effortModels[1]!, name: "GPT-5.4" },
  ];
  const entries = deriveProviderInstanceEntries([
    {
      ...snapshot,
      displayName: "Work Codex",
      models,
      usageLimits: {
        checkedAt: snapshot.checkedAt,
        windows: [
          { id: "primary", label: "5h window", kind: "session", usedPercent: 9 },
          {
            id: "secondary",
            label: "Weekly",
            kind: "weekly",
            usedPercent: 61,
            modelIds: ["target"],
          },
        ],
      },
    },
    {
      ...snapshot,
      instanceId: secondId,
      displayName: "Spare Codex",
      models,
      availability: "unavailable",
    },
  ]);
  await using screen = await render(
    <div className="flex min-h-screen items-center justify-center">
      <ProviderModelPicker
        isComposerOwned
        environmentId={null}
        activeInstanceId={instanceId}
        model="original"
        triggerDetail="Medium"
        selectedModels={[
          { instanceId, model: "original" },
          {
            instanceId: secondId,
            model: "target",
            options: [
              { id: "effort", value: "high" },
              { id: "fastMode", value: true },
            ],
          },
        ]}
        lockedProvider={null}
        instanceEntries={entries}
        keybindings={compileResolvedKeybindingsConfig([
          { key: "ctrl+j", command: "modelPicker.toggle" },
        ])}
        modelOptionsByInstance={
          new Map([
            [instanceId, models],
            [secondId, models],
          ])
        }
        settingLabel="Choose model"
        onInstanceModelChange={() => {}}
      />
    </div>,
  );
  const trigger = screen.getByRole("button", { name: /Choose model/ });
  await trigger.hover();
  await expect.element(page.getByText("Next turn runs on")).toBeVisible();
  await expect.element(page.getByText("GPT-5.5", { exact: true })).toBeVisible();
  await expect.element(page.getByText("GPT-5.4", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Work Codex")).toBeVisible();
  await expect.element(page.getByText("Medium", { exact: true })).toBeVisible();
  await expect.element(page.getByText("High Fast")).toBeVisible();
  await expect.element(page.getByText("Spare Codex")).toBeVisible();
  await expect.element(page.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect.element(page.getByText("91%")).toBeVisible();
  await expect.element(page.getByText(/Ctrl\+J|⌃J/)).toBeVisible();
  await trigger.click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  await expect.element(page.getByText("Next turn runs on")).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("option", { name: /GPT-5.5/ }).getByText("91% left"))
    .toBeVisible();
  await expect
    .element(page.getByRole("option", { name: /GPT-5.4/ }).getByText("39% left"))
    .toBeVisible();
});

it.each([
  ["antigravity", "gemini-4-carbon", "claude-opus-5-5", "3p-5h"],
  ["opencode", "opencode/big-pickle", "opencode-go/big-pickle", "go_weekly"],
] as const)("keeps %s limits on the models that spend them", async (driver, free, metered, id) => {
  const snapshot = effortEntries[0]!.snapshot;
  const instance = ProviderInstanceId.make(driver);
  const models = [
    { ...effortModels[0]!, slug: free },
    { ...effortModels[1]!, slug: metered },
  ];
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instance}
      model={free}
      lockedProvider={null}
      instanceEntries={deriveProviderInstanceEntries([
        {
          ...snapshot,
          instanceId: instance,
          driver: ProviderDriverKind.make(driver),
          models,
          usageLimits: {
            checkedAt: snapshot.checkedAt,
            windows: [{ id, label: "Allowance", kind: "weekly", usedPercent: 100 }],
          },
        },
      ])}
      modelOptionsByInstance={new Map([[instance, models]])}
      settingLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: /Choose model/ }).click();
  await expect
    .element(page.getByRole("option", { name: /Target model/ }).getByText("0% left"))
    .toBeVisible();
  const original = page.getByRole("option", { name: /Original model/ });
  await expect.element(original).toBeVisible();
  await expect.element(original.getByText("0% left")).not.toBeInTheDocument();
});
