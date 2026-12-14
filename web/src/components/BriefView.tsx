import { RichMarkdown } from "./RichMarkdown";

interface BriefSection {
  title: string;
  body: string;
}

function stripFrontmatter(md: string): string {
  const normalized = md.replace(/\r\n/g, "\n");
  if (normalized.startsWith("---\n")) {
    const endIdx = normalized.indexOf("\n---\n", 4);
    if (endIdx !== -1) {
      return normalized.slice(endIdx + 5).trim();
    }
  }
  return normalized.trim();
}

function parseBriefSections(md: string): BriefSection[] {
  const body = stripFrontmatter(md);
  const sections: BriefSection[] = [];
  let currentTitle = "";
  let currentLines: string[] = [];

  for (const line of body.split("\n")) {
    const h1 = line.match(/^#\s+(.+)$/);
    const h2 = line.match(/^##\s+(.+)$/);
    if (h1 && sections.length === 0 && currentLines.length === 0 && !currentTitle) {
      // Skip leading H1 since modal title bar already shows ID + title
      continue;
    }
    if (h2) {
      if (currentTitle || currentLines.some((l) => l.trim().length > 0)) {
        sections.push({
          title: currentTitle || "Summary",
          body: currentLines.join("\n").trim(),
        });
      }
      currentTitle = h2[1].trim();
      currentLines = [];
      continue;
    }
    currentLines.push(line);
  }

  if (currentTitle || currentLines.some((l) => l.trim().length > 0)) {
    sections.push({
      title: currentTitle || "Summary",
      body: currentLines.join("\n").trim(),
    });
  }

  return sections;
}

function scopeKind(title: string): "in" | "out" | null {
  const t = title.toLowerCase();
  if (t.includes("out of scope") || t.includes("out-of-scope") || t.includes("non-goal")) return "out";
  if (t.includes("in scope") || t.includes("in-scope") || t === "scope") return "in";
  return null;
}

function extractBullets(body: string): string[] {
  return body
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => l.replace(/^[-*•]\s+/, "").replace(/^\d+\.\s+/, ""));
}

function isAdditionalNotesSection(title: string): boolean {
  return title.trim().toLowerCase() === "additional notes";
}

interface EvidenceLink {
  label: string;
  file: string;
}

function splitAdditionalNotes(body: string): {
  evidence: EvidenceLink[];
  notesMarkdown: string;
} {
  const evidence: EvidenceLink[] = [];
  const otherLines: string[] = [];

  for (const line of body.split("\n")) {
    const match = line
      .trim()
      .match(/^[-*•]\s+\[([^\]]+)\]\(((?:\.\/)?evidence\/[^)\s]+\.md)\)$/);
    if (match) {
      evidence.push({
        label: match[1],
        file: match[2].replace(/^\.\//, ""),
      });
    } else {
      otherLines.push(line);
    }
  }

  return {
    evidence,
    notesMarkdown: otherLines.join("\n").trim(),
  };
}

function mergeEvidence(cited: EvidenceLink[], fallbackFiles: string[]): EvidenceLink[] {
  const seen = new Set(cited.map((item) => item.file));
  const merged = [...cited];
  for (const file of fallbackFiles) {
    if (!seen.has(file)) {
      seen.add(file);
      merged.push({ label: file, file });
    }
  }
  return merged;
}

function EvidenceList({
  items,
  onSelectArtifact,
}: {
  items: EvidenceLink[];
  onSelectArtifact?: (file: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => (
        <button
          key={item.file}
          type="button"
          onClick={() => onSelectArtifact?.(item.file)}
          className="flex items-center justify-between rounded-xl border border-separator-border bg-background-primary-default px-3 py-2 text-left transition-colors cursor-pointer hover:border-accent-400"
        >
          <span className="font-mono text-caption-1-semibold text-accent-600 underline underline-offset-2">
            {item.label}
          </span>
          <span className="text-caption-1-medium text-text-secondary">
            Preview →
          </span>
        </button>
      ))}
    </div>
  );
}

export function BriefView({
  content,
  theme = "light",
  evidenceFiles = [],
  onSelectArtifact,
}: {
  content: string;
  theme?: "light" | "dark";
  evidenceFiles?: string[];
  onSelectArtifact?: (file: string) => void;
}) {
  if (!content.trim()) {
    if (evidenceFiles.length > 0) {
      return (
        <div className="brief-sections">
          <div className="rich-md-empty">
            Brief not produced yet. Start a session to generate the structured brief from the inquiry.
          </div>
          <div className="brief-section">
            <div className="brief-card-label">Additional Notes · Evidence</div>
            <EvidenceList
              items={mergeEvidence([], evidenceFiles)}
              onSelectArtifact={onSelectArtifact}
            />
          </div>
        </div>
      );
    }
    return (
      <div className="rich-md-empty">
        Brief not produced yet. Start a session to generate the structured brief from the inquiry.
      </div>
    );
  }

  const sections = parseBriefSections(content);
  const hasAdditionalNotes = sections.some((sec) => isAdditionalNotesSection(sec.title));

  return (
    <div className="brief-sections">
      {sections.map((sec, idx) => {
        const kind = scopeKind(sec.title);
        const additionalNotes = isAdditionalNotesSection(sec.title);
        const split = additionalNotes ? splitAdditionalNotes(sec.body) : null;
        const mergedEvidence = split ? mergeEvidence(split.evidence, evidenceFiles) : [];

        return (
          <div
            key={idx}
            className={`brief-section ${kind === "in" ? "scope-in" : kind === "out" ? "scope-out" : ""}`}
          >
            <div className="brief-card-label">{sec.title}</div>
            {kind ? (
              <ul className="brief-scope-list">
                {extractBullets(sec.body).map((item, i) => (
                  <li key={i}>
                    <span className={`scope-marker ${kind}`} aria-hidden="true">
                      {kind === "in" ? "✓" : "×"}
                    </span>
                    <RichMarkdown content={item} theme={theme} stripLeadingH1={false} onSelectArtifact={onSelectArtifact} />
                  </li>
                ))}
              </ul>
            ) : split ? (
              <div className="flex flex-col gap-3">
                {mergedEvidence.length > 0 && (
                  <EvidenceList items={mergedEvidence} onSelectArtifact={onSelectArtifact} />
                )}
                {split.notesMarkdown && (
                  <RichMarkdown
                    content={split.notesMarkdown}
                    theme={theme}
                    stripLeadingH1={false}
                    onSelectArtifact={onSelectArtifact}
                  />
                )}
              </div>
            ) : (
              <RichMarkdown content={sec.body} theme={theme} stripLeadingH1={false} onSelectArtifact={onSelectArtifact} />
            )}
          </div>
        );
      })}
      {!hasAdditionalNotes && evidenceFiles.length > 0 && (
        <div className="brief-section">
          <div className="brief-card-label">Additional Notes</div>
          <EvidenceList
            items={mergeEvidence([], evidenceFiles)}
            onSelectArtifact={onSelectArtifact}
          />
        </div>
      )}
    </div>
  );
}
