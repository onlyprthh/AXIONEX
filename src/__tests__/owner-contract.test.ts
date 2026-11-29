import { describe, expect, it } from "vitest";
import { isApprovedOwner, OWNER_EMAIL, OWNER_ID } from "../owner/owner-contract.js";

describe("shared verified owner contract", () => {
  const owner = { id: OWNER_ID, email: OWNER_EMAIL, app_metadata: { nexus_owner: true } };
  it("accepts only the approved subject, email and boolean admin claim", () => {
    expect(isApprovedOwner(owner)).toBe(true);
    expect(isApprovedOwner({ ...owner, email: OWNER_EMAIL.toUpperCase() })).toBe(true);
    for (const value of [null, [], "owner", {}, { ...owner, id: "other" },
      { ...owner, email: "other@example.com" }, { ...owner, email: " " + OWNER_EMAIL },
      { ...owner, email: undefined }, { ...owner, app_metadata: { nexus_owner: "true" } },
      { ...owner, app_metadata: {}, user_metadata: { nexus_owner: true } }]) {
      expect(isApprovedOwner(value)).toBe(false);
    }
  });
});
