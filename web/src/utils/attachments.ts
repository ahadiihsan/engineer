export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      resolve(result);
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export async function uploadWorkItemAttachment(
  workspace: string,
  itemId: string,
  file: File,
): Promise<void> {
  const dataBase64 = await fileToBase64(file);
  const res = await fetch(
    `/api/work-items/${encodeURIComponent(itemId)}/attachments?workspace=${encodeURIComponent(workspace)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: file.name,
        data_base64: dataBase64,
      }),
    },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => null);
    throw new Error(err?.error || `Failed to upload ${file.name}`);
  }
}

export async function uploadWorkspaceAttachment(
  workspace: string,
  file: File,
): Promise<{ filename: string; url: string }> {
  const dataBase64 = await fileToBase64(file);
  const res = await fetch(
    `/api/workspaces/${encodeURIComponent(workspace)}/attachments`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: file.name,
        data_base64: dataBase64,
      }),
    },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => null);
    throw new Error(err?.error || `Failed to upload ${file.name}`);
  }
  return (await res.json()) as { filename: string; url: string };
}
