/** The last part of a path, on any system. */
export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1)?.trim() ?? "";
