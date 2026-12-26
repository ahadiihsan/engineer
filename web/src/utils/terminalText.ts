// Written with codes instead of the characters themselves, which are invisible.
const ESC = "\\u001b";
const BELL = "\\u0007";

const MESSAGE = `${ESC}(?:\\][^${BELL}${ESC}]*|[PX^_][^${ESC}]*)(?:${BELL}|${ESC}\\\\)?`; // Window titles, links.
const COMMAND = `${ESC}\\[([0-?]*)[ -/]*([@-~])`; // Moving, clearing, colours.
const SETTING = `${ESC}[ -/]*[0-~]?`;
const CONTROL = "[\\u0000-\\u001f\\u007f]";
const TEXT = "[^\\u0000-\\u001f\\u007f]+";
const PART = new RegExp(`${MESSAGE}|${COMMAND}|${SETTING}|${CONTROL}|${TEXT}`, "g");

/** No real screen is wider. It keeps a damaged log from asking for endless blanks. */
const MAX_COLUMNS = 1000;
const TAB = 8;

/** The lines a terminal would show, with everything that has scrolled away above them. */
class Screen {
  readonly lines: string[] = [""];
  private row = 0;
  private column = 0;

  private get line() {
    return this.lines[this.row];
  }

  private set line(text: string) {
    this.lines[this.row] = text;
  }

  private toColumn(column: number) {
    this.column = Math.max(0, Math.min(column, Math.max(this.line.length, MAX_COLUMNS)));
  }

  private toRow(row: number) {
    this.row = Math.max(0, Math.min(row, this.lines.length));
    if (this.row === this.lines.length) this.lines.push("");
  }

  private newLine() {
    this.toRow(this.row + 1);
    this.column = 0;
  }

  write(text: string) {
    const { line, column } = this;
    this.line = column === line.length
      ? line + text
      : line.slice(0, column).padEnd(column) + text + line.slice(column + text.length);
    this.column += text.length;
  }

  control(character: string) {
    if (character === "\n") this.newLine();
    else if (character === "\r") this.column = 0;
    else if (character === "\b") this.toColumn(this.column - 1);
    else if (character === "\t") this.toColumn((Math.floor(this.column / TAB) + 1) * TAB);
  }

  command(name: string, values: string) {
    const [first = 0, second = 0] = values.split(";").map((value) => Number(value) || 0);
    const count = first || 1;
    switch (name) {
      case "A": return this.toRow(this.row - count);
      case "B": return this.toRow(this.row + count);
      case "C": return this.toColumn(this.column + count);
      case "D": return this.toColumn(this.column - count);
      case "E": this.column = 0; return this.toRow(this.row + count);
      case "F": this.column = 0; return this.toRow(this.row - count);
      case "G": return this.toColumn(count - 1);
      case "H": case "f": return this.jump(second - 1);
      case "d": return this.jump(this.column);
      case "J": return this.clearBelow(first);
      case "K": return this.clearLine(first);
    }
  }

  /** The log does not say how tall the screen was, so a numbered line becomes a new one. */
  private jump(column: number) {
    if (this.lines.at(-1) !== "") this.lines.push("");
    this.row = this.lines.length - 1;
    this.toColumn(column);
  }

  /** Clearing the whole screen keeps what was there, so that it can still be read. */
  private clearBelow(part: number) {
    if (part !== 0) return this.jump(0);
    this.lines.length = this.row + 1;
    this.clearLine(0);
  }

  private clearLine(part: number) {
    if (part === 0) this.line = this.line.slice(0, this.column);
    else if (part === 1) this.line = " ".repeat(Math.min(this.column, this.line.length)) + this.line.slice(this.column);
    else this.line = "";
  }
}

/** The readable text in what a program printed to a terminal. */
export function terminalText(printed: string): string {
  const screen = new Screen();
  for (const [part, values, name] of printed.matchAll(PART)) {
    if (name) screen.command(name, values);
    else if (part >= " " && part !== "\u007f") screen.write(part);
    else screen.control(part);
  }
  return screen.lines
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\n+$/g, "");
}
