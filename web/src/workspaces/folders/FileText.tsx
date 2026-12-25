import { useEffect, useMemo, useRef } from "react";
import { cx } from "@/ds/cx";
import { RichMarkdown } from "../../components/RichMarkdown";
import type { DirectoryFilePreview } from "../../types";
import { highlightCodeLines } from "../../utils/highlight";

interface FileTextProps {
  file: DirectoryFilePreview;
  /** The line to point out. */
  line?: number;
  theme: "light" | "dark";
}

function CodeLines({ file, line }: Omit<FileTextProps, "theme">) {
  // The highlighter escapes the text of the file, so its output is safe to insert.
  const lines = useMemo(() => highlightCodeLines(file.content, file.filename), [file]);
  const marked = useRef<HTMLDivElement>(null);
  useEffect(() => marked.current?.scrollIntoView({ block: "center" }), [file, line]);
  return (
    <div dir="ltr" className="code-hljs overflow-x-auto font-mono text-caption leading-5 font-normal text-ink">
      {lines.map((html, index) => {
        const number = index + 1;
        const isMarked = number === line;
        return (
          <div key={number} ref={isMarked ? marked : undefined} aria-current={isMarked || undefined} className={cx("flex min-w-fit gap-3 px-1.5", isMarked && "bg-ink/10")}>
            <span aria-hidden className="w-10 shrink-0 select-none text-end tabular-nums text-ink-soft">{number}</span>
            <span className="whitespace-pre" dangerouslySetInnerHTML={{ __html: html || " " }} />
          </div>
        );
      })}
    </div>
  );
}

/** The text of a file: Markdown as a page, everything else as numbered lines. */
export function FileText({ file, line, theme }: FileTextProps) {
  const isPage = /\.(md|markdown)$/i.test(file.filename) && !line;
  return (
    <>
      {isPage ? <RichMarkdown content={file.content} stripLeadingH1={false} theme={theme} /> : <CodeLines file={file} line={line} />}
      {file.truncated && <p className="mt-3 text-caption text-ink-soft">Only the first 256 KB are shown.</p>}
    </>
  );
}
