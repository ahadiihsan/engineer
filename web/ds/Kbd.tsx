export function Kbd({ children }: { children: string }) {
  return (
    <kbd className="inline-flex shrink-0 rounded-md border border-line-strong border-b-2 bg-surface px-1.5 font-sans text-caption text-ink-soft">
      {children}
    </kbd>
  );
}
