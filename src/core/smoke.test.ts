import { describe, expect, it } from "vitest";

describe("core smoke test", () => {
  it("verifies Vitest runner is operational", () => {
    expect(1 + 1).toBe(2);
  });
});
