import { expect, it } from "vitest";
import type { ChatCitation } from "../types";
import { stripCitationMarkers } from "./chatCopy";

const cite = (id: number, citation_marker?: string): ChatCitation => ({
  id,
  citation_marker,
  kind: "resource",
  title: `Source ${id}`,
  resolvable: true,
});
const A = "[cite:aaaa-1]";
const B = "[cite:bbbb]";
const citations = [cite(1, A), cite(2, B)];

it.each([
  ["before punctuation", `Claim ${A}. Next`, "Claim. Next"],
  ["mid-sentence", `Claim ${A} continues`, "Claim continues"],
  ["adjacent markers", `Claim ${A}${B}.`, "Claim."],
  ["comma-separated markers", `Claim ${A}, ${B}.`, "Claim."],
  ["line start", `${A} Claim\n  ${B} nested`, "Claim\n  nested"],
  ["list items", `- ${A} one\n- two ${B}`, "- one\n- two"],
  ["table cells", `| a ${A} | b |`, "| a | b |"],
  ["hard line breaks", `Claim ${A}  \nNext`, "Claim  \nNext"],
  ["paragraph breaks", `Claim ${A}\n\n${B} Next`, "Claim\n\nNext"],
])("strips markers: %s", (_name, input, expected) => {
  expect(stripCitationMarkers(input, citations)).toBe(expected);
});

it.each([
  ["inline code", `\`${A}\``],
  ["double-backtick code", `\`\`a \` ${A}\`\``],
  ["fenced code", `\`\`\`ts\nconst x = "${A}";\n\n${B}\n\`\`\``],
  ["tilde fence", `~~~\n${A}\n~~~`],
  ["fence in a list", `- \`\`\`\n  ${A}\n  \`\`\``],
  ["unclosed fence", `\`\`\`\n${A}\n${B}`],
  ["unknown marker", "Claim [cite:cccc] and items[3]"],
])("leaves text untouched: %s", (_name, input) => {
  expect(stripCitationMarkers(input, citations)).toBe(input);
});

it("strips prose around code without touching the code or its formatting", () => {
  const fence = `\`\`\`ts\n  if (x) {\n    y("${A}");\n  }\n\`\`\``;
  expect(stripCitationMarkers(`# T\n\n**Bold** ${A}:\n\n${fence}\n\nDone ${B}.`, citations)).toBe(
    `# T\n\n**Bold**:\n\n${fence}\n\nDone.`,
  );
});

it("falls back to numeric markers only for citations without an explicit marker", () => {
  expect(stripCitationMarkers("Old [1], literal [2], link [1](https://x.dev)", [cite(1), cite(2, B)])).toBe(
    "Old, literal [2], link [1](https://x.dev)",
  );
});

it("does not let a stray backtick protect later paragraphs", () => {
  expect(stripCitationMarkers(`Stray \` tick\n\nClaim ${A} and \` more`, citations)).toBe(
    "Stray ` tick\n\nClaim and ` more",
  );
});

it("returns text unchanged without citations", () => {
  expect(stripCitationMarkers("Claim [1].")).toBe("Claim [1].");
});
