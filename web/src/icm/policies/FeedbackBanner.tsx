import { RiCheckboxCircleLine, RiCloseLine, RiErrorWarningLine } from "@remixicon/react";
import { IconButton } from "@/ds/Button";
import { cx } from "@/ds/cx";

export interface Feedback {
  tone: "success" | "error";
  message: string;
}

export function FeedbackBanner({
  feedback,
  onDismiss,
}: {
  feedback: Feedback;
  onDismiss: () => void;
}) {
  const isError = feedback.tone === "error";
  return (
    <div
      role={isError ? "alert" : "status"}
      className={cx(
        "flex items-center justify-between gap-3 rounded-card border px-3.5 py-2.5 text-compact font-normal",
        isError
          ? "border-fail bg-fail/8 text-fail"
          : "border-line bg-ink/6 text-ink",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {isError ? (
          <RiErrorWarningLine className="size-4 shrink-0" aria-hidden />
        ) : (
          <RiCheckboxCircleLine className="size-4 shrink-0" aria-hidden />
        )}
        <span className="min-w-0 break-words">{feedback.message}</span>
      </div>
      <IconButton
        variant="quiet"
        size="tiny"
        icon={RiCloseLine}
        label="Dismiss message"
        onPress={onDismiss}
      />
    </div>
  );
}
