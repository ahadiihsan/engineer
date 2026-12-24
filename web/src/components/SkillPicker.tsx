import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { RiBox3Line } from "@remixicon/react";

export type Skill = { name: string; description: string; source?: string; alias?: string };
export const ChatSkills = createContext<Skill[]>([]);

export function skillTitle(name: string) {
  return name
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function SkillPicker({
  draft,
  session,
  runner,
  onPick,
  children,
}: {
  draft: string;
  session?: string;
  runner?: string;
  onPick: (command: string) => void;
  children: ReactNode;
}) {
  const plugins = useContext(ChatSkills);
  const [discovered, setDiscovered] = useState<Skill[]>([]);
  const skills = [...plugins, ...discovered];
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [index, setIndex] = useState(0);
  const selected = useRef<HTMLButtonElement>(null);
  const open = focused && !dismissed && /^\$[\w.:-]*$/.test(draft);
  useEffect(() => {
    setDiscovered([]);
    if (!open || !session) return;
    const controller = new AbortController();
    void fetch("/api/chat/skills?" + session, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : []))
      .then((rows) => {
        if (!controller.signal.aborted && Array.isArray(rows))
          setDiscovered(rows.filter((s: Skill) => s.source !== "Plugin"));
      })
      .catch(() => {
        /* Plugin skills remain available while the session reconnects. */
      });
    return () => controller.abort();
  }, [open, session, runner, plugins]);
  const query = draft.slice(1).toLowerCase();
  const matches = open
    ? skills.filter((s) => s.name.toLowerCase().includes(query) || s.alias?.toLowerCase().includes(query))
    : [];
  const pick = (s: Skill) => onPick("$" + (s.alias ?? s.name) + " ");
  const active = Math.min(index, matches.length - 1);
  useEffect(() => {
    setIndex(0);
    setDismissed(false);
  }, [draft]);
  useEffect(() => {
    selected.current?.scrollIntoView?.({ block: "nearest" });
  }, [active]);
  return (
    <div
      className="relative"
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
      onKeyDownCapture={(e) => {
        if (!matches.length || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
          return;
        if (e.key === "Escape") setDismissed(true);
        else if (e.key === "ArrowDown") setIndex((active + 1) % matches.length);
        else if (e.key === "ArrowUp") setIndex((active + matches.length - 1) % matches.length);
        else if (e.key === "Enter" || e.key === "Tab") pick(matches[active]);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {children}
      {matches.length > 0 && (
        <div
          role="listbox"
          aria-label="Skills"
          className="absolute inset-x-0 bottom-full z-30 mb-3 max-h-64 overflow-y-auto rounded-2xl border border-separator-border bg-background-primary-default p-1.5 shadow-lg"
        >
          <div className="px-3 py-1.5 text-caption-1-medium text-text-secondary">Skills</div>
          {matches.map((s, i) => (
            <button
              type="button"
              role="option"
              aria-selected={active === i}
              key={s.alias ?? s.name}
              ref={active === i ? selected : null}
              tabIndex={-1}
              className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-background-secondary-default aria-selected:bg-background-secondary-default"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(s)}
            >
              <RiBox3Line aria-hidden className="size-5 shrink-0 text-violet-500" />
              <span className="min-w-0">
                <span className="block text-body-medium text-text-primary">${s.alias ?? s.name}</span>
                <span className="block truncate text-caption-1-regular text-text-secondary">
                  {s.description}
                </span>
              </span>
              <span className="ml-auto shrink-0 text-caption-1-regular text-text-tertiary">
                {s.source ?? "Plugin"}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
