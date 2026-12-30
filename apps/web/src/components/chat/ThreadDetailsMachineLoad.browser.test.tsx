import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { MachineLoadSection } from "./ThreadDetailsMachineLoad";

const GB = 1024 ** 3;

it("says machine load in one line and gives the amounts on hover", async () => {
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
  const row = screen.getByRole("img", { name: /^CPU: 24%/ });
  await expect.element(row).toHaveTextContent("CPU 24% · Memory 41% · Disk 42%");
  expect(row.element().getBoundingClientRect().height).toBeLessThanOrEqual(32);
  await row.hover();
  await expect.element(page.getByText("8 CPUs")).toBeVisible();
  await expect.element(page.getByText("52.0 GB / 128 GB")).toBeVisible();
  await expect
    .element(page.getByText("Agents keep waiting while the system frees up memory."))
    .toBeVisible();
});
