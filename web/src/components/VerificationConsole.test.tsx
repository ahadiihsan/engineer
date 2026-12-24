import { describe, expect, it } from "vitest";
import { verificationResult } from "./VerificationConsole";

const finished = { type: "finished", exitCode: null, unchecked: [] as string[] } as const;

describe("verificationResult", () => {
  it("does not call a check without a command passed", () => {
    const result = verificationResult({ ...finished, outcome: "no_command", unchecked: ["app"] });
    expect(result).toEqual({ status: "skipped", message: "Not run · no verification command configured" });
  });

  it("names repositories that were not checked", () => {
    const result = verificationResult({ ...finished, outcome: "passed", unchecked: ["docs"] });
    expect(result).toEqual({ status: "passed", message: "Passed · not checked: docs" });
  });

  it("shows how a failed command ended", () => {
    const failed = { ...finished, outcome: "failed" } as const;
    expect(verificationResult({ ...failed, exitCode: 3 })).toEqual({ status: "failed", message: "Failed · exit 3" });
    expect(verificationResult(failed).message).toBe("Failed");
  });
});
