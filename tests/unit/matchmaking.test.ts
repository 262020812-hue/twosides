import { describe, it, expect } from "vitest";
import { OPPOSITE_GENDER } from "../../packages/shared/src/constants";

describe("Matchmaking rules", () => {
  it("matches MALE with FEMALE", () => {
    expect(OPPOSITE_GENDER.MALE).toBe("FEMALE");
  });

  it("matches FEMALE with MALE", () => {
    expect(OPPOSITE_GENDER.FEMALE).toBe("MALE");
  });

  it("is symmetric", () => {
    expect(OPPOSITE_GENDER[OPPOSITE_GENDER.MALE]).toBe("MALE");
    expect(OPPOSITE_GENDER[OPPOSITE_GENDER.FEMALE]).toBe("FEMALE");
  });
});
