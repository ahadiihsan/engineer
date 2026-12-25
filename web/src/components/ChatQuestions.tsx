import { useState } from "react";
import { RiCheckLine } from "@remixicon/react";
import type { ChatQuestion } from "../types";
import { Button } from "@/ds/Button";
import { TextField } from "@/ds/TextField";

export function ChatQuestions({
  questions,
  disabled,
  onReply,
}: {
  questions: ChatQuestion[];
  disabled: boolean;
  onReply: (text: string) => void;
}) {
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [typed, setTyped] = useState<Record<number, boolean>>({});
  const [submitted, setSubmitted] = useState(false);
  const ready = questions.every((_, i) => answers[i]?.trim());
  return (
    <form
      className="flex min-w-0 flex-col gap-3 rounded-panel border border-line-strong bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || !ready || submitted) return;
        const message = questions
          .map((q, i) => (questions.length === 1 ? answers[i].trim() : q.title + " — " + answers[i].trim()))
          .join("\n");
        setSubmitted(true);
        onReply(message);
      }}
    >
      {questions.map((question, i) => {
        const answer = answers[i] ?? "";
        const choose = (value: string, custom = false) => {
          setTyped((prev) => ({ ...prev, [i]: custom }));
          setAnswers((prev) => ({ ...prev, [i]: value }));
        };
        return (
          <fieldset key={i} disabled={submitted} className="min-w-0">
            <legend className="mb-2 text-label text-ink wrap-anywhere">
              {question.title}
            </legend>
            {question.options.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {question.options.map((option) => (
                  <Button
                    key={option}
                    type="button"
                    size="small"
                    variant={answer === option ? "primary" : "secondary"}
                    aria-pressed={answer === option}
                    onPress={() => choose(option)}
                  >
                    {option}
                  </Button>
                ))}
              </div>
            )}
            <TextField
              aria-label={question.title}
              placeholder={question.options.length ? "Or type your own answer" : "Type your answer"}
              value={typed[i] ? answer : ""}
              onChange={(value) => choose(value, true)}
            />
          </fieldset>
        );
      })}
      <div className="flex justify-end">
        <Button
          type="submit"
          variant="primary"
          size="small"
          icon={RiCheckLine}
          isDisabled={disabled || !ready || submitted}
        >
          {submitted ? "Sending…" : "Submit answer"}
        </Button>
      </div>
    </form>
  );
}
