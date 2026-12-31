import { describe, expect, it } from "vite-plus/test";
import { ditherArc, ditherArea, ditherFade, ditherFadeBar, ditherLit, ditherPath } from "./dither";

const cells = (path: string) => (path.match(/M/g) ?? []).length;

describe("dither", () => {
  it("lights a share of each 4x4 block equal to the density", () => {
    for (const lit of [0, 4, 8, 16]) {
      const density = lit / 16;
      let count = 0;
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) if (ditherLit(x, y, density)) count++;
      expect(count).toBe(lit);
    }
  });

  it("draws nothing at density 0 and every cell at density 1", () => {
    expect(ditherPath(8, 4, 2, () => 0)).toBe("");
    expect(cells(ditherPath(8, 4, 2, () => 1))).toBe(32);
  });

  it("thins the dots after a fill in a straight line from dense to sparse", () => {
    expect([0, 0.5, 1].map((t) => ditherFade(t).toFixed(2))).toEqual(["0.80", "0.50", "0.20"]);
    const bar = ditherFadeBar(32, 4, 2);
    const columns = (from: number, to: number) =>
      (bar.match(/M(\d+) /g) ?? []).filter((m) => {
        const x = Number(m.slice(1, -1)) / 2;
        return x >= from && x < to;
      }).length;
    expect(columns(0, 8)).toBeGreaterThan(columns(24, 32));
    expect(columns(24, 32)).toBeGreaterThan(0);
  });

  it("lights a ring's dots only between their turns, and wraps past the top", () => {
    const quarter = ditherArc(50, 40, 8, 2, 0, 0.25);
    const xs = (quarter.match(/M(\d+) (\d+)/g) ?? []).map((m) => m.slice(1).split(" ").map(Number));
    expect(xs.length).toBeGreaterThan(0);
    expect(xs.every(([x, y]) => x! >= 48 && y! <= 52)).toBe(true);
    const wrapped = ditherArc(50, 40, 8, 2, -0.05, 0.05);
    const sides = (wrapped.match(/M(\d+) /g) ?? []).map((m) => Number(m.slice(1, -1)));
    expect(sides.some((x) => x < 50)).toBe(true);
    expect(sides.some((x) => x >= 50)).toBe(true);
  });

  it("puts one edge cell per non-empty column and splits the rest at the forecast", () => {
    const area = ditherArea([1, 0.5, 0, 0.5], 8, 1, 2);
    expect(cells(area.edge)).toBe(3);
    expect(area.past).not.toBe("");
    expect(area.future).not.toBe("");
  });
});
