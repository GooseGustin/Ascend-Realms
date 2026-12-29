import { describe, expect, test } from "bun:test";
import { SHORTCUTS } from "../../app/src/shortcuts.js";
import { WELCOME_NOTE } from "../src/vault.js";

// The Welcome note is the first thing a new user reads, so the install, update,
// sync and shortcut instructions in it must not drift from what the app does.
describe("the Welcome note", () => {
  test("lists every keyboard shortcut the app has, with its description", () => {
    for (const row of SHORTCUTS) {
      expect(WELCOME_NOTE).toContain(`| \`${row.keys}\` | ${row.description} |`);
    }
  });

  test("explains install, open, update and uninstall", () => {
    for (const text of [
      "install.ps1",
      "install.sh",
      "ascend open",
      "ascend update --check",
      "ascend update",
      "ascend uninstall",
    ]) {
      expect(WELCOME_NOTE).toContain(text);
    }
  });

  test("explains backup and the second computer, including the sign-in step the Service cannot do", () => {
    for (const text of ["git remote add origin", "gh auth setup-git", "ascend install --clone", "Conflict"]) {
      expect(WELCOME_NOTE).toContain(text);
    }
  });

  test("adds no checklist line of its own, so it creates no Task beyond the one sample", () => {
    const checklist = WELCOME_NOTE.split("\n").filter((line) => /^\s*[-*+]\s+\[[ xX>]\]/.test(line));
    expect(checklist).toEqual(["  - [ ] Tick this box to see what happens"]);
  });
});
