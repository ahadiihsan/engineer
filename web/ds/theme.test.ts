import { describe, expect, test } from "vitest";
import palettesCss from "../.storybook/palettes.css?raw";
import themeCss from "./theme.css?raw";

const AA_TEXT = 4.5;
const AA_GRAPHIC = 3;
const MAX_COLOURS = 8;
/** The strongest `bg-ink/N` tint text is placed on (a pressed row). */
const STRONGEST_TINT = 0.1;

type Tokens = Record<string, string>;

function tokens(css: string, selector: string): Tokens {
  const start = css.indexOf(`${selector} {`);
  const body = start < 0 ? "" : css.slice(start, css.indexOf("\n}", start));
  return Object.fromEntries([...body.matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6});/gi)].map(([, name, value]) => [name, value]));
}

const channels = (hex: string) => [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));

function mix(over: string, under: string, amount: number): string {
  const below = channels(under);
  return `#${channels(over).map((value, i) => Math.round(value * amount + below[i] * (1 - amount)).toString(16).padStart(2, "0")).join("")}`;
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const light = tokens(themeCss, "@theme static");
const dark = tokens(themeCss, "\n.dark");
const option = (name: string, isDark: boolean): Tokens => ({
  ...(isDark ? dark : light),
  ...tokens(palettesCss, `\n${isDark ? ".dark" : ""}[data-palette="${name}"]`),
});

const PALETTES: [string, Tokens][] = [
  ["ink, light", light],
  ["ink, dark", dark],
  ...["orange", "paper"].flatMap((name): [string, Tokens][] => [
    [`${name}, light`, option(name, false)],
    [`${name}, dark`, option(name, true)],
  ]),
];

describe.each(PALETTES)("%s", (_name, theme) => {
  test.each(["ink", "ink-soft", "fail"])("%s is readable on every surface, also under the pointer", (text) => {
    for (const surface of [theme.surface, theme.ground]) {
      expect(contrast(theme[text], surface)).toBeGreaterThanOrEqual(AA_TEXT);
    }
    expect(contrast(theme[text], mix(theme.ink, theme.surface, STRONGEST_TINT))).toBeGreaterThanOrEqual(AA_TEXT);
  });

  test.each(["ink", "accent"])("text on a filled %s is readable", (fill) => {
    expect(contrast(theme.surface, theme[fill])).toBeGreaterThanOrEqual(AA_TEXT);
  });

  test("the accent stands out on the page", () => {
    expect(contrast(theme.accent, theme.ground)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });
});

test("there are only a few colours", () => {
  expect(Object.keys(light).length).toBeLessThanOrEqual(MAX_COLOURS);
});

test("the dark theme changes every colour", () => {
  expect(Object.keys(dark).sort()).toEqual(Object.keys(light).sort());
});

test.each([["orange", false], ["orange", true], ["paper", false], ["paper", true]] as const)(
  "the %s option (dark: %s) really changes something",
  (name, isDark) => expect(option(name, isDark)).not.toEqual(isDark ? dark : light),
);
