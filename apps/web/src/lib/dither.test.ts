import { describe, expect, it } from "vite-plus/test";
import { ditherArea, ditherBarTrack, ditherLit, ditherPath } from "./dither";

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

  it("leaves the filled part of a bar track empty", () => {
    expect(ditherBarTrack(16, 4, 2, 1)).toBe("");
    expect(cells(ditherBarTrack(16, 4, 2, 0.5))).toBeLessThan(cells(ditherBarTrack(16, 4, 2, 0)));
  });

  it("puts one edge cell per non-empty column and splits the rest at the forecast", () => {
    const area = ditherArea([1, 0.5, 0, 0.5], 8, 1, 2);
    expect(cells(area.edge)).toBe(3);
    expect(area.past).not.toBe("");
    expect(area.future).not.toBe("");
  });
});
