/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import css from "./theme.css?raw";

const AA_TEXT = 4.5;
const AA_GRAPHIC = 3;

function tokens(block: RegExp): Record<string, string> {
  const body = css.match(block)?.[1] ?? "";
  return Object.fromEntries(
    [...body.matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6});/gi)].map(([, name, value]) => [name, value]),
  );
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const light = tokens(/@theme static \{([\s\S]*?)\n\}/);
const dark = { ...light, ...tokens(/\.dark \{([\s\S]*?)\n\}/) };

const TEXT_PAIRS = [
  ...["ink", "ink-soft", "ink-muted"].flatMap((text) => ["ground", "surface", "hover"].map((on) => [text, on])),
  ["on-ink", "ink"],
  ["on-ink", "ink-pressed"],
  ["on-fail", "fail-solid"],
  ...["ok", "warn", "fail", "signal"].map((tone) => [`${tone}-text`, `${tone}-soft`]),
];

describe.each([["light", light], ["dark", dark]] as const)("%s theme", (_name, theme) => {
  test.each(TEXT_PAIRS)("%s is readable on %s", (text, on) => {
    expect(theme[text], text).toBeDefined();
    expect(theme[on], on).toBeDefined();
    expect(contrast(theme[text], theme[on])).toBeGreaterThanOrEqual(AA_TEXT);
  });

  test.each(["ok", "warn", "fail", "signal"])("the %s dot stands out on every surface", (tone) => {
    for (const on of ["ground", "surface"]) {
      expect(contrast(theme[tone], theme[on])).toBeGreaterThanOrEqual(AA_GRAPHIC);
    }
  });
});

test("the dark theme changes every surface and text colour", () => {
  const darkOnly = tokens(/\.dark \{([\s\S]*?)\n\}/);
  expect(Object.keys(darkOnly).sort()).toEqual(Object.keys(light).sort());
});
