import { RiArrowRightSLine, RiCheckLine, RiShieldCheckLine } from "@remixicon/react";
import { useId, useState } from "react";
import { Button } from "@/ds/Button";
import type { PendingApproval } from "../types";
import { permissionText, showHidden } from "./permissionText";

const SHORT_LINES = 10;
const SHORT_LENGTH = 800;

/** Runs as it is, so all of it is shown, however long it is. */
function CodeFact({ text }: { text: string }) {
  return <li className="whitespace-pre-wrap wrap-anywhere font-mono text-micro">{showHidden(text)}</li>;
}

/** A text to read. A long one is shortened, and says so. */
function TextFact({ text }: { text: string }) {
  const [isWhole, setWhole] = useState(false);
  const lines = text.split("\n");
  const start = lines.slice(0, SHORT_LINES).join("\n").slice(0, SHORT_LENGTH);
  const isShortened = !isWhole && start.length < text.length;
  return (
    <li className="flex flex-col items-start gap-1.5 text-caption font-normal">
      <span className="whitespace-pre-wrap wrap-anywhere">{isShortened ? `${start.trimEnd()} …` : text}</span>
      {isShortened && (
        <Button variant="secondary" size="tiny" onPress={() => setWhole(true)}>
          {lines.length > SHORT_LINES ? `Show all ${lines.length} lines` : "Show all"}
        </Button>
      )}
    </li>
  );
}

function ExactRequest({ tool, input }: { tool: string; input: unknown }) {
  return (
    <details className="group text-caption font-normal text-ink-soft">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ink [&::-webkit-details-marker]:hidden">
        <RiArrowRightSLine aria-hidden className="size-3.5 transition-transform duration-150 group-open:rotate-90 rtl:-scale-x-100" />
        Exact request
      </summary>
      <div dir="ltr" className="mt-1.5 flex max-h-64 flex-col gap-1 overflow-y-auto rounded-control bg-surface/80 px-3 py-2 font-mono text-micro text-ink">
        <span className="wrap-anywhere">{showHidden(tool)}</span>
        <pre className="whitespace-pre-wrap wrap-anywhere">{showHidden(JSON.stringify(input, null, 2) ?? "")}</pre>
      </div>
    </details>
  );
}

interface PermissionCardProps {
  approval: PendingApproval;
  /** Which agent asks: only some of them name the tool that really runs. */
  runner?: string;
  onAnswer: (requestId: string, decision: "allow_once" | "deny") => void;
}

/** The agent stands still until this is answered. */
export function PermissionCard({ approval, runner, onAnswer }: PermissionCardProps) {
  const titleId = useId();
  const { title, facts, isCode, tool } = permissionText(approval, runner);
  const Fact = isCode ? CodeFact : TextFact;
  return (
    <div role="group" aria-labelledby={titleId} className="flex flex-col gap-2.5 rounded-panel border border-line bg-ink/6 p-3.5">
      <div className="flex items-start gap-2">
        <RiShieldCheckLine aria-hidden className="mt-px size-4 shrink-0 text-ink" />
        <div className="flex min-w-0 flex-col">
          <span id={titleId} className="wrap-anywhere text-compact font-semibold text-ink">{showHidden(title)}</span>
          <span className="text-caption font-normal text-ink-soft">The agent waits for your permission.</span>
        </div>
      </div>
      {facts.length > 0 && (
        <ul dir={isCode ? "ltr" : undefined} className="flex flex-col gap-2 rounded-control bg-surface/80 px-3 py-2 text-ink">
          {facts.map((fact, index) => <Fact key={index} text={fact} />)}
        </ul>
      )}
      <ExactRequest tool={tool} input={approval.input} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" size="small" onPress={() => onAnswer(approval.request_id, "deny")}>Deny</Button>
        <Button variant="primary" size="small" icon={RiCheckLine} onPress={() => onAnswer(approval.request_id, "allow_once")}>
          Allow once
        </Button>
      </div>
    </div>
  );
}
