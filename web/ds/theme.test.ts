import { describe, expect, test } from "vitest";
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

describe.each([["light", light], ["dark", dark]] as const)("%s", (_name, theme) => {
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

/** Names set in a block, such as every `--shadow-…`. */
function names(css: string, selector: string, prefix: string): string[] {
  const start = css.indexOf(`${selector} {`);
  const body = start < 0 ? "" : css.slice(start, css.indexOf("\n}", start));
  return [...body.matchAll(new RegExp(`^\\s*--${prefix}-([\\w-]+):`, "gm"))].map(([, name]) => name).sort();
}

test("depth is drawn anew for the dark theme, where a black shadow is hard to see", () => {
  const lightDepths = names(themeCss, "\n:root", "depth");

  expect(lightDepths.length).toBeGreaterThan(0);
  expect(names(themeCss, "\n.dark", "depth")).toEqual(lightDepths);
});

test("a shadow class reads its value when it is used, so the dark theme can change it", () => {
  const start = themeCss.indexOf("@theme static {");
  const theme = themeCss.slice(start, themeCss.indexOf("\n}", start));
  const depths = names(themeCss, "\n:root", "depth");

  for (const depth of depths) {
    expect(theme).toContain(`--shadow-${depth}: var(--depth-${depth});`);
  }
});

test("every animation has its keyframes", () => {
  const used = [...themeCss.matchAll(/--animate-[\w-]+:\s*([\w-]+)\s/g)].map(([, name]) => name);
  const drawn = [...themeCss.matchAll(/@keyframes ([\w-]+)/g)].map(([, name]) => name);

  expect(used.length).toBeGreaterThan(0);
  expect(used.filter((name) => !drawn.includes(name))).toEqual([]);
});
