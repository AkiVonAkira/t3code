# Usage Limits panel (T3 Code fork)

This branch is T3 Code `v0.1.18-nightly.20261224.6720` with a redesigned **Limits** tab in the Usage dialog. It changes only the web frontend, so you can load it into the T3 Code desktop app as a custom frontend. Everything below the line is the upstream T3 Code README.

![Limits in the ring layout: one card per provider with a ring and a bar for each limit window, and each account's badge and plan underneath](./.github/readme/usage-limits/rings.webp)

## What it shows

- **One card per provider.** Every account you are signed in to for that provider (Claude, Codex, Antigravity, Grok Build, OpenCode and the rest) is pooled into one card. The header says how many accounts can still take work, such as `1/2 usable`.
- **Rings or List.** The toggle next to Cost / Tokens / Limits switches between ring cards and full-width bars. The choice is remembered.
- **One row per limit window.** Session, Weekly, and model windows such as Fable each get a row with the pooled percent left, the time until the next reset, and `↻ +N%`, the share of the pool that comes back at that reset.
- **What comes back.** The hatched part of a bar or ring is the quota the next reset returns.
- **Pace.** The white notch marks where an even pace would leave you right now. An icon on each row says whether you are using the window faster or slower than that. A window nobody has touched yet shows a clock instead, because its timer has not started.
- **Accounts.** Every account is a badge with its initials inside a ring of what it has left. Click a badge or its part of a bar for that account's plan, reset time, even pace, and what its reset restores. Claude and Codex accounts are weighted by their plan, so a Max account counts for more than a Pro account.
- **Many accounts.** Cards with more accounts than fit fold the small ones into a `+N` segment and count the plans in the footer.
- **Banked resets.** An account that holds reset credits T3 Code reports shows their count next to its badge, and you can use one from the account's popover.
- **Hover to focus.** Hover or focus a ring or a row to light that window and dim the rest of the card. Hover an account badge to light that account.
- **Reorder.** Drag a card by its grip to change the provider order. The order is saved to your server settings.
- **No emails on screen.** Accounts show as initials with the plan name, in the Usage dialog and in the thread details panel. Emails stay blurred unless you click to reveal one.

![Hovering the Claude Session row lights that window and dims the card's other rings and rows](./.github/readme/usage-limits/rings-hover.webp)

![An account's popover: its plan, what is left, when it resets, the even pace, and what the reset restores, with the email blurred](./.github/readme/usage-limits/account.webp)

![The List layout: one bar per window, split by account, with the pace notch and the reset time on the right](./.github/readme/usage-limits/list.webp)

![Ten accounts per provider: small accounts fold into one segment and the footer counts plans](./.github/readme/usage-limits/many-accounts.webp)

<p align="center"><img src="./.github/readme/usage-limits/phone.webp" width="360" alt="The ring layout on a phone-width window" /></p>

The screenshots use the built-in demo data. To see it in a dev build, open `/usage?fixture=limits&providers=6`, or add `&accounts=10` for many accounts.

## Use it in the desktop app

The desktop app must be T3 Code `0.1.18-nightly.20261224.6720`, or a version whose frontend still matches it. Check **About T3 Code**.

1. Clone this branch and build the web app. You need [Vite+](./docs/operations/00_development.md) (`vp`).

   ```sh
   git clone --branch usage-limits https://github.com/AkiVonAkira/t3code.git t3code-usage-limits
   cd t3code-usage-limits
   vp i
   cd apps/web
   vp build
   ```

2. In the desktop app, open **View → Use Custom Frontend…** (on Windows and Linux, tap **Alt** to show the menu).
3. Choose **Browse…**, pick the `apps/web/dist` folder, then **Trust and Use**.
4. Open **Usage** and pick **Limits**.

To go back, use **View → Restore Bundled Frontend**. The full guide, including how to keep a fork current when the app updates, is [Custom frontends on desktop](./docs/user/custom-frontends.md).

## Where the code is

- [`apps/web/src/components/usage/UsageLimitsPooled.tsx`](./apps/web/src/components/usage/UsageLimitsPooled.tsx): the ring and list cards, hover focus, and reorder.
- [`apps/web/src/components/usage/UsageLimits.tsx`](./apps/web/src/components/usage/UsageLimits.tsx): pace icons and shared rows.
- [`apps/web/src/components/usage/usagePagePreferences.ts`](./apps/web/src/components/usage/usagePagePreferences.ts): the saved layout choice.
- [`packages/shared/src/usageLimits.ts`](./packages/shared/src/usageLimits.ts): pooling accounts and plan weights.
- [`apps/web/src/components/chat/ThreadDetailsUsage.tsx`](./apps/web/src/components/chat/ThreadDetailsUsage.tsx): limits in the thread details panel.

---

<p align="center">
  <a href="https://t3.codes">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="T3 Code logo" />
  </a>
</p>

<h1 align="center">T3 Code</h1>

<p align="center">The open-source control plane for coding agents.</p>

<p align="center">
  <a href="https://t3.codes/download"><strong>Download</strong></a> ·
  <a href="https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824">iOS</a> ·
  <a href="https://play.google.com/store/apps/details?id=com.t3tools.t3code">Android</a> ·
  <a href="https://app.t3.codes">Web</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://discord.gg/jn4EGJjrvv">Discord</a>
</p>

<p align="center">
  <a href="https://t3.codes">
    <img src="./.github/readme/hero.webp" width="100%" alt="T3 Code on desktop with a finished Claude thread, next to the phone app asking to approve a command from Codex" />
  </a>
</p>

T3 Code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, T3 Code can control it.

## What you get

- **Your subscriptions.** T3 Code does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop, web, and phone.** One server, and every client shows the same threads. There are apps for iOS and Android.
- **Remote ready.** Run agents on any machine. Connect over your local network, Tailscale, or [T3 Connect](./docs/user/remote-access.md).
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Fast.** Performance is a feature here. We measure it, and we treat a dropped frame as a bug.
- **Open.** Source code is MIT licensed. If you don't like something, fork it under your own branding (see [Trademarks and forks](#trademarks-and-forks)).

## Install

### Desktop app

[Download T3 Code](https://t3.codes/download) for macOS, Windows, or Linux. You can also use a package manager:

| Platform       | Command                                                              |
| -------------- | -------------------------------------------------------------------- |
| macOS          | `brew install --cask t3-code`                                        |
| Windows        | `winget install T3Tools.T3Code` or `scoop install extras/t3code`     |
| Arch Linux     | `yay -S t3code-bin`                                                  |
| Nix            | `nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code`         |
| Debian, Ubuntu | `.deb` from [Releases](https://github.com/pingdotgg/t3code/releases) |

If you haven't added the Extras bucket, run `scoop bucket add extras` before installing with Scoop.

### Command line

This installs the `t3` command. Run `t3` to start the server and open the web app.

```bash
curl -fsSL https://t3.codes/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://t3.codes/install.ps1 | iex
```

To try it once without an install, run `npx t3@latest`.

### Phone

Get the app from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code). Then follow [remote access](./docs/user/remote-access.md) to connect it to your computer.

### Sign in to an agent

T3 Code needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent. [Install T3 Code](./docs/user/install.md) covers nightly builds, AppImage, WSL, and NixOS.

## "Wait, what are you selling me?"

Nothing. We built T3 Code because we wanted the best possible development experience with agents. We were inspired by existing solutions like the Codex desktop app, Conductor, Claude Desktop and Cursor Glass, but none met our bar.

We wanted something performant, remote-ready, and truly open. If we ever go the wrong direction, we want you to have everything you need to fork the source code and build the tool that you want, under your own name and branding.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
