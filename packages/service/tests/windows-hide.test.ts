import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The installed Service has no console on Windows, so any console program it
 * spawns (git, reg) opens a window that flashes on screen unless the spawn sets
 * `windowsHide`. Spawning is not worth faking just to read one option, so this
 * reads the call sites: a new spawn in these files has to opt in too.
 */
const files = ["git.ts", "native-host-install.ts"];

/** The text of each spawn call: from `spawn(` to the end of its argument list. */
function spawnCalls(source: string): string[] {
  const calls: string[] = [];
  for (const match of source.matchAll(/\bspawn\(/g)) {
    let depth = 0;
    let end = match.index + match[0].length - 1;
    for (; end < source.length; end++) {
      if (source[end] === "(") depth++;
      if (source[end] === ")" && --depth === 0) break;
    }
    calls.push(source.slice(match.index, end + 1));
  }
  return calls;
}

for (const file of files) {
  test(`${file}: every spawned child is hidden on Windows`, () => {
    const source = readFileSync(path.join(import.meta.dirname, "..", "src", file), "utf8");
    const calls = spawnCalls(source);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toContain("windowsHide: true");
  });
}
