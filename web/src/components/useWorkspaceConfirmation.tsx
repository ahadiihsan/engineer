import { useEffect, useRef, useState } from "react";
import { AlertDialog, type AlertDialogProps } from "@/components/base/modal/modal";

type Question = Pick<AlertDialogProps, "size" | "title" | "description" | "confirmLabel" | "cancelLabel" | "icon" | "children">;

export function useWorkspaceConfirmation() {
  const [question, setQuestion] = useState<Question | null>(null);
  const answer = useRef<((accepted: boolean) => void) | null>(null);

  useEffect(() => () => answer.current?.(false), []);

  function ask(next: Question) {
    return new Promise<boolean>((resolve) => {
      answer.current = resolve;
      setQuestion(next);
    });
  }

  function finish(accepted: boolean) {
    answer.current?.(accepted);
    answer.current = null;
    setQuestion(null);
  }

  const dialog = question && (
    <AlertDialog
      {...question}
      variant="default"
      isOpen
      onConfirm={() => finish(true)}
      onOpenChange={(open) => { if (!open) finish(false); }}
    />
  );

  return { ask, dialog };
}
