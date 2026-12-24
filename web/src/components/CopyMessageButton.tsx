import { useEffect, useRef, useState } from "react";
import { RiCheckLine, RiErrorWarningLine, RiFileCopyLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import type { ChatCitation } from "../types";
import { stripCitationMarkers } from "../utils/chatCopy";

const STATES = {
  idle: { icon: RiFileCopyLine, label: "Copy" },
  copied: { icon: RiCheckLine, label: "Copied" },
  failed: { icon: RiErrorWarningLine, label: "Copy failed" },
};

export function CopyMessageButton({ text, citations }: { text: string; citations?: ChatCitation[] }) {
  const [state, setState] = useState<keyof typeof STATES>("idle");
  const resetTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(resetTimer.current), []);

  const copy = async () => {
    let next: keyof typeof STATES = "copied";
    try {
      await navigator.clipboard.writeText(stripCitationMarkers(text, citations));
    } catch {
      next = "failed";
    }
    setState(next);
    window.clearTimeout(resetTimer.current);
    resetTimer.current = window.setTimeout(() => setState("idle"), 1800);
  };

  const { icon, label } = STATES[state];
  return (
    <Button
      variant="ghost"
      size="xs"
      leadingIcon={icon}
      title="Copy message"
      className="-ms-2 self-start bg-transparent text-text-tertiary hover:bg-background-secondary-hover hover:text-text-primary"
      onClick={() => void copy()}
    >
      <span aria-live="polite">{label}</span>
    </Button>
  );
}
