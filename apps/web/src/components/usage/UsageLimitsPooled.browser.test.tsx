import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  deriveProviderInstanceEntries,
  resolveProviderInstanceInitials,
} from "~/providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { loadAccountPlans } from "./accountPlans";
import { UsageLimitsPooled } from "./UsageLimitsPooled";
import { readUsagePagePreferences, saveUsagePagePreferences } from "./usagePagePreferences";

const badgeNow = Date.parse("2026-01-01T00:00:00.000Z");

function claude(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: `${instanceId}@example.com` },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-01-01T00:00:00.000Z",
      windows: [
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent,
          resetsAt,
          windowDurationMins: 7 * 24 * 60,
        },
      ],
    },
  };
}

it.each([
  ["default account resets first", "2026-01-03T00:00:00.000Z", "2026-01-07T00:00:00.000Z"],
  ["second account resets first", "2026-01-07T00:00:00.000Z", "2026-01-03T00:00:00.000Z"],
])("popover badges match the model picker when the %s", async (_, defaultReset, secondReset) => {
  const providers = [
    claude("claudeAgent", 88, defaultReset),
    claude("claudeAgent_2", 0, secondReset),
  ];
  const entries = deriveProviderInstanceEntries(providers);
  const [defaultBadge, secondBadge] = entries.map((entry) =>
    resolveProviderInstanceInitials(entry, entries),
  );
  expect(defaultBadge).not.toBe(secondBadge);

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsageLimitsPooled
        now={badgeNow}
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              { entry: { target: { label: "Local" } }, serverConfig: { providers } },
            ],
          ])
        }
      />
    </RegistryContext.Provider>,
  );

  const popoverBadge = async (segment: RegExp, left: string) => {
    await screen.getByRole("button", { name: segment }).first().hover();
    // The outgoing segment's panel stays mounted while the shared popover moves.
    const panel = () => page.getByRole("dialog").query()?.querySelector("[data-current]");
    await expect.poll(() => panel()?.textContent).toContain(left);
    return panel()?.querySelector("[aria-hidden]:not(svg)")?.textContent;
  };
  expect({
    default: await popoverBadge(/12% left/, "12%"),
    second: await popoverBadge(/100% left/, "100%"),
  }).toEqual({ default: defaultBadge, second: secondBadge });
});

const now = Date.parse("2026-09-03T12:00:00.000Z");
const checkedAt = "2026-09-03T11:59:00.000Z";

function provider(driver: string, usedPercent: number): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: `${driver}@example.com` },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent,
          windowDurationMins: 300,
          resetsAt: "2026-09-03T14:00:00.000Z",
        },
      ],
    },
  };
}

function Limits(props: { readonly saved: string[][] }) {
  const [order, setOrder] = useState<ReadonlyArray<string> | null>(null);
  return (
    <div className="p-10">
      <UsageLimitsPooled
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              {
                entry: { target: { label: "Primary" } },
                serverConfig: {
                  providers: [provider("claudeAgent", 8), provider("codex", 100)],
                  ...(order ? { settings: { providerModelPreferences: preferences(order) } } : {}),
                },
              },
            ],
          ])
        }
        now={now}
        onReorderDrivers={(next) => {
          props.saved.push([...next]);
          setOrder(next);
        }}
      />
    </div>
  );
}

const preferences = (order: ReadonlyArray<string>) => ({
  [ProviderInstanceId.make("t3-fork-provider-order")]: {
    hiddenModels: [],
    modelOrder: [...order],
  },
});

const sectionOrder = () =>
  [...document.querySelectorAll<HTMLElement>("[data-limit-pool-reorder-handle]")].map(
    (handle) => handle.dataset.limitPoolReorderHandle,
  );

it("gives each Limits section a grip that moves it with Alt+Down", async () => {
  const saved: string[][] = [];
  await using _screen = await render(<Limits saved={saved} />);
  const claudeGrip = page.getByRole("button", { name: "Reorder Claude" });
  await expect.element(claudeGrip).toBeInTheDocument();
  expect(sectionOrder()).toEqual(["claudeAgent", "codex"]);

  claudeGrip.element().focus();
  await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");

  expect(saved).toEqual([["codex", "claudeAgent"]]);
  await expect.poll(sectionOrder).toEqual(["codex", "claudeAgent"]);
});

function failedProvider(driver: string): ServerProvider {
  return {
    ...provider(driver, 0),
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "probeFailed", message: "Could not read limits." },
    },
  };
}

function TwoMachines(props: { readonly offline: ReadonlySet<EnvironmentId> }) {
  return (
    <UsageLimitsPooled
      presentations={
        new Map([
          [
            EnvironmentId.make("primary"),
            {
              entry: { target: { label: "Primary" } },
              serverConfig: { providers: [provider("codex", 20)] },
            },
          ],
          [
            EnvironmentId.make("laptop"),
            {
              entry: { target: { label: "Laptop" } },
              serverConfig: { providers: [failedProvider("claudeAgent")] },
            },
          ],
        ])
      }
      now={now}
      disconnectedEnvironmentIds={props.offline}
    />
  );
}

it("shows a failed limits read only for a connected machine", async () => {
  {
    await using _screen = await render(<TwoMachines offline={new Set()} />);
    await expect.element(page.getByText(/^Laptop · .*: Could not read limits\.$/)).toBeVisible();
  }
  await using _screen = await render(
    <TwoMachines offline={new Set([EnvironmentId.make("laptop")])} />,
  );
  await expect.element(page.getByText("Session").first()).toBeVisible();
  expect(document.body.textContent).not.toContain("Could not read limits.");
});

function TwoCodexAccounts(props: { readonly layout: "rings" | "gauges" }) {
  const second: ServerProvider = {
    ...provider("codex", 70),
    instanceId: ProviderInstanceId.make("codex-second"),
    auth: { status: "authenticated", email: "second@example.com" },
  };
  return (
    <div className="h-[40rem] w-[72rem]">
      <UsageLimitsPooled
        layout={props.layout}
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              {
                entry: { target: { label: "Primary" } },
                serverConfig: { providers: [provider("codex", 20), second] },
              },
            ],
          ])
        }
        now={now}
      />
    </div>
  );
}

it("rings layout draws each window as a bar of account segments and pins an account from the header", async () => {
  await page.viewport(1280, 800);
  await using _screen = await render(<TwoCodexAccounts layout="rings" />);
  await expect.element(page.getByRole("button", { name: /: 80% left, / })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /: 30% left, / })).toBeVisible();
  expect(document.body.textContent).not.toContain("Accounts");

  await page.getByRole("button", { name: /: 30% left$/ }).click();
  await expect.element(page.getByRole("button", { name: "Show all accounts" })).toBeVisible();
  await expect.element(page.getByText("Not reported")).not.toBeInTheDocument();
  expect(page.getByRole("button", { name: /: 80% left, / }).all()).toHaveLength(0);
  await page.getByRole("button", { name: "Show all accounts" }).click();
  await expect
    .element(page.getByRole("button", { name: "Show all accounts" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: /: 80% left, / })).toBeVisible();
});

it("rings layout opens the account popover when a footer dot is hovered", async () => {
  await page.viewport(1280, 800);
  await using _screen = await render(<TwoCodexAccounts layout="rings" />);
  const emailToggle = page.getByRole("button", { name: "Toggle account email visibility" });
  await expect.element(page.getByRole("button", { name: /: 30% left$/ })).toBeVisible();
  await expect.element(emailToggle).not.toBeInTheDocument();

  await userEvent.hover(page.getByRole("button", { name: /: 30% left$/ }));

  await expect.element(emailToggle).toBeVisible();
});

it("gauge layout gives each window its own ring whose account arcs open the account popover", async () => {
  await page.viewport(1280, 800);
  await using _screen = await render(<TwoCodexAccounts layout="gauges" />);
  await expect.element(page.getByText("55%", { exact: true })).toBeVisible();
  expect(document.querySelectorAll(`section svg[viewBox="0 0 100 100"]`)).toHaveLength(1);

  const arc = page.getByRole("button", { name: /^Session, .*: 80% left/ });
  await expect.element(arc).toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: /^Session, .*: 30% left/ }))
    .toBeInTheDocument();
  arc.element().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await expect.element(page.getByText("80%", { exact: true })).toBeVisible();
});

it("remembers the gauge layout and still reads a saved ring or list choice", () => {
  const key = "t3code:usage-page-preferences:v1";
  localStorage.setItem(
    key,
    JSON.stringify({ metric: "limits", windowDays: 30, limitsLayout: "list" }),
  );
  expect(readUsagePagePreferences().limitsLayout).toBe("list");
  saveUsagePagePreferences({ metric: "limits", windowDays: 30, limitsLayout: "gauges" });
  expect(readUsagePagePreferences().limitsLayout).toBe("gauges");
  localStorage.removeItem(key);
});

it("list layout gives every account a dot with its banked resets, even a lone one", async () => {
  const banked = (base: ServerProvider, count: number): ServerProvider => ({
    ...base,
    usageLimits: { ...base.usageLimits!, resetCredits: { availableCount: count } },
  });
  const empty: ServerProvider = {
    ...banked(provider("codex", 100), 2),
    instanceId: ProviderInstanceId.make("codex-second"),
    auth: { status: "authenticated", email: "second@example.com" },
  };
  await using _screen = await render(
    <UsageLimitsPooled
      presentations={
        new Map([
          [
            EnvironmentId.make("primary"),
            {
              entry: { target: { label: "Primary" } },
              serverConfig: {
                providers: [provider("codex", 20), empty, banked(provider("claudeAgent", 30), 1)],
              },
            },
          ],
        ])
      }
      now={now}
    />,
  );
  await expect
    .element(page.getByRole("button", { name: /: 0% left, 2 reset credits banked$/ }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /: 70% left, 1 reset credit banked$/ }))
    .toBeVisible();
});

it("keeps a pace column on every row and marks a window nobody has used as not started", async () => {
  const antigravity: ServerProvider = {
    ...provider("antigravity", 40),
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "session",
          kind: "session",
          label: "Session",
          usedPercent: 40,
          windowDurationMins: 300,
          resetsAt: "2026-09-03T14:00:00.000Z",
        },
        // An untouched bucket reports no reset clock. An untouched Claude and GPT one would wait
        // behind Other models, so this one is Gemini's.
        {
          id: "gemini_pro_weekly",
          kind: "weekly",
          label: "Gemini 3 Pro Weekly",
          usedPercent: 0,
          windowDurationMins: 10080,
        },
        // Spend with no reset clock is unknown pace, not an unused window.
        { id: "credits", kind: "other", label: "Credits", usedPercent: 30 },
      ],
    },
  };
  await page.viewport(1280, 800);
  await using _screen = await render(
    <div className="w-[72rem]">
      <UsageLimitsPooled
        layout="list"
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              {
                entry: { target: { label: "Primary" } },
                serverConfig: { providers: [antigravity] },
              },
            ],
          ])
        }
        now={now}
      />
    </div>,
  );
  await expect.element(page.getByRole("img", { name: /^Under pace/ })).toBeVisible();
  await expect.element(page.getByRole("img", { name: /^Not started/ })).toBeVisible();
  expect(page.getByRole("img", { name: /^Not started/ }).all()).toHaveLength(1);

  const barStarts = [...document.querySelectorAll<HTMLElement>("section .bg-muted")].map((bar) =>
    Math.round(bar.getBoundingClientRect().left),
  );
  expect(barStarts).toHaveLength(3);
  expect(new Set(barStarts).size).toBe(1);
  const longest = page.getByText("Gemini 3 Pro Weekly").element().getBoundingClientRect();
  const clock = page
    .getByRole("img", { name: /^Not started/ })
    .element()
    .getBoundingClientRect();
  expect(clock.left).toBeGreaterThan(longest.right);
  expect(clock.right).toBeLessThanOrEqual(barStarts[0]!);
});

it("rings layout lights the hovered window's ring and bar and dims the rest", async () => {
  await page.viewport(1280, 800);
  const codex: ServerProvider = {
    ...provider("codex", 20),
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: 20,
          windowDurationMins: 300,
          resetsAt: "2026-09-03T14:00:00.000Z",
        },
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 50,
          windowDurationMins: 10080,
          resetsAt: "2026-09-06T12:00:00.000Z",
        },
      ],
    },
  };
  await using _screen = await render(
    <div className="h-[40rem] w-[72rem]">
      <UsageLimitsPooled
        layout="rings"
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              {
                entry: { target: { label: "Primary" } },
                serverConfig: { providers: [codex] },
              },
            ],
          ])
        }
        now={now}
      />
    </div>,
  );
  const weeklyLabel = page.getByText("Weekly", { exact: true });
  const weeklyRow = () => weeklyLabel.element().closest(".transition-opacity")!;
  const rings = () => [...document.querySelectorAll<SVGGElement>("section svg > g")];
  await expect.element(weeklyLabel).toBeVisible();
  expect(rings().map((ring) => ring.getAttribute("opacity"))).toEqual(["1", "1"]);

  // The dial has no height in this unstretched harness, so send the pointer to the ring directly.
  rings()[0]!
    .querySelector("circle")!
    .dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  await expect
    .poll(() => rings().map((ring) => ring.getAttribute("opacity")))
    .toEqual(["1", "0.2"]);
  expect(weeklyRow().className).toContain("opacity-35");

  await userEvent.hover(weeklyLabel);
  await expect
    .poll(() => rings().map((ring) => ring.getAttribute("opacity")))
    .toEqual(["0.2", "1"]);
  expect(weeklyRow().className).not.toContain("opacity-35");
});

it("draws a narrow segment's account chip and figure past its fill", async () => {
  await page.viewport(1280, 800);
  await using _screen = await render(
    <div className="w-[72rem]">
      <UsageLimitsPooled
        layout="list"
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              {
                entry: { target: { label: "Primary" } },
                serverConfig: { providers: [provider("claudeAgent", 95)] },
              },
            ],
          ])
        }
        now={now}
      />
    </div>,
  );
  const segment = page.getByRole("button", { name: /: 5% left, / });
  await expect.element(segment).toBeVisible();
  const label = segment.element().lastElementChild as HTMLElement;
  expect(label.textContent).toBe("CE5%");
  const fill = segment.element().getBoundingClientRect();
  const shown = label.getBoundingClientRect();
  const bar = segment.element().parentElement!.getBoundingClientRect();
  expect(shown.width).toBeGreaterThan(0);
  expect(shown.left).toBeGreaterThanOrEqual(fill.right);
  expect(shown.right).toBeLessThanOrEqual(bar.right);
});

it("rings layout groups crowded accounts into one bar piece and lists every account below", async () => {
  await page.viewport(1280, 800);
  const accounts = [10, 20, 30, 40, 50].map((used, index) => ({
    ...provider("codex", used),
    instanceId: ProviderInstanceId.make(`codex-${index}`),
    auth: { status: "authenticated" as const, email: `user${index}@example${index}.com` },
  }));
  await using _screen = await render(
    <div className="h-[40rem] w-[72rem]">
      <UsageLimitsPooled
        layout="rings"
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              {
                entry: { target: { label: "Primary" } },
                serverConfig: { providers: accounts },
              },
            ],
          ])
        }
        now={now}
      />
    </div>,
  );
  await expect.element(page.getByText("+2", { exact: true })).toBeVisible();
  expect(page.getByRole("button", { name: /% left, / }).all()).toHaveLength(3);

  expect(page.getByRole("button", { name: /^\w+: \d+% left$/ }).all()).toHaveLength(5);
  await page.getByRole("button", { name: /: 50% left$/ }).click();
  await expect.element(page.getByRole("button", { name: "Show all accounts" })).toBeVisible();
  expect(page.getByRole("button", { name: /% left, / }).all()).toHaveLength(1);
});

it("card layouts show a lone account's banked resets and the pinned account's count", async () => {
  await page.viewport(1280, 800);
  const banked = (used: number, availableCount: number, index: number): ServerProvider => {
    const base = provider("codex", used);
    return {
      ...base,
      instanceId: ProviderInstanceId.make(`codex-${index}`),
      auth: { status: "authenticated", email: `user${index}@example${index}.com` },
      usageLimits: { ...base.usageLimits!, resetCredits: { availableCount } },
    };
  };
  const presentations = (providers: ServerProvider[]) =>
    new Map([
      [
        EnvironmentId.make("primary"),
        { entry: { target: { label: "Primary" } }, serverConfig: { providers } },
      ],
    ]);
  {
    await using _screen = await render(
      <div className="h-[40rem] w-[72rem]">
        <UsageLimitsPooled
          layout="gauges"
          presentations={presentations([banked(20, 1, 0)])}
          now={now}
        />
      </div>,
    );
    await expect.element(page.getByText("1 reset credit banked")).toBeInTheDocument();
  }
  await using _screen = await render(
    <div className="h-[40rem] w-[72rem]">
      <UsageLimitsPooled
        layout="rings"
        presentations={presentations([banked(20, 0, 0), banked(100, 2, 1)])}
        now={now}
      />
    </div>,
  );
  await page.getByRole("button", { name: /0% left, 2 reset credits banked$/ }).click();
  await expect.element(page.getByRole("button", { name: "Show all accounts" })).toBeVisible();
  // The header totals the pool, and the pinned account's details repeat its own count.
  expect(page.getByText("2 reset credits banked").all()).toHaveLength(2);
});

it("rings layout heads windows that share a leading phrase and keeps their full names for readers", async () => {
  await page.viewport(1280, 800);
  const antigravity: ServerProvider = {
    ...provider("antigravity", 40),
    usageLimits: {
      checkedAt,
      windows: ["Claude and GPT Session", "Claude and GPT Weekly"].map((label, index) => ({
        id: `claude_gpt_${index}`,
        kind: index === 0 ? ("session" as const) : ("weekly" as const),
        label,
        usedPercent: 40,
        windowDurationMins: 300,
        resetsAt: "2026-09-03T14:00:00.000Z",
      })),
    },
  };
  await using screen = await render(
    <div className="h-[40rem] w-[72rem]">
      <UsageLimitsPooled
        layout="rings"
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              {
                entry: { target: { label: "Primary" } },
                serverConfig: { providers: [antigravity] },
              },
            ],
          ])
        }
        now={now}
      />
    </div>,
  );
  const headings = [...screen.container.querySelectorAll("p")].map((p) => p.textContent);
  expect(headings).toEqual(["Claude and GPT"]);
  await expect.element(page.getByText("Claude and GPT Weekly")).toBeInTheDocument();
  expect(screen.container.textContent).not.toContain("Claude and GPT SessionClaude");
});

it.each([
  [90, 20, true],
  [30, 70, false],
] as const)(
  "weights weekly quota by plan and forecasts only until refill for Max at %i%% used",
  async (used, left, runsOut) => {
    const providers = ["Pro", "Max"].map((label, index) => {
      const account = claude(
        index ? "claudeAgent_2" : "claudeAgent",
        index ? used : 30,
        "2026-01-05T00:00:00.000Z",
      );
      return { ...account, auth: { ...account.auth, label } };
    });
    await using screen = await render(
      <UsageLimitsPooled
        layout="rings"
        now={badgeNow}
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              { entry: { target: { label: "Local" } }, serverConfig: { providers } },
            ],
          ])
        }
      />,
    );
    await expect.element(screen.getByText(`${left}%`, { exact: true }).first()).toBeVisible();
    await expect.element(screen.getByText(/Weekly refill/)).toBeVisible();
    await expect.element(screen.getByText("Now", { exact: true })).toBeVisible();
    expect(document.body.textContent?.includes("Runs out")).toBe(runsOut);
  },
);

it.each(["list", "rings"] as const)(
  "the %s layout keeps untouched Antigravity Claude and GPT limits behind Other models",
  async (layout) => {
    localStorage.removeItem("t3code:usage-limits:show-other-models");
    using _cleanup = {
      [Symbol.dispose]: () => localStorage.removeItem("t3code:usage-limits:show-other-models"),
    };
    const antigravity: ServerProvider = {
      ...provider("antigravity", 40),
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "session",
            kind: "session",
            label: "Session",
            usedPercent: 40,
            windowDurationMins: 300,
            resetsAt: "2026-09-03T14:00:00.000Z",
          },
          {
            id: "claude_gpt_session",
            kind: "session",
            label: "Claude and GPT Session",
            usedPercent: 0,
            windowDurationMins: 300,
          },
        ],
      },
    };
    await page.viewport(1280, 800);
    await using _screen = await render(
      <div className="w-[72rem]">
        <UsageLimitsPooled
          layout={layout}
          presentations={
            new Map([
              [
                EnvironmentId.make("primary"),
                {
                  entry: { target: { label: "Primary" } },
                  serverConfig: { providers: [antigravity] },
                },
              ],
            ])
          }
          now={now}
        />
      </div>,
    );
    await expect.element(page.getByText("Session", { exact: true }).first()).toBeVisible();
    await expect.element(page.getByText("Claude and GPT Session")).not.toBeInTheDocument();

    await page.getByRole("button", { name: "More actions for Antigravity" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Other models" }).click();
    await expect.element(page.getByText("Claude and GPT Session").first()).toBeVisible();
  },
);

it("a promotion chip opens its setting on the hub that reported it", async () => {
  await loadAccountPlans(
    ["https://cpaxi.lan/fork/t3-plans"],
    vi.fn(async () =>
      Response.json({
        version: 1,
        plans: [],
        promotions: [
          {
            driver: "claudeAgent",
            label: "Holiday usage",
            multiplier: 2,
            endsAt: "2026-09-04T00:00:00Z",
          },
        ],
      }),
    ) as unknown as typeof fetch,
  );
  await page.viewport(1280, 800);
  await using _screen = await render(
    <div className="w-[72rem]">
      <UsageLimitsPooled
        layout="rings"
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              {
                entry: { target: { label: "Primary" } },
                serverConfig: { providers: [provider("claudeAgent", 30)] },
              },
            ],
          ])
        }
        now={now}
      />
    </div>,
  );
  const chip = page.getByRole("button", { name: /2×/ });
  await expect.element(chip).toBeVisible();
  await userEvent.hover(chip);
  await expect.element(page.getByText("Click to change or turn it off in cpaxi.")).toBeVisible();
  // The desktop app opens outside links through its bridge; this one records them instead.
  const opened: string[] = [];
  const stub = {
    openExternal: async (url: string) => {
      opened.push(url);
      return true;
    },
  } as unknown as NonNullable<typeof window.desktopBridge>;
  Object.defineProperty(window, "desktopBridge", { value: stub, configurable: true });
  using _bridge = {
    [Symbol.dispose]: () => Reflect.deleteProperty(window, "desktopBridge"),
  };
  chip.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => opened)
    .toEqual(["https://cpaxi.lan/management.html#/config?field=dashboardPromotions"]);
});
