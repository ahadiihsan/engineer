export function agentLabel(runner: string): string {
  switch (runner) {
    case "codex":
      return "Codex";
    case "claude":
      return "Claude";
    case "agy":
      return "Antigravity";
    case "opencode":
      return "OpenCode";
    case "deepseek":
      return "DeepSeek";
    case "commandcode":
      return "Command Code";
    case "shell":
      return "Shell";
    default:
      return runner;
  }
}

export function AgentIcon({
  runner,
  size = 15,
}: {
  runner: string;
  size?: number;
}) {
  const mark =
    runner === "codex" ? "codex-color" :
    runner === "claude" ? "claude-color" :
    runner === "agy" ? "antigravity-color" :
    runner === "opencode" ? "opencode-color" :
    runner === "deepseek" ? "deepseek-color" :
    runner === "commandcode" ? "commandcode" :
    null;

  if (mark) {
    return (
      <img src={`/agents/${mark}.svg`} alt="" width={size} height={size} className="shrink-0" />
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className="agent-svg-icon">
      <rect x="2" y="2.8" width="12" height="10.4" rx="2" stroke="currentColor" strokeWidth="1.35" />
      <path d="M4.8 6.3L6.8 8L4.8 9.7M8 9.7H11" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
