import type { ConditionExpr, EdgeDef } from "../../types";

/** A saved condition in a few words, for a row in a list. */
export function summarizeCondition(expr: ConditionExpr | null | undefined, isDefault: boolean, kind: EdgeDef["kind"]): string {
  if (kind === "revision") return "Revision rewind target";
  if (isDefault) return "Fallback when no other branch matches";
  if (!expr || expr.type === "always") return "Always runs";
  switch (expr.type) {
    case "compare": {
      if (expr.op === "exists") return `${expr.field} exists`;
      if (expr.op === "not_exists") return `${expr.field} missing`;
      const val = typeof expr.value === "string" ? `"${expr.value}"` : JSON.stringify(expr.value);
      return `${expr.field} ${expr.op} ${val ?? ""}`.trim();
    }
    case "artifact_exists":
      return `Artifact: ${expr.path}`;
    case "all":
      return `All of ${expr.conditions.length} rules`;
    case "any":
      return `Any of ${expr.conditions.length} rules`;
    case "not":
      return `Not (${summarizeCondition(expr.condition, false, "forward")})`;
  }
}
