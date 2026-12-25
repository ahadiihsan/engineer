/** Navigation icons, drawn as 1.75px outlines on a 24px grid. Other icons come from Remix Icon. */
const ICONS = {
  dashboard: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  workspaces: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  chat: "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M8 9h8 M8 12.5h5",
  board: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M8 8v8 M12 8v5 M16 8v7",
  settings:
    "M10 3h4l.6 2.4 1.9 1.1 2.4-.7 2 3.4-1.8 1.7v2.2l1.8 1.7-2 3.4-2.4-.7-1.9 1.1L14 21h-4l-.6-2.4-1.9-1.1-2.4.7-2-3.4 1.8-1.7v-2.2L3.1 9.2l2-3.4 2.4.7 1.9-1.1z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  icm: "M3 3h6v6H3z M15 3h6v6h-6z M9 15h6v6H9z M9 6h6 M6 9v5a4 4 0 0 0 3 4 M18 9v5a4 4 0 0 1-3 4",
  sidebar: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M9 4v16",
} as const;

export type IconName = keyof typeof ICONS;
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

export function Icon({ name, className = "size-4.5 shrink-0" }: { name: IconName; className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}
