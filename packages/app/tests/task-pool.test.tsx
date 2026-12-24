import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { localDateString, shiftDate, taskSchedule, weekdayOf, type Task } from "@ascend/shared";
import { TaskPoolWidget } from "../src/tasks/TaskPool";

// The widget also asks the Service which lines are in today's Daily Note.
// There is no Service here, so that call fails and the widget ignores it,
// which is the "nothing committed today" case these tests want.

afterEach(cleanup);

let line = 0;
const task = (path: string, text: string): Task => ({
  id: `${path}:${++line}`,
  path,
  line,
  text,
  done: false,
  created_at: "",
  updated_at: "",
  parentId: undefined,
  blockId: undefined,
  carried: undefined,
  indent: 0,
});

const noop = () => undefined;

function renderPool(tasks: Task[], realm: string) {
  return render(
    <TaskPoolWidget
      tasks={tasks}
      realm={realm}
      flat={false}
      onCommit={noop}
      onToggle={noop}
      onRemove={noop}
    />,
  );
}

describe("Task Pool", () => {
  test("in Core, shows each other Realm's pool as its own section below Core's", () => {
    renderPool(
      [
        task("Core/Tasks.md", "core thing"),
        task("Coding/Tasks.md", "coding thing"),
        task("Studying/Projects/Calc/index.md", "study thing"),
      ],
      "Core",
    );

    expect(screen.getByText("core thing")).toBeTruthy();
    const coding = screen.getByRole("region", { name: "Coding tasks" });
    expect(coding.textContent).toContain("coding thing");
    expect(coding.textContent).not.toContain("core thing");
    const studying = screen.getByRole("region", { name: "Studying tasks" });
    expect(studying.textContent).toContain("Calc");
    expect(screen.queryByRole("region", { name: "Core tasks" })).toBeNull();
  });

  test("a Realm's section collapses on its own", () => {
    renderPool([task("Core/Tasks.md", "core thing"), task("Coding/Tasks.md", "coding thing")], "Core");

    fireEvent.click(screen.getByRole("button", { name: /Coding/ }));
    expect(screen.queryByText("coding thing")).toBeNull();
    expect(screen.getByText("core thing")).toBeTruthy();
  });

  test("Core with nothing of its own still shows the other Realms", () => {
    renderPool([task("Coding/Tasks.md", "coding thing")], "Core");

    expect(screen.getByText("No open tasks in Core.")).toBeTruthy();
    expect(screen.getByText("coding thing")).toBeTruthy();
  });

  test("badges a Task planned for today and a repeat that skips today", () => {
    const today = localDateString();
    const planned = { ...task("Coding/Tasks.md", `file taxes @${today}`), schedule: taskSchedule(`file taxes @${today}`) };
    const tomorrow = shiftDate(today, 1);
    const text = `stretch @${weekdayOf(tomorrow)}`;
    const repeating = { ...task("Coding/Tasks.md", text), schedule: taskSchedule(text) };
    renderPool([planned, repeating], "Coding");
    expect(screen.getByText("planned today")).toBeTruthy();
    expect(screen.getByText(`next: ${weekdayOf(tomorrow)}`)).toBeTruthy();
  });
});
