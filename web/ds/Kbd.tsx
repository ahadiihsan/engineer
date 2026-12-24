export function Kbd({ children }: { children: string }) {
  return (
    <kbd className="inline-flex shrink-0 rounded-md border border-line bg-surface px-1.5 font-sans text-caption text-ink-muted">
      {children}
    </kbd>
  );
}
