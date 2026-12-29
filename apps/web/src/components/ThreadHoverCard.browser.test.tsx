import "~/index.css";
import { expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { ThreadHoverCard } from "./ThreadHoverCard";

it("keeps a list of unwrapped rows inside the card", async () => {
  await using screen = await render(
    <div style={{ width: 600 }}>
      <ThreadHoverCard title="Thread">
        <ul data-testid="rows" className="flex flex-col">
          <li className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate">{"a long pull request title ".repeat(8)}</span>
          </li>
        </ul>
      </ThreadHoverCard>
    </div>,
  );
  const rows = screen.container.querySelector<HTMLElement>('[data-testid="rows"]')!;
  const card = rows.parentElement!.parentElement!;
  expect(rows.getBoundingClientRect().right).toBeLessThanOrEqual(
    card.getBoundingClientRect().right,
  );
});
