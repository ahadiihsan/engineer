/** Agents add the name of their server in front, such as `mcp__engineer__propose_work_items`. */
export const isTool = (name: string, tool: string) => name === tool || (name.endsWith(tool) && "_/:.".includes(name.at(-tool.length - 1) ?? " "));
