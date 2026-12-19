import { describe, expect, it } from "vite-plus/test";

import { createListedThreadGroupsCache } from "./threadGroups.ts";

const member = (
  groupId: string,
  settledOverride: "settled" | "active" | null,
  archivedAt: string | null = null,
) => ({ group: { id: groupId, name: groupId }, settledOverride, archivedAt });

describe("createListedThreadGroupsCache", () => {
  const threads = [
    member("mixed", "settled"),
    member("mixed", null),
    member("done", "settled"),
    member("done", "settled"),
    // An archived member neither opens a group nor keeps it listed.
    member("done", null, "2026-01-01T00:00:00.000Z"),
    member("gone", null, "2026-01-01T00:00:00.000Z"),
  ];

  it("splits groups into open ones and ones whose threads have all settled", () => {
    expect(createListedThreadGroupsCache()(threads).map((group) => group.id)).toEqual(["mixed"]);
    expect(createListedThreadGroupsCache(true)(threads).map((group) => group.id)).toEqual(["done"]);
  });
});
