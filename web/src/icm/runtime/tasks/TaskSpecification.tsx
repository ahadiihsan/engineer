import { useEffect, useState } from "react";
import { RiEditLine } from "@remixicon/react";
import { useThemeMode } from "@/src/utils/theme";
import { RichMarkdown } from "../../../components/RichMarkdown";
import type { ManagedTask } from "../../types";
import { Button } from "@/ds/Button";
import { TextField } from "@/ds/TextField";
import type { TaskView } from "./taskModel";
import type { TaskPatch } from "./taskPatch";

/** The title and description being edited. Follows the task while closed, and closes when it locks. */
export function useSpecDraft(task: ManagedTask, locked: boolean) {
  const savedTitle = task.meta.title;
  const savedBody = task.body;
  const [isEditing, setEditing] = useState(false);
  const [title, setTitle] = useState(savedTitle);
  const [body, setBody] = useState(savedBody);

  useEffect(() => {
    if (isEditing) return;
    setTitle(savedTitle);
    setBody(savedBody);
  }, [savedTitle, savedBody, isEditing]);

  useEffect(() => {
    if (locked && isEditing) setEditing(false);
  }, [locked, isEditing]);

  return { isEditing, title, body, setTitle, setBody, open: () => setEditing(true), close: () => setEditing(false) };
}

export function TaskSpecification({ view, draft, busy, patch }: {
  view: TaskView;
  draft: ReturnType<typeof useSpecDraft>;
  busy: boolean;
  patch: TaskPatch;
}) {
  const { task } = view;
  const theme = useThemeMode();
  return (
    <section className="flex flex-col gap-3 border-t border-line px-4 py-3.5 sm:px-6">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-caption font-semibold uppercase tracking-wide text-ink-soft">
          Specification
        </h4>
        {!view.locked && !draft.isEditing && (
          <Button
            variant="secondary"
            size="small"
            icon={RiEditLine}
            isDisabled={busy}
            onPress={draft.open}
          >
            Edit
          </Button>
        )}
      </div>

      {draft.isEditing ? (
        <div className="flex flex-col gap-3">
          <TextField
            label="Title"
            size="small"
            value={draft.title}
            isDisabled={busy}
            onChange={draft.setTitle}
          />
          <TextField
            label="Description (Markdown)"
            size="small"
            rows={8}
            value={draft.body}
            isDisabled={busy}
            onChange={draft.setBody}
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              size="small"
              isDisabled={busy}
              onPress={draft.close}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="small"
              isDisabled={busy || !draft.title.trim()}
              onPress={async () => {
                if (await patch({ title: draft.title.trim(), body: draft.body })) draft.close();
              }}
            >
              Save
            </Button>
          </div>
        </div>
      ) : task.body.trim() ? (
        <RichMarkdown content={task.body} theme={theme} />
      ) : (
        <p className="text-compact font-normal text-ink-soft">No task description provided.</p>
      )}
    </section>
  );
}
