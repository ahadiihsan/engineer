import { RiArrowDownSLine, RiCodeSSlashLine, RiEditLine, RiEyeLine, RiFileTextLine, RiRefreshLine } from "@remixicon/react";
import { useThemeMode } from "@/src/utils/theme";
import { MarkdownEditor } from "../../../components/MarkdownEditor";
import { RichMarkdown } from "../../../components/RichMarkdown";
import { ErrorNotice } from "../../fields";
import { Button } from "@/ds/Button";
import { ButtonGroup, GroupButton } from "@/ds/ButtonGroup";
import { Spinner } from "@/ds/Spinner";
import { cx } from "@/ds/cx";
import type { AgentActivity } from "../agentActivity";
import { emptyHint } from "./access";
import { OpenAgentButton } from "./StepButtons";
import type { Step } from "./useStep";
import type { StepDocument, StepDocuments } from "./useStepDocuments";

interface DocumentCardProps {
  step: Step;
  documents: StepDocuments;
  document: StepDocument;
  activity?: AgentActivity;
  onOpenAgent?: () => void;
}

export function DocumentCard(props: DocumentCardProps) {
  const { documents, document } = props;
  const { path, exists, isOpen } = document;
  return (
    <section className="flex flex-col overflow-hidden rounded-card border border-line bg-surface">
      <div
        className={cx(
          "flex flex-wrap items-center justify-between gap-2 bg-ground/40 px-3 py-2",
          isOpen && "border-b border-line",
        )}
      >
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => documents.toggle(path)}
          className="group/art flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-0.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ink"
        >
          <RiArrowDownSLine
            aria-hidden
            className={cx(
              "size-4 shrink-0 text-ink-soft transition-[transform,color] duration-150 group-hover/art:text-ink",
              !isOpen && "-rotate-90",
            )}
          />
          <RiFileTextLine aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
          <span className="truncate text-caption font-semibold text-ink">{path}</span>
          {!exists && <span className="shrink-0 text-micro font-normal text-ink-soft">(empty)</span>}
        </button>

        {isOpen && (
          <div className="flex shrink-0 items-center gap-2">
            <ButtonGroup>
              <GroupButton
                isSelected={document.mode === "preview"}
                icon={RiEyeLine}
                label={`Preview ${path}`}
                onPress={() => documents.preview(path)}
              />
              <GroupButton
                isSelected={document.mode === "raw"}
                icon={RiCodeSSlashLine}
                label={`Raw Markdown ${path}`}
                onPress={() => documents.showRaw(path)}
              />
            </ButtonGroup>
            {documents.editRoute && <EditActions {...props} />}
          </div>
        )}
      </div>
      {isOpen && <DocumentBody {...props} />}
    </section>
  );
}

function EditActions({ step, documents, document }: DocumentCardProps) {
  const { path, text } = document;
  const { busy } = step.action;
  const isProposal = documents.editRoute === "propose";
  if (document.isEditing) {
    return (
      <div className="flex shrink-0 items-center gap-1.5">
        <Button size="small" variant="secondary" isDisabled={busy} onPress={() => documents.cancel(path)}>Cancel</Button>
        <Button variant="primary" size="small" isDisabled={busy} onPress={() => void documents.save(path, text)}>
          {isProposal ? "Check parity" : "Save"}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Button
        size="small"
        variant="secondary"
        icon={RiEditLine}
        isDisabled={busy || document.isLoading || Boolean(document.error)}
        onPress={() => void documents.edit(path, text)}
      >
        {documents.editRoute === "reopen"
          ? "Reopen & edit"
          : isProposal
            ? "Edit (parity check)"
            : document.exists ? "Edit" : "Write"}
      </Button>
    </div>
  );
}

function DocumentBody({ step, documents, document, activity, onOpenAgent }: DocumentCardProps) {
  const theme = useThemeMode();
  const { path, text, error } = document;
  if (document.isEditing) {
    return (
      <div className="bg-surface">
        <MarkdownEditor
          value={document.draft}
          onChange={(next) => documents.write(path, next)}
          theme={theme}
          placeholder={`Write ${path} in Markdown…`}
        />
      </div>
    );
  }
  if (document.isLoading) {
    return <div className="grid place-items-center py-10"><Spinner size="small" label={`Loading ${path}`} /></div>;
  }
  if (error) {
    return (
      <div className="flex flex-col items-start gap-3 p-5">
        <ErrorNotice message={`Could not load ${path}: ${error}`} />
        <Button
          size="small"
          variant="secondary"
          icon={RiRefreshLine}
          isDisabled={step.action.busy}
          onPress={() => void step.action.reload()}
        >
          Try again
        </Button>
      </div>
    );
  }
  if (!document.exists || !text.trim()) return <EmptyDocument step={step} activity={activity} onOpenAgent={onOpenAgent} />;
  if (document.mode === "raw") {
    return (
      <pre className="overflow-x-auto whitespace-pre-wrap bg-ground/25 p-5 font-mono text-compact font-normal text-ink">
        {text}
      </pre>
    );
  }
  return <article className="p-5 sm:p-6"><RichMarkdown content={text} theme={theme} /></article>;
}

function EmptyDocument({ step, activity, onOpenAgent }: Pick<DocumentCardProps, "step" | "activity" | "onOpenAgent">) {
  const { description } = step.node;
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
      <RiFileTextLine aria-hidden className="size-5 text-ink-soft" />
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-compact text-ink">{step.isStartable ? "Ready to start" : "Nothing written yet"}</p>
        {description && <p className="text-caption font-normal text-pretty text-ink-soft">{description}</p>}
        <p className="text-caption font-normal text-pretty text-ink-soft">
          {emptyHint(step.node, { isStartable: step.isStartable, activity })}
        </p>
      </div>
      <OpenAgentButton step={step} onOpenAgent={onOpenAgent} />
    </div>
  );
}
