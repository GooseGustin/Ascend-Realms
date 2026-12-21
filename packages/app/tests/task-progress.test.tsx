import { describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { NoteProgress, taskProgress } from "../src/notes/taskProgress";

describe("taskProgress", () => {
  test("counts unindented boxes only, done and open", () => {
    const body = "- [x] one\n- [ ] two\n  - [x] child\n  - [ ] child\n* [X] three\n1. [ ] four\n";
    expect(taskProgress(body)).toEqual({ done: 2, open: 2 });
  });

  test("a deferred box counts as neither", () => {
    expect(taskProgress("- [>] later\n- [x] a\n- [ ] b\n")).toEqual({ done: 1, open: 1 });
  });

  test("skips code fences, including a longer opener, and plain list items", () => {
    const body = "- plain item\n```md\n- [ ] in code\n```\n````\n```\n- [x] still code\n````\n- [x] real\n";
    expect(taskProgress(body)).toEqual({ done: 1, open: 0 });
  });

  test("CRLF and a bare marker are handled; a box without a gap is not a task", () => {
    expect(taskProgress("- [x]\r\n- [ ] b\r\n- [x]nope\r\n")).toEqual({ done: 1, open: 1 });
  });

  test("tasks: false in the frontmatter switches it off", () => {
    expect(taskProgress("- [x] a\n- [ ] b\n", "---\ntasks: false\n---\n")).toEqual({ done: 0, open: 0 });
  });
});

describe("NoteProgress", () => {
  test("draws a bar sized to the done share, with no visible text", () => {
    const { container } = render(<NoteProgress body={"- [x] a\n- [ ] b\n- [ ] c\n- [x] d\n"} head="" />);
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("2");
    expect(bar?.getAttribute("aria-valuemax")).toBe("4");
    expect((container.querySelector(".note-progress-fill") as HTMLElement).style.width).toBe("50%");
    expect(container.textContent).toBe("");
  });

  test("is absent when the note has no top-level boxes", () => {
    const { container } = render(<NoteProgress body={"just text\n  - [ ] indented only\n"} head="" />);
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  });
});
