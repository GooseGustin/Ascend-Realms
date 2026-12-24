/**
 * The recurrence picker, "Stop repeating after…", "Remove repeat" and the
 * "Ended" filter (#151). The tokens a choice writes are tested in the shared
 * package's suite; these assert what the controls send and show.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { localDateString, shiftDate, taskSchedule, type CalendarRange, type CalendarScope, type Task } from "@ascend/shared";
import { PoolHead, TaskPoolWidget } from "../src/tasks/TaskPool";
import { CalendarWidget, type CalendarClient } from "../src/calendar/CalendarWidget";

afterEach(cleanup);

const today = localDateString();
let line = 0;
const task = (text: string): Task => ({
  id: `t:${++line}`,
  path: "Coding/Tasks.md",
  line,
  text,
  done: false,
  created_at: "",
  updated_at: "",
  parentId: undefined,
  blockId: undefined,
  carried: undefined,
  indent: 0,
  schedule: taskSchedule(text),
});
const noop = () => undefined;

function pool(tasks: Task[], extra: Partial<Parameters<typeof TaskPoolWidget>[0]> = {}) {
  const onRepeat = mock((_task: Task, _change: unknown) => undefined);
  render(
    <TaskPoolWidget tasks={tasks} realm="Coding" flat={false} onCommit={noop} onToggle={noop} onRemove={noop} onRepeat={onRepeat} {...extra} />,
  );
  return onRepeat;
}

const openEditor = (name: string) => fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Repeat and planned day for ${name}( |$)`) }));

describe("Ended Tasks", () => {
  const ended = `Old course @daily @until${shiftDate(today, -3)}`;
  const running = `Gym @daily @until${shiftDate(today, 3)}`;

  test("an ended repeat leaves the pool; one ending today or later stays", () => {
    pool([task(ended), task(running), task("Plain")]);
    expect(screen.queryByText(ended)).toBeNull();
    expect(screen.getByText(running)).toBeTruthy();
    expect(screen.getByText("Plain")).toBeTruthy();
  });

  test("under the Ended filter only ended repeats show, badged with the end date", () => {
    pool([task(ended), task(running), task("Plain")], { showEnded: true });
    expect(screen.getByText(ended)).toBeTruthy();
    expect(screen.queryByText(running)).toBeNull();
    expect(screen.queryByText("Plain")).toBeNull();
    expect(screen.getByText(`ended ${shiftDate(today, -3)}`)).toBeTruthy();
  });

  test("the Ended button shows a count and toggles", () => {
    const toggle = mock(() => undefined);
    const head = (showEnded: boolean, endedCount: number) => (
      <PoolHead realm="Coding" count={2} open flat={false} value="" endedCount={endedCount} showEnded={showEnded} onToggleOpen={noop} onToggleFlat={noop} onToggleEnded={toggle} onChange={noop} onSubmit={noop} />
    );
    const { rerender } = render(head(false, 0));
    expect(screen.queryByRole("button", { name: /Ended/ })).toBeNull();
    rerender(head(false, 2));
    fireEvent.click(screen.getByRole("button", { name: "Ended (2)" }));
    expect(toggle).toHaveBeenCalledTimes(1);
    rerender(head(true, 0));
    expect(screen.getByRole("button", { name: "Ended (0)" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("Reopen on an ended repeat clears its @until", () => {
    const onRepeat = pool([task(ended)], { showEnded: true });
    openEditor(ended);
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(onRepeat.mock.calls[0]?.[1]).toEqual({ until: null });
  });

  test("the add field shows why it refused, in a plain sentence", () => {
    render(
      <PoolHead realm="Coding" count={0} open flat={false} value="x every 0 days" problem="I could not read the date or repeat" onToggleOpen={noop} onToggleFlat={noop} onChange={noop} onSubmit={noop} />,
    );
    expect(screen.getByRole("alert").textContent).toContain("could not read");
  });
});

describe("the picker in a pool row", () => {
  test("weekday chips write the tokens for the days chosen", () => {
    const onRepeat = pool([task("Gym")]);
    openEditor("Gym");
    fireEvent.change(screen.getByLabelText("Repeat"), { target: { value: "weekdays" } });
    const days = screen.getByRole("group", { name: "Weekdays" });
    // The chips open on the weekday of the start; clear then pick Monday and Wednesday.
    for (const chip of within(days).getAllByRole("button")) {
      if (chip.getAttribute("aria-pressed") === "true") fireEvent.click(chip);
    }
    fireEvent.click(within(days).getByRole("button", { name: "Wed" }));
    fireEvent.click(within(days).getByRole("button", { name: "Mon" }));
    fireEvent.click(screen.getByRole("button", { name: "Save repeat" }));
    expect(onRepeat.mock.calls[0]?.[1]).toEqual({ rule: "@mon @wed", date: null, until: null });
  });

  test("every N weeks counts from a start date that defaults to today, with an optional end", () => {
    const onRepeat = pool([task("Review")]);
    openEditor("Review");
    fireEvent.change(screen.getByLabelText("Repeat"), { target: { value: "interval" } });
    fireEvent.change(screen.getByLabelText("Every"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Unit"), { target: { value: "weeks" } });
    fireEvent.change(screen.getByLabelText("Stops after (optional)"), { target: { value: shiftDate(today, 60) } });
    fireEvent.click(screen.getByRole("button", { name: "Save repeat" }));
    expect(onRepeat.mock.calls[0]?.[1]).toEqual({ rule: "@every3weeks", date: today, until: shiftDate(today, 60) });
  });

  test("a planned day alone writes no rule", () => {
    const onRepeat = pool([task("File taxes")]);
    openEditor("File taxes");
    fireEvent.change(screen.getByLabelText("Planned day"), { target: { value: shiftDate(today, 2) } });
    fireEvent.click(screen.getByRole("button", { name: "Save repeat" }));
    expect(onRepeat.mock.calls[0]?.[1]).toEqual({ rule: null, date: shiftDate(today, 2), until: null });
  });

  test("a choice that cannot be written is refused in the panel and sends nothing", () => {
    const onRepeat = pool([task("Gym")]);
    openEditor("Gym");
    fireEvent.change(screen.getByLabelText("Repeat"), { target: { value: "weekdays" } });
    const days = screen.getByRole("group", { name: "Weekdays" });
    for (const chip of within(days).getAllByRole("button")) {
      if (chip.getAttribute("aria-pressed") === "true") fireEvent.click(chip);
    }
    fireEvent.click(screen.getByRole("button", { name: "Save repeat" }));
    expect(screen.getByRole("alert").textContent).toContain("weekday");
    expect(onRepeat).not.toHaveBeenCalled();
  });

  test("the picker opens on what the line already says", () => {
    pool([task("Gym @mon @wed @2026-03-02")]);
    openEditor("Gym");
    expect((screen.getByLabelText("Repeat") as HTMLSelectElement).value).toBe("weekdays");
    expect(within(screen.getByRole("group", { name: "Weekdays" })).getByRole("button", { name: "Mon" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Stop repeating after…", () => {
  test("defaults to today and writes @until only", () => {
    const onRepeat = pool([task("Gym @daily")]);
    openEditor("Gym");
    fireEvent.click(screen.getByRole("button", { name: "Stop repeating after…" }));
    expect((screen.getByLabelText("Stop repeating after") as HTMLInputElement).value).toBe(today);
    expect(screen.queryByText(/leave the calendar/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop repeating" }));
    expect(onRepeat.mock.calls[0]?.[1]).toEqual({ until: today });
  });

  test("a past date warns that later blocks leave the calendar view", () => {
    const onRepeat = pool([task("Gym @daily")]);
    openEditor("Gym");
    fireEvent.click(screen.getByRole("button", { name: "Stop repeating after…" }));
    const past = shiftDate(today, -10);
    fireEvent.change(screen.getByLabelText("Stop repeating after"), { target: { value: past } });
    expect(screen.getByRole("status").textContent).toContain("leave the calendar view");
    fireEvent.click(screen.getByRole("button", { name: "Stop repeating" }));
    expect(onRepeat.mock.calls[0]?.[1]).toEqual({ until: past });
  });

  test("an end before the start is refused", () => {
    const onRepeat = pool([task(`Gym @daily @${shiftDate(today, -2)}`)]);
    openEditor("Gym");
    fireEvent.click(screen.getByRole("button", { name: "Stop repeating after…" }));
    fireEvent.change(screen.getByLabelText("Stop repeating after"), { target: { value: shiftDate(today, -5) } });
    fireEvent.click(screen.getByRole("button", { name: "Stop repeating" }));
    expect(screen.getByRole("alert").textContent).toContain("before the start");
    expect(onRepeat).not.toHaveBeenCalled();
  });
});

describe("Remove repeat", () => {
  test("asks in the app first and says past blocks leave the calendar", () => {
    const confirm = mock(() => true);
    const real = window.confirm;
    window.confirm = confirm;
    try {
      const onRepeat = pool([task("Gym @mon @wed @until2030-01-01")]);
      openEditor("Gym");
      fireEvent.click(screen.getByRole("button", { name: "Remove repeat…" }));
      const panel = screen.getByRole("alertdialog", { name: "Remove repeat" });
      expect(panel.textContent).toContain("Past Schedule blocks");
      expect(panel.textContent).toContain("leave the calendar");
      expect(onRepeat).not.toHaveBeenCalled();
      fireEvent.click(within(panel).getByRole("button", { name: "Remove repeat" }));
      expect(onRepeat.mock.calls[0]?.[1]).toEqual({ rule: null, until: null });
      expect(confirm).not.toHaveBeenCalled();
    } finally {
      window.confirm = real;
    }
  });

  test("Keep repeating, and Escape, send nothing", () => {
    const onRepeat = pool([task("Gym @daily")]);
    openEditor("Gym");
    fireEvent.click(screen.getByRole("button", { name: "Remove repeat…" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep repeating" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove repeat…" }));
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onRepeat).not.toHaveBeenCalled();
  });

  test("a one-off Task offers neither Stop nor Remove", () => {
    pool([task("File taxes")]);
    openEditor("File taxes");
    expect(screen.queryByRole("button", { name: "Remove repeat…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop repeating after…" })).toBeNull();
  });
});

describe("the calendar's form", () => {
  const TODAY = "2026-03-04";
  function client() {
    const range = mock(async (from: string, to: string, scope: CalendarScope): Promise<CalendarRange> => ({ from, to, scope, realm: "Coding", days: {}, needsStart: [] }));
    const addTask = mock(async (_path: string, _text: string) => undefined);
    const addBlock = mock(async (_payload: Record<string, string>) => undefined);
    const c: CalendarClient = { range, tick: async () => undefined, addTask, addBlock, plan: async () => undefined };
    return { c, addTask, addBlock };
  }
  async function openForm(c: CalendarClient) {
    render(<CalendarWidget realm="Coding" defaultView="week" span="full" revision={0} today={() => TODAY} client={c} />);
    await waitFor(() => screen.getByRole("button", { name: "Add on Thursday 5 March" }));
    fireEvent.click(screen.getByRole("button", { name: "Add on Thursday 5 March" }));
    return screen.getByRole("form", { name: "Add to the calendar" });
  }

  test("the recurrence slot holds the picker; a repeat Task is written with its tokens", async () => {
    const { c, addTask } = client();
    const form = await openForm(c);
    expect(form.querySelector('[data-slot="recurrence"] fieldset')).not.toBeNull();
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Pay rent" } });
    fireEvent.change(within(form).getByLabelText("Repeat"), { target: { value: "monthly" } });
    fireEvent.change(within(form).getByLabelText("Stops after (optional)"), { target: { value: "2026-12-31" } });
    fireEvent.submit(form);
    await waitFor(() => expect(addTask).toHaveBeenCalledWith("Coding/Tasks.md", "Pay rent @monthly @2026-03-05 @until2026-12-31"));
  });

  test("weekday chips on a timed Task", async () => {
    const { c, addTask } = client();
    const form = await openForm(c);
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Gym" } });
    fireEvent.change(within(form).getByLabelText("Time"), { target: { value: "07:00" } });
    fireEvent.change(within(form).getByLabelText("Repeat"), { target: { value: "weekdays" } });
    // Opens on Thursday, the weekday of the form's date; add Monday.
    fireEvent.click(within(within(form).getByRole("group", { name: "Weekdays" })).getByRole("button", { name: "Mon" }));
    fireEvent.submit(form);
    await waitFor(() => expect(addTask).toHaveBeenCalledWith("Coding/Tasks.md", "07:00 Gym @mon @thu @2026-03-05"));
  });

  test("a Schedule block carries its repeat and end", async () => {
    const { c, addBlock } = client();
    const form = await openForm(c);
    fireEvent.click(within(form).getByRole("button", { name: "Schedule block" }));
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Deep work" } });
    fireEvent.change(within(form).getByLabelText("Start"), { target: { value: "09:00" } });
    fireEvent.change(within(form).getByLabelText("End"), { target: { value: "10:30" } });
    fireEvent.change(within(form).getByLabelText("Repeat"), { target: { value: "weekly" } });
    fireEvent.change(within(form).getByLabelText("Stops after (optional)"), { target: { value: "2026-06-01" } });
    fireEvent.submit(form);
    await waitFor(() => expect(addBlock).toHaveBeenCalledTimes(1));
    expect(addBlock.mock.calls[0]?.[0]).toEqual({
      start: "09:00",
      end: "10:30",
      title: "Deep work",
      date: "2026-03-05",
      realm: "Coding",
      repeat: "@weekly",
      until: "2026-06-01",
    });
  });

  test("an unwritable choice is refused in the form", async () => {
    const { c, addTask } = client();
    const form = await openForm(c);
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Gym" } });
    fireEvent.change(within(form).getByLabelText("Repeat"), { target: { value: "interval" } });
    fireEvent.change(within(form).getByLabelText("Every"), { target: { value: "0" } });
    fireEvent.submit(form);
    await waitFor(() => expect(within(form).getByRole("alert").textContent).toContain("1 to 999"));
    expect(addTask).not.toHaveBeenCalled();
  });
});
