import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { MachineLoadSection } from "./ThreadDetailsMachineLoad";

const GB = 1024 ** 3;

it("puts CPU, memory and disk in three columns on one row, each with its own details", async () => {
  await using screen = await render(
    <div className="ms-auto w-80">
      <MachineLoadSection
        snapshot={{
          sampledAt: 1,
          cpuUtilization: 0.24,
          cpuCount: 8,
          totalMemoryBytes: 128 * GB,
          availableMemoryBytes: 76 * GB,
          diskTotalBytes: 500 * GB,
          diskFreeBytes: 290 * GB,
          disks: [],
        }}
        pressure={{ ...CALM_HOST_PRESSURE, memory: "elevated" }}
      />
    </div>,
  );
  const cpu = screen.getByRole("img", { name: /^CPU: 24%/ });
  const memory = screen.getByRole("img", { name: /^Memory: 41%\. 52\.0 GB \/ 128 GB/ });
  const disk = screen.getByRole("img", { name: /^Disk: 42%/ });
  await expect.element(disk).toBeVisible();
  expect([cpu, memory, disk].map((cell) => (cell.element() as HTMLElement).innerText)).toEqual([
    "24%",
    "41%",
    "42%",
  ]);
  const boxes = [cpu, memory, disk].map((cell) => cell.element().getBoundingClientRect());
  expect(new Set(boxes.map((box) => box.top)).size).toBe(1);
  for (const box of boxes) {
    expect(box.height).toBeLessThanOrEqual(32);
    expect(box.width).toBeCloseTo(boxes[0]!.width, 0);
  }
  for (const cell of [cpu, memory, disk]) {
    expect(cell.element().querySelectorAll("svg")).toHaveLength(1);
  }

  await memory.hover();
  await expect.element(page.getByText("52.0 GB / 128 GB")).toBeVisible();
  await expect
    .element(page.getByText("Agents keep waiting while the system frees up memory."))
    .toBeVisible();
  await cpu.hover();
  await expect.element(page.getByText("8 CPUs")).toBeVisible();
});
