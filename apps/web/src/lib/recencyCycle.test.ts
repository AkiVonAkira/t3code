import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createRecencyCycle } from "./recencyCycle";

const releaseCtrl = () =>
  window.dispatchEvent(Object.assign(new Event("keyup"), { key: "Control", ctrlKey: false }));

describe("createRecencyCycle", () => {
  beforeEach(() => {
    vi.stubGlobal("window", new EventTarget());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("one Ctrl+Tab returns to the last item, and a second press goes back again", () => {
    const recency = createRecencyCycle();
    for (const key of ["a", "b", "c"]) recency.visit(key);
    expect(recency.step("c", ["a", "b", "c"], 1)).toBe("b");
    releaseCtrl();
    recency.visit("b");
    expect(recency.step("b", ["a", "b", "c"], 1)).toBe("c");
  });

  it("holding Ctrl walks further back without reordering until Ctrl is released", () => {
    const recency = createRecencyCycle();
    for (const key of ["a", "b", "c", "d"]) recency.visit(key);
    expect(recency.step("d", ["a", "b", "c", "d"], 1)).toBe("c");
    recency.visit("c");
    expect(recency.step("c", ["a", "b", "c", "d"], 1)).toBe("b");
    expect(recency.step("b", ["a", "b", "c", "d"], -1)).toBe("c");
    expect(recency.step("c", ["a", "b", "c", "d"], 1)).toBe("b");
    releaseCtrl();
    expect(recency.isCycling()).toBe(false);
    expect(recency.step("b", ["a", "b", "c", "d"], 1)).toBe("d");
  });

  it("skips items that are gone and reaches unvisited ones after the recent ones", () => {
    const recency = createRecencyCycle();
    for (const key of ["a", "b", "c"]) recency.visit(key);
    const available = ["c", "a", "x"];
    expect(recency.step("c", available, 1)).toBe("a");
    expect(recency.step("a", available, 1)).toBe("x");
    expect(recency.step("x", available, 1)).toBe("c");
  });

  it("has nowhere to go with a single item", () => {
    const recency = createRecencyCycle();
    expect(recency.step("a", ["a"], 1)).toBeNull();
    expect(recency.isCycling()).toBe(false);
  });
});
