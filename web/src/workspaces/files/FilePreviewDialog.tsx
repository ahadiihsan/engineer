import { RiDownloadLine } from "@remixicon/react";
import { ButtonLink } from "@/ds/Button";
import { Dialog } from "@/ds/Dialog";
import { Notice } from "@/ds/Notice";
import { RichMarkdown } from "../../components/RichMarkdown";
import type { WorkspaceFileItem } from "../../types";
import { formatBytes } from "../../utils/attachments";
import { useLoaded } from "../../utils/useLoaded";
import { readFile } from "../api";
import { isMarkdown } from "./fileKinds";

interface FilePreviewProps {
  file: WorkspaceFileItem;
  theme: "light" | "dark";
}

function TextPreview({ file, theme }: FilePreviewProps) {
  const { data, error } = useLoaded((signal) => readFile(file.url, signal));
  if (error) return <Notice tone="error">{error}</Notice>;
  if (data === null) return <p role="status" className="text-body text-ink-soft">Loading preview…</p>;
  if (isMarkdown(file)) return <RichMarkdown content={data} stripLeadingH1={false} theme={theme} />;
  return <pre className="whitespace-pre-wrap wrap-anywhere font-mono text-caption font-normal text-ink">{data}</pre>;
}

/** Shows an image or a text file without leaving the page. */
export function FilePreviewDialog({ file, theme, onClose }: Omit<FilePreviewProps, "file"> & { file: WorkspaceFileItem | null; onClose: () => void }) {
  if (!file) return null;
  return (
    <Dialog
      isOpen
      onClose={onClose}
      size="large"
      title={file.filename}
      description={`${file.relative_path} · ${formatBytes(file.size)}`}
      action={<ButtonLink size="small" icon={RiDownloadLine} href={file.url} download={file.filename} target="_blank" rel="noreferrer">Download</ButtonLink>}
    >
      {file.is_image ? (
        <img src={file.url} alt={file.filename} className="mx-auto max-h-[70vh] max-w-full rounded-control object-contain" />
      ) : (
        <TextPreview file={file} theme={theme} />
      )}
    </Dialog>
  );
}
