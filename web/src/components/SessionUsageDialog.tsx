import { useEffect, useState } from "react";
import { RiInformationLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Popover, PopoverHeader, PopoverTrigger } from "@/components/base/popover/popover";

interface SessionUsage {
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  cost_usd: number;
  is_estimated: boolean;
  tokens_are_estimated: boolean;
}

const tokens = new Intl.NumberFormat();
const dollars = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});

function UsageDetails({ url, activeTurn }: { url: string; activeTurn: boolean }) {
  const [usage, setUsage] = useState<SessionUsage | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    void fetch(url, { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load session usage");
        return (await response.json()) as SessionUsage;
      })
      .then((data) => {
        if (request.signal.aborted) return;
        setUsage(data);
        setFailed(false);
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => request.abort();
  }, [url, activeTurn]);

  if (failed) return <p role="alert">Couldn’t load session usage.</p>;
  if (!usage) return <p role="status">Loading session usage…</p>;
  if (!usage.total_tokens && !usage.cost_usd) return <p>No usage recorded for this session yet.</p>;

  const rows = [
    ["Total tokens (including cache)", tokens.format(usage.total_tokens)],
    ["Fresh input tokens", tokens.format(usage.input_tokens)],
    ["Cache read tokens", tokens.format(usage.cache_read_tokens)],
    ["Cache write tokens", tokens.format(usage.cache_write_tokens)],
    ["Output tokens (including reasoning)", tokens.format(usage.output_tokens + usage.reasoning_tokens)],
    ["Reasoning tokens", tokens.format(usage.reasoning_tokens)],
    [usage.is_estimated ? "Estimated cost (USD)" : "Reported cost (USD)", dollars.format(usage.cost_usd)],
    ["Last recorded model", usage.model ?? "Unavailable"],
  ];

  return (
    <>
      {usage.tokens_are_estimated && (
        <p className="mb-3 text-caption-1-regular text-text-secondary">
          Token counts are estimated from the session transcript.
        </p>
      )}
      <dl className="flex flex-col gap-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-text-secondary">{label}</dt>
            <dd className="min-w-0 break-words text-end tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

export function SessionUsageDialog({ url, activeTurn }: { url: string; activeTurn: boolean }) {
  return (
    <PopoverTrigger>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        iconOnly
        leadingIcon={RiInformationLine}
        aria-label="Session usage"
        title="Session usage"
      />
      <Popover placement="top end" className="p-2" dialogClassName="text-caption-1-regular text-text-primary">
        <PopoverHeader title="Session usage" />
        <UsageDetails url={url} activeTurn={activeTurn} />
      </Popover>
    </PopoverTrigger>
  );
}
