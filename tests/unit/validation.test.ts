import { describe, it, expect } from "vitest";
import { SessionCreateSchema } from "../../packages/validation/src/index";

describe("SessionCreateSchema validation", () => {
  it("accepts valid 18+ session with terms accepted", () => {
    const result = SessionCreateSchema.safeParse({
      gender: "MALE",
      is18Plus: true,
      termsAccepted: true,
      countryEligible: true,
    });
    expect(result.success).toBe(true);
  });

  it("rejects under-18 users", () => {
    const result = SessionCreateSchema.safeParse({
      gender: "MALE",
      is18Plus: false,
      termsAccepted: true,
      countryEligible: true,
    });
    expect(result.success).toBe(false);
  });

  it("rejects users who did not accept terms", () => {
    const result = SessionCreateSchema.safeParse({
      gender: "FEMALE",
      is18Plus: true,
      termsAccepted: false,
      countryEligible: true,
    });
    expect(result.success).toBe(false);
  });

  it("rejects invalid gender", () => {
    const result = SessionCreateSchema.safeParse({
      gender: "OTHER",
      is18Plus: true,
      termsAccepted: true,
      countryEligible: true,
    });
    expect(result.success).toBe(false);
  });
});
