import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { getMessages } from "gt-react";
import "~/index.css";

import { dismissContextMenu } from "../contextMenuFallback";
import { installDesktopEditMenu } from "./desktopEditMenu";

function setup(html: string) {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  const pasteAsText = vi.fn(async (_popout?: string) => {});
  const uninstall = installDesktopEditMenu(document, { pasteAsText });
  return {
    host,
    pasteAsText,
    [Symbol.dispose]() {
      dismissContextMenu();
      uninstall();
      host.remove();
    },
  };
}

const menuItems = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];

// A real right-click past the text moves the caret, as in Chromium's own menu.
function rightClick(target: Element) {
  const bounds = target.getBoundingClientRect();
  const init = {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: bounds.x + 4,
    clientY: bounds.y + 4,
  };
  target.dispatchEvent(new MouseEvent("contextmenu", init));
}

async function openMenu(target: Element) {
  rightClick(target);
  await expect.poll(() => menuItems().length).toBeGreaterThan(0);
  return Object.fromEntries(
    menuItems().map((item) => [item.querySelector("span")?.textContent ?? "", item] as const),
  );
}

it("draws Cut, Copy, Paste and Select all with icons, and runs them on the field", async () => {
  using fixture = setup('<textarea aria-label="Notes">hello world</textarea>');
  const field = fixture.host.querySelector("textarea")!;
  field.focus();
  field.setSelectionRange(0, 5);

  const items = await openMenu(field);

  expect(Object.keys(items)).toEqual(["Cut", "Copy", "Paste", "Select all"]);
  for (const item of Object.values(items)) {
    expect(item.disabled).toBe(false);
    expect(item.querySelector("svg")).not.toBeNull();
  }
  await userEvent.click(items["Select all"]!);
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
});

it("only offers Select all on text that is neither selected nor editable", async () => {
  using fixture = setup("<p>Plain words</p>");
  getSelection()?.removeAllRanges();

  const items = await openMenu(fixture.host.querySelector("p")!);

  expect(items["Cut"]!.disabled).toBe(true);
  expect(items["Copy"]!.disabled).toBe(true);
  expect(items["Paste"]!.disabled).toBe(true);
  expect(items["Select all"]!.disabled).toBe(false);
});

it("pastes through the desktop app, so images paste too", async () => {
  using fixture = setup('<input aria-label="Name" value="">');
  const field = fixture.host.querySelector("input")!;
  field.focus();

  const items = await openMenu(field);
  await userEvent.click(items["Paste"]!);

  expect(fixture.pasteAsText).toHaveBeenCalledWith(undefined);
  expect(document.activeElement).toBe(field);
});

it("offers Copy link on a web link", async () => {
  using fixture = setup('<a href="https://example.com/docs">Docs</a>');

  const items = await openMenu(fixture.host.querySelector("a")!);

  expect(Object.keys(items)[0]).toBe("Copy link");
});

it("leaves right-clicks that another menu claimed alone", async () => {
  using fixture = setup("<button>Thread row</button>");
  const row = fixture.host.querySelector("button")!;
  row.addEventListener("contextmenu", (event) => event.preventDefault());

  rightClick(row);
  await getMessages();

  expect(menuItems()).toEqual([]);
});
