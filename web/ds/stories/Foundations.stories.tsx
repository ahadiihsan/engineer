import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type ReactNode } from "react";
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
  { className: "text-display", name: "display", use: "The one big line of a first or empty screen" },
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

const DEPTH = [
  { className: "shadow-rest", name: "rest", use: "Cards, fields, outlined buttons" },
  { className: "shadow-lift", name: "lift", use: "A card under the pointer, the composer" },
  { className: "shadow-float", name: "float", use: "Menus and popovers" },
  { className: "shadow-modal", name: "modal", use: "Dialogs" },
  { className: "shadow-shell", name: "shell", use: "The page panel on the ground" },
];

const MOVES = [
  { className: "motion-safe:animate-rise-in", name: "rise-in", use: "Content that has just appeared" },
  { className: "motion-safe:animate-pop-in", name: "pop-in", use: "Menus and popovers, out of their button" },
  { className: "motion-safe:animate-modal-in", name: "modal-in", use: "Dialogs" },
  { className: "motion-safe:animate-fade-in", name: "fade-in", use: "Tooltips, the veil behind a dialog" },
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

export const Depth: Story = {
  render: () => (
    <>
      <Section title="Shadows">
        <ul className="flex flex-wrap gap-8 rounded-panel bg-ground p-8">
          {DEPTH.map(({ className, name, use }) => (
            <li key={name} className="w-40">
              <div className={`h-24 rounded-card border border-line bg-surface ${className}`} />
              <p className="mt-3 text-label">{name}</p>
              <p className="text-caption text-ink-soft">{use}</p>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Ink, lit from above">
        <div className="flex flex-wrap items-center gap-6">
          <span className="inline-flex h-10 items-center rounded-control bg-ink bg-(image:--sheen-ink) px-4 text-label text-surface shadow-ink">Filled with ink</span>
          <span className="inline-flex h-10 items-center rounded-control border border-ink bg-surface px-4 text-label shadow-halo">A focused field's halo</span>
        </div>
      </Section>
      <Section title="The plane">
        <div className="relative isolate flex h-48 max-w-xl items-center justify-center overflow-hidden rounded-panel border border-line">
          <div aria-hidden className="absolute inset-0 -z-10 bg-plane" />
          <p className="text-caption text-ink-soft">Behind first and empty screens only</p>
        </div>
      </Section>
    </>
  ),
};

function MotionDemo() {
  const [round, setRound] = useState(0);
  return (
    <>
      <button type="button" className="mb-6 cursor-pointer rounded-control border border-line-strong px-3 py-1.5 text-compact shadow-rest" onClick={() => setRound(round + 1)}>
        Play again
      </button>
      <ul key={round} className="flex flex-wrap gap-8">
        {MOVES.map(({ className, name, use }) => (
          <li key={name} className="w-44">
            <div className={`h-24 rounded-card border border-line bg-surface shadow-lift ${className}`} />
            <p className="mt-3 text-label">{name}</p>
            <p className="text-caption text-ink-soft">{use}</p>
          </li>
        ))}
      </ul>
      <p className="mt-8 max-w-xl text-body text-pretty text-ink-soft">
        Things arrive fast and land softly, and leave quicker than they came. Controls give a little when pressed. Every move stops when the system asks for less motion.
      </p>
    </>
  );
}

export const Motion: Story = { render: () => <MotionDemo /> };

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
