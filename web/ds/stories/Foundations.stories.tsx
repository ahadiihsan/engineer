import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { Icon, ICON_NAMES } from "../Icon";
import { STATES, StatusMark } from "../Status";

const meta: Meta = { title: "Foundations" };
export default meta;
type Story = StoryObj;

const COLOURS = [
  { name: "ink", use: "Text, main actions, what is selected" },
  { name: "ink-soft", use: "Secondary text and icons" },
  { name: "surface", use: "Panels, cards, text on ink" },
  { name: "ground", use: "The page behind them" },
  { name: "line", use: "Dividers and card edges" },
  { name: "line-strong", use: "Edges of buttons and fields" },
  { name: "accent", use: "What needs you" },
  { name: "fail", use: "Failed, or deletes something" },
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
    <ul className="grid max-w-3xl grid-cols-2 gap-6 sm:grid-cols-4">
      {COLOURS.map(({ name, use }) => (
        <li key={name}>
          <div className="h-20 rounded-control border border-line-strong" style={{ background: `var(--color-${name})` }} />
          <p className="mt-2 text-label">{name}</p>
          <p className="text-caption text-ink-soft">{use}</p>
        </li>
      ))}
    </ul>
  ),
};

export const Type: Story = {
  render: () => (
    <dl className="grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-x-6 gap-y-5">
      {TYPE.map(({ className, name, use }) => (
        <div key={name} className="contents">
          <dt className="font-mono text-caption text-ink-soft">{name}</dt>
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
          <p className="text-caption text-ink-soft">{use}</p>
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
              <span className="font-mono text-caption text-ink-soft">{name}</span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="States">
        <ul className="flex flex-wrap gap-6">
          {STATES.map((state) => (
            <li key={state} className="flex items-center gap-2 text-caption text-ink-soft">
              <StatusMark state={state} /> {state}
            </li>
          ))}
        </ul>
      </Section>
    </>
  ),
};
