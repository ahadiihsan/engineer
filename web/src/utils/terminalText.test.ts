import { expect, test } from "vitest";
import { terminalText } from "./terminalText";

test.each([
  ["plain lines", "one\r\ntwo\r\n", "one\ntwo"],
  ["colours", "\u001b[1;31mfailed\u001b[0m: 2", "failed: 2"],
  ["a window title", "\u001b]0;claude\u0007ready", "ready"],
  ["a link", "\u001b]8;;https://a.example\u001b\\docs\u001b]8;;\u001b\\ here", "docs here"],
  ["blanks an agent skips over", "Read\u001b[1Cthe\u001b[Cfile", "Read the file"],
  ["a move to a column", "Reading\u001b[12Gfile", "Reading    file"],
  ["a move over text that stays", "Hello world\r\u001b[6Cthere", "Hello there"],
  ["a jump to another line", "top\u001b[12;1Hbottom\u001b[20dend", "top\nbottom\n      end"],
  ["a progress bar", "10%\r50%\r100%\r\ndone", "100%\ndone"],
  ["a shorter line printed over a longer one", "loading\r\u001b[Kok", "ok"],
  ["typing with a correction", "gti\b\b\u001b[Kit status", "git status"],
  ["a frame drawn again", "frame one\r\nwaiting\u001b[2K\u001b[1A\u001b[2K\u001b[Gframe two\r\nready", "frame two\nready"],
  ["a shorter frame drawn again", "a\r\nb\r\nc\u001b[2F\u001b[JA", "A"],
  ["a cleared screen", "first\u001b[2J\u001b[Hsecond", "first\nsecond"],
  ["modes, character sets and bells", "\u001b[?1049h\u001b(B\u001b=hi\u0007\u001b[?25l", "hi"],
  ["indentation and tabs", "  a\n\tb  ", "  a\n        b"],
  ["long gaps", "a\n\n\n\n\nb", "a\n\nb"],
  ["other languages", "héllo 世界 ✓", "héllo 世界 ✓"],
  ["nothing but commands", "\u001b[2J\u001b[H", ""],
])("keeps the readable part of %s", (_, printed, text) => {
  expect(terminalText(printed)).toBe(text);
});

test("a cut off command or huge moves do not break it", () => {
  expect(terminalText("ok\u001b[")).toBe("ok");
  expect(terminalText("ok\u001b")).toBe("ok");
  expect(terminalText(`a${"\u001b[999999999C".repeat(1000)}b`).length).toBeLessThan(1100);
  expect(terminalText("\u001b[999999999Ba\u001b[999999999Ab")).toBe(" b\na");
});
