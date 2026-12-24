import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { Icon, ICON_NAMES } from "../Icon";
import { STATUS_TONES, StatusDot } from "../Status";

const meta: Meta = { title: "Foundations" };
export default meta;
type Story = StoryObj;

const COLOURS = [
  { group: "Ink: text, main actions, what is selected", names: ["ink", "ink-pressed", "ink-soft", "ink-muted", "on-ink"] },
  { group: "Surfaces", names: ["ground", "surface", "hover"] },
  { group: "Lines", names: ["line", "line-strong", "line-hover"] },
  { group: "Signal: running now", names: ["signal", "signal-text", "signal-soft"] },
  { group: "Warn: needs you", names: ["warn", "warn-text", "warn-soft"] },
  { group: "OK: done", names: ["ok", "ok-text", "ok-soft"] },
  { group: "Fail: failed, or deletes something", names: ["fail", "fail-text", "fail-soft", "fail-solid", "on-fail"] },
];

const TYPE = [
  { className: "text-title", name: "title", use: "Page title" },
  { className: "text-heading", name: "heading", use: "Column or section title" },
  { className: "text-label", name: "label", use: "Buttons, card titles, navigation" },
  { className: "text-body", name: "body", use: "Reading text" },
  { className: "text-compact", name: "compact", use: "Filters and small buttons" },
  { className: "text-caption", name: "caption", use: "Status, hints, IDs" },
];

const CORNERS = [
  { className: "rounded-control", name: "control", use: "Buttons, fields, rows" },
  { className: "rounded-card", name: "card", use: "Cards, menus" },
  { className: "rounded-panel", name: "panel", use: "Columns, dialogs" },
  { className: "rounded-shell", name: "shell", use: "The page panel" },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="mb-3 text-heading">{title}</h2>
      {children}
    </section>
  );
}

export const Colour: Story = {
  render: () => (
    <>
      {COLOURS.map(({ group, names }) => (
        <Section key={group} title={group}>
          <ul className="flex flex-wrap gap-4">
            {names.map((name) => (
              <li key={name} className="w-28">
                <div className="h-14 rounded-control border border-line-strong" style={{ background: `var(--color-${name})` }} />
                <p className="mt-1.5 font-mono text-caption text-ink-soft">{name}</p>
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </>
  ),
};

export const Type: Story = {
  render: () => (
    <dl className="grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-x-6 gap-y-5">
      {TYPE.map(({ className, name, use }) => (
        <div key={name} className="contents">
          <dt className="font-mono text-caption text-ink-muted">{name}</dt>
          <dd className={className}>{use}</dd>
        </div>
      ))}
    </dl>
  ),
};

export const Corners: Story = {
  render: () => (
    <ul className="flex flex-wrap gap-6">
      {CORNERS.map(({ className, name, use }) => (
        <li key={name} className="w-40">
          <div className={`h-24 border border-line-strong bg-ground ${className}`} />
          <p className="mt-2 text-label">{name}</p>
          <p className="text-caption text-ink-muted">{use}</p>
        </li>
      ))}
    </ul>
  ),
};

export const Icons: Story = {
  render: () => (
    <>
      <Section title="Navigation">
        <ul className="flex flex-wrap gap-6">
          {ICON_NAMES.map((name) => (
            <li key={name} className="flex w-20 flex-col items-center gap-2">
              <Icon name={name} className="size-6" />
              <span className="font-mono text-caption text-ink-muted">{name}</span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="State dots">
        <ul className="flex flex-wrap gap-6">
          {STATUS_TONES.map((tone) => (
            <li key={tone} className="flex items-center gap-2 text-caption text-ink-soft">
              <StatusDot tone={tone} /> {tone}
            </li>
          ))}
        </ul>
      </Section>
    </>
  ),
};
