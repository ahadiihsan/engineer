import {
  RiFileCodeLine,
  RiFileCopy2Line,
  RiFileList3Line,
  RiFileTextLine,
  RiFolderLine,
  RiGithubLine,
  RiImageLine,
  RiMusic2Line,
  RiTableLine,
  RiVideoLine,
} from "@remixicon/react";
import type { ComponentType } from "react";
import type { MentionFileItem } from "../types";

export type MentionKind = "file" | "dir" | "gh-issue";

export type Segment =
  | { type: "text"; text: string }
  | { type: "mention"; kind: MentionKind; target: string; path: string };

export function mentionToToken(seg: Extract<Segment, { type: "mention" }>): string {
  return `@${seg.kind}:${seg.target}/${seg.path}`;
}

export function mentionToken(item: MentionFileItem): string {
  return item.path
    ? `@${item.kind}:${item.target}/${item.path}`
    : `@${item.kind}:${item.target}`;
}

const MENTION_RE = /@(?:file|dir|gh-issue):[^\s]+/g;
const TRAILING_PUNCT_RE = /[.,;:!?)\]}]+$/;

function parseToken(token: string): Extract<Segment, { type: "mention" }> | null {
  const kindMatch = token.match(/^@(file|dir|gh-issue):/);
  if (!kindMatch) return null;
  const kind = kindMatch[1] as MentionKind;
  const rest = token.slice(kindMatch[0].length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const target = rest.slice(0, slash);
  const path = rest.slice(slash + 1);
  if (!target || !path) return null;
  if (kind === "gh-issue" && !/^[^/#\s]+#[1-9]\d*$/.test(path)) return null;
  return { type: "mention", kind, target, path };
}

/** Splits message text into text/mention segments. Tokens are `@file:<target>/<path>`, `@dir:<target>/<path>`, and `@gh-issue:<owner>/<repo>#<number>`; trailing prose punctuation stays in the following text. */
export function parseMentions(text: string): Segment[] {
  const segments: Segment[] = [];
  let last = 0;
  for (const match of text.matchAll(MENTION_RE)) {
    const start = match.index;
    const raw = match[0];
    const punct = raw.match(TRAILING_PUNCT_RE)?.[0] ?? "";
    const token = punct ? raw.slice(0, -punct.length) : raw;
    const seg = parseToken(token);
    if (!seg) continue;
    // Token must start at a word boundary (start of string or after whitespace),
    // mirroring the server-side expansion rule.
    if (start > 0 && !/\s/.test(text[start - 1])) continue;
    if (start > last) {
      segments.push({ type: "text", text: text.slice(last, start) });
    }
    segments.push(seg);
    last = start + token.length;
  }
  if (last < text.length) {
    segments.push({ type: "text", text: text.slice(last) });
  }
  return segments.length > 0 ? segments : [{ type: "text", text }];
}

export function serializeMentions(segments: Segment[]): string {
  return segments
    .map((seg) => (seg.type === "text" ? seg.text : mentionToToken(seg)))
    .join("");
}

export function mentionIcon(mention: { kind: MentionKind; path: string }): ComponentType<{ className?: string }> {
  if (mention.kind === "gh-issue") return RiGithubLine;
  if (mention.kind === "dir") return RiFolderLine;
  const ext = mention.path.split(".").pop()?.toLowerCase() ?? "";
  if (["csv", "xls", "xlsx", "tsv"].includes(ext)) return RiTableLine;
  if (
    ["json", "ts", "tsx", "js", "jsx", "rs", "py", "go", "java", "c", "h", "cpp", "hpp", "cs", "rb", "php", "html", "css", "scss", "sh", "yml", "yaml", "toml"].includes(ext)
  )
    return RiFileCodeLine;
  if (["mp4", "mov", "webm", "avi", "mkv"].includes(ext)) return RiVideoLine;
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "avif"].includes(ext))
    return RiImageLine;
  if (["mp3", "wav", "ogg", "flac", "m4a"].includes(ext)) return RiMusic2Line;
  if (["pdf", "md", "txt", "doc", "docx", "log", "rtf"].includes(ext)) return RiFileTextLine;
  if (["lock"].includes(ext)) return RiFileList3Line;
  return RiFileCopy2Line;
}

/** Stored text token for a mention, used as the chip tooltip. */
export function mentionLabel(seg: Extract<Segment, { type: "mention" }>): string {
  return `@${seg.kind}:${seg.target}/${seg.path}`;
}
