/**
 * The calendar widget (#150): what each view draws from one `calendar.range`
 * answer, the layer and scope toggles, and the actions (tick, add, drag).
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CalendarDay, CalendarRange, CalendarTask, CalendarScope } from "@ascend/shared";
import { CalendarWidget, type CalendarClient } from "../src/calendar/CalendarWidget";
import { rangeOf } from "../src/calendar/model";
import { canAdd, catalogueWidget } from "../src/settings/widgetCatalogue";

afterEach(cleanup);

const TODAY = "2026-03-04"; // a Wednesday

function task(patch: Partial<CalendarTask> = {}): CalendarTask {
  return {
    kind: "planned",
    text: "Write report",
    path: "Coding/Tasks.md",
    line: 3,
    blockId: "abc123",
    realm: "Coding",
    time: null,
    durationMinutes: null,
    done: false,
    needsStart: false,
    until: null,
    ended: false,
    ...patch,
  };
}

const empty = (): CalendarDay => ({ tasks: [], sessions: [], blocks: [] });

/** An answer for `[from, to]` with the given days filled in. */
function answer(from: string, to: string, scope: CalendarScope, days: Record<string, Partial<CalendarDay>>, needsStart: CalendarTask[] = []): CalendarRange {
  const all: Record<string, CalendarDay> = {};
  for (let at = from; at <= to; at = nextDay(at)) all[at] = { ...empty(), ...days[at] };
  return { from, to, scope, realm: scope === "all" ? null : "Coding", days: all, needsStart };
}

function nextDay(date: string): string {
  const next = new Date(`${date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

const DAYS: Record<string, Partial<CalendarDay>> = {
  "2026-03-04": {
    tasks: [
      task({ text: "All day thing" }),
      task({ text: "Standup", time: "09:30", durationMinutes: 45, line: 4, blockId: "t2" }),
      task({ text: "Stretch", kind: "repeat", line: 5, blockId: "t3" }),
    ],
    sessions: [{ realm: "Coding", preset: "Pomodoro", start: "14:00", end: "14:25", focusMinutes: 25, reason: "completed", path: "Core/Sessions/2026-03-04.md" }],
    blocks: [{ date: "2026-03-04", start: "10:00", end: "11:00", overnight: false, durationMinutes: 60, title: "Deep work", realm: "Coding", sourceLine: 4, warning: true }],
  },
  "2026-03-06": { tasks: [task({ text: "Friday job", line: 9, blockId: "t9", done: true })] },
};

const noBlockClient = {
  readSchedule: async () => ({ version: "v0", blocks: [] }),
  realmNames: async () => ["Coding"],
  editBlock: async () => undefined,
  removeBlock: async () => undefined,
  stopRepeat: async () => undefined,
  reopenRepeat: async () => undefined,
};

function fakeClient(days = DAYS, needsStart: CalendarTask[] = []) {
  const range = mock(async (from: string, to: string, scope: CalendarScope) => answer(from, to, scope, days, needsStart));
  const tick = mock(async (_task: CalendarTask, _done: boolean) => undefined);
  const addTask = mock(async (_path: string, _text: string) => undefined);
  const addBlock = mock(async (_payload: Record<string, string>) => undefined);
  const plan = mock(async (_request: { path: string; line: number; blockId?: string; date: string }) => undefined);
  const client: CalendarClient = { range, tick, addTask, addBlock, plan, ...noBlockClient };
  return { client, range, tick, addTask, addBlock, plan };
}

function widget(client: CalendarClient, extra: Partial<Parameters<typeof CalendarWidget>[0]> = {}) {
  return (
    <CalendarWidget realm="Coding" defaultView="week" span="full" revision={0} today={() => TODAY} client={client} {...extra} />
  );
}

const column = (container: HTMLElement, date: string) => container.querySelector(`.calendar-column[data-date="${date}"]`) as HTMLElement;
const allDay = (container: HTMLElement, date: string) => container.querySelector(`.calendar-allday[data-date="${date}"]`) as HTMLElement;

describe("views", () => {
  test("week is the default and asks for exactly its seven days", async () => {
    const { client, range } = fakeClient();
    render(widget(client));
    await waitFor(() => expect(range).toHaveBeenCalled());
    expect(range.mock.calls[0]).toEqual(["2026-03-02", "2026-03-08", "realm"]);
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("2 to 8 March 2026");
  });

  test("a Layout can open the widget in another view", async () => {
    const { client, range } = fakeClient();
    render(widget(client, { defaultView: "month" }));
    await waitFor(() => expect(range).toHaveBeenCalled());
    expect(range.mock.calls[0]).toEqual(["2026-02-23", "2026-04-05", "realm"]);
  });

  test("tasks, sessions and blocks land on the right day, in the right place", async () => {
    const { client } = fakeClient();
    const { container } = render(widget(client));
    await waitFor(() => expect(within(column(container, "2026-03-04")).getByLabelText("Standup at 09:30")).toBeDefined());
    const wednesday = within(column(container, "2026-03-04"));
    expect(wednesday.getByLabelText("Deep work 10:00 to 11:00")).toBeDefined();
    expect(wednesday.getByLabelText("Pomodoro 14:00 to 14:25")).toBeDefined();
    // 09:30 at 44px an hour, with its 45 minutes drawn as the marker's height.
    const standup = wednesday.getByLabelText("Standup at 09:30").parentElement as HTMLElement;
    expect(parseFloat(standup.style.top)).toBeCloseTo(570 * (44 / 60), 1);
    expect(parseFloat(standup.style.height)).toBeCloseTo(45 * (44 / 60), 1);
    expect(within(allDay(container, "2026-03-04")).getByLabelText("All day thing")).toBeDefined();
    // Nothing from Wednesday leaks into Thursday.
    expect(within(column(container, "2026-03-05")).queryByLabelText("Standup at 09:30")).toBeNull();
  });

  test("a done occurrence is drawn done", async () => {
    const { client } = fakeClient();
    const { container } = render(widget(client));
    const friday = await waitFor(() => within(allDay(container, "2026-03-06")).getByLabelText("Friday job, done"));
    expect(friday.getAttribute("data-done")).toBe("true");
    expect(within(friday).getByRole("checkbox").getAttribute("aria-checked")).toBe("true");
  });

  test("day, week and month draw the same Tasks for the same date", async () => {
    const { client } = fakeClient();
    const { container } = render(widget(client));
    await waitFor(() => expect(screen.getByLabelText("Standup at 09:30")).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    await waitFor(() => expect(container.querySelector(".calendar-month")).not.toBeNull());
    const cell = container.querySelector('.calendar-cell[data-date="2026-03-04"]') as HTMLElement;
    // A month cell shows four rows and says how many more the day holds.
    for (const label of ["All day thing", "Standup at 09:30", "Stretch", "Deep work 10:00 to 11:00"]) {
      expect(within(cell).getByLabelText(label)).toBeDefined();
    }
    expect(within(cell).getByRole("button", { name: "1 more" })).toBeDefined();
    expect(cell.getAttribute("aria-label")).toBe("Wednesday 4 March, 5 items");
    fireEvent.click(screen.getByRole("button", { name: "Day" }));
    await waitFor(() => expect(screen.getByLabelText("Standup at 09:30")).toBeDefined());
    expect(screen.getByLabelText("All day thing")).toBeDefined();
    expect(screen.getByLabelText("Deep work 10:00 to 11:00")).toBeDefined();
  });

  test("the arrows and Today move the range", async () => {
    const { client, range } = fakeClient();
    render(widget(client));
    await waitFor(() => expect(range).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    await waitFor(() => expect(range.mock.calls[1]).toEqual(["2026-03-09", "2026-03-15", "realm"]));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(range.mock.calls[2]).toEqual(["2026-03-02", "2026-03-08", "realm"]));
  });
});

describe("layers and scope", () => {
  test("each layer toggle hides its kind", async () => {
    const { client } = fakeClient();
    const { container } = render(widget(client));
    await waitFor(() => expect(screen.getByLabelText("Standup at 09:30")).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    expect(screen.queryByLabelText("Standup at 09:30")).toBeNull();
    expect(allDay(container, "2026-03-04").children.length).toBe(0);
    expect(screen.getByLabelText("Deep work 10:00 to 11:00")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Blocks" }));
    expect(screen.queryByLabelText("Deep work 10:00 to 11:00")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sessions" }));
    expect(screen.queryByLabelText("Pomodoro 14:00 to 14:25")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    expect(screen.getByLabelText("Standup at 09:30")).toBeDefined();
  });

  test("the Realm-wide toggle reads every Realm", async () => {
    const { client, range } = fakeClient();
    render(widget(client));
    await waitFor(() => expect(range).toHaveBeenCalledTimes(1));
    const toggle = screen.getByRole("button", { name: "This Realm" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() => expect(range.mock.calls[1]?.[2]).toBe("all"));
    expect(screen.getByRole("button", { name: "All Realms" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("a new revision reads the range again", async () => {
    const { client, range } = fakeClient();
    const { rerender } = render(widget(client));
    await waitFor(() => expect(range).toHaveBeenCalledTimes(1));
    rerender(widget(client, { revision: 1 }));
    await waitFor(() => expect(range).toHaveBeenCalledTimes(2));
  });

  test("switching Realm reads again", async () => {
    const { client, range } = fakeClient();
    const { rerender } = render(widget(client));
    await waitFor(() => expect(range).toHaveBeenCalledTimes(1));
    rerender(widget(client, { realm: "Studying" }));
    await waitFor(() => expect(range).toHaveBeenCalledTimes(2), { timeout: 2000 });
  });
});

describe("chips", () => {
  test("a repeat with no start date and a block with a warning each say so", async () => {
    const stuck = task({ kind: "repeat", text: "Water plants", needsStart: true, line: 12, blockId: "n1" });
    const { client } = fakeClient(DAYS, [stuck]);
    render(widget(client));
    const chips = await waitFor(() => screen.getByRole("list", { name: "Things that need attention" }));
    expect(within(chips).getByText(/Water plants needs a start date/)).toBeDefined();
    expect(within(chips).getByText(/Block warning on Wednesday 4 March/)).toBeDefined();
    expect(within(chips).getByText(/Water plants needs/).closest("li")?.getAttribute("title")).toContain("start date");
  });

  test("with the Tasks and Blocks layers off the chips go too", async () => {
    const stuck = task({ kind: "repeat", text: "Water plants", needsStart: true });
    const { client } = fakeClient(DAYS, [stuck]);
    render(widget(client));
    await waitFor(() => screen.getByRole("list", { name: "Things that need attention" }));
    fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    fireEvent.click(screen.getByRole("button", { name: "Blocks" }));
    expect(screen.queryByRole("list", { name: "Things that need attention" })).toBeNull();
  });
});

describe("actions", () => {
  test("ticking a Task completes it through the client, then reads again", async () => {
    const { client, tick, range } = fakeClient();
    const onChanged = mock(() => undefined);
    const { container } = render(widget(client, { onChanged }));
    const item = await waitFor(() => within(allDay(container, "2026-03-04")).getByLabelText("All day thing"));
    fireEvent.click(within(item).getByRole("checkbox"));
    await waitFor(() => expect(tick).toHaveBeenCalledTimes(1));
    expect(tick.mock.calls[0]?.[0].text).toBe("All day thing");
    expect(tick.mock.calls[0]?.[1]).toBe(true);
    await waitFor(() => expect(range).toHaveBeenCalledTimes(2));
    expect(onChanged).toHaveBeenCalled();
  });

  test("a repeat occurrence cannot be ticked or dragged", async () => {
    const { client } = fakeClient();
    const { container } = render(widget(client));
    const item = await waitFor(() => within(allDay(container, "2026-03-04")).getByLabelText("Stretch"));
    expect((within(item).getByRole("checkbox") as HTMLButtonElement).disabled).toBe(true);
    expect(item.getAttribute("draggable")).toBe("false");
  });

  test("the Add button on a day opens the form; saving a Task writes it with its planned day", async () => {
    const { client, addTask } = fakeClient();
    render(widget(client));
    await waitFor(() => screen.getByLabelText("Standup at 09:30"));
    fireEvent.click(screen.getByRole("button", { name: "Add on Thursday 5 March" }));
    const form = screen.getByRole("form", { name: "Add to the calendar" });
    expect((within(form).getByLabelText("Date") as HTMLInputElement).value).toBe("2026-03-05");
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Pay rent" } });
    fireEvent.change(within(form).getByLabelText("Time"), { target: { value: "09:00" } });
    fireEvent.change(within(form).getByLabelText("Minutes"), { target: { value: "30" } });
    fireEvent.submit(form);
    await waitFor(() => expect(addTask).toHaveBeenCalledWith("Coding/Tasks.md", "09:00+30m Pay rent @2026-03-05"));
    await waitFor(() => expect(screen.queryByRole("form", { name: "Add to the calendar" })).toBeNull());
  });

  test("a blank title is refused in the form, not sent", async () => {
    const { client, addTask } = fakeClient();
    render(widget(client));
    await waitFor(() => screen.getByLabelText("Standup at 09:30"));
    fireEvent.click(screen.getByRole("button", { name: "Add on Thursday 5 March" }));
    fireEvent.submit(screen.getByRole("form", { name: "Add to the calendar" }));
    expect((await screen.findByRole("alert")).textContent).toContain("title");
    expect(addTask).not.toHaveBeenCalled();
  });

  test("clicking an empty slot opens the form at that day and time", async () => {
    const { client } = fakeClient();
    const { container } = render(widget(client));
    await waitFor(() => screen.getByLabelText("Standup at 09:30"));
    const thursday = column(container, "2026-03-05");
    thursday.getBoundingClientRect = () => ({ top: 0, height: 1056, left: 0, width: 100, right: 100, bottom: 1056, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.click(thursday, { clientY: 528 });
    const form = screen.getByRole("form", { name: "Add to the calendar" });
    expect((within(form).getByLabelText("Date") as HTMLInputElement).value).toBe("2026-03-05");
    expect((within(form).getByLabelText("Time") as HTMLInputElement).value).toBe("12:00");
  });

  test("a Schedule block is written through schedule.block.add in the Realm", async () => {
    const { client, addBlock } = fakeClient();
    render(widget(client));
    await waitFor(() => screen.getByLabelText("Standup at 09:30"));
    fireEvent.click(screen.getByRole("button", { name: "Add on Thursday 5 March" }));
    const form = screen.getByRole("form", { name: "Add to the calendar" });
    fireEvent.click(within(form).getByRole("button", { name: "Schedule block" }));
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Deep work" } });
    fireEvent.change(within(form).getByLabelText("Start"), { target: { value: "09:00" } });
    fireEvent.change(within(form).getByLabelText("End"), { target: { value: "10:30" } });
    fireEvent.submit(form);
    await waitFor(() =>
      expect(addBlock).toHaveBeenCalledWith({ start: "09:00", end: "10:30", title: "Deep work", date: "2026-03-05", realm: "Coding" }),
    );
  });

  test("a failed write is shown in the widget, not in an alert", async () => {
    const { client, plan } = fakeClient();
    plan.mockImplementation(async () => {
      throw new Error("Unable to move");
    });
    const { container } = render(widget(client));
    const item = await waitFor(() => within(allDay(container, "2026-03-04")).getByLabelText("All day thing"));
    fireEvent.keyDown(item, { key: "ArrowRight", altKey: true });
    expect((await screen.findByRole("alert")).textContent).toContain("Unable to move");
  });
});

describe("dragging", () => {
  test("dropping a planned Task on another day asks only for the new date", async () => {
    const { client, plan, range } = fakeClient();
    const { container } = render(widget(client));
    const item = await waitFor(() => within(allDay(container, "2026-03-04")).getByLabelText("All day thing"));
    expect(item.getAttribute("draggable")).toBe("true");
    fireEvent.dragStart(item);
    fireEvent.dragOver(allDay(container, "2026-03-06"));
    fireEvent.drop(allDay(container, "2026-03-06"));
    await waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
    expect(plan.mock.calls[0]?.[0]).toEqual({ path: "Coding/Tasks.md", line: 3, blockId: "abc123", date: "2026-03-06" });
    await waitFor(() => expect(range).toHaveBeenCalledTimes(2));
  });

  test("a Task can be dropped on a day column and on a month cell", async () => {
    const { client, plan } = fakeClient();
    const { container } = render(widget(client));
    const item = await waitFor(() => within(column(container, "2026-03-04")).getByLabelText("Standup at 09:30"));
    fireEvent.dragStart(item);
    fireEvent.drop(column(container, "2026-03-07"));
    await waitFor(() => expect(plan.mock.calls[0]?.[0].date).toBe("2026-03-07"));

    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    const cell = await waitFor(() => container.querySelector('.calendar-cell[data-date="2026-03-04"]') as HTMLElement);
    const moved = within(cell).getByLabelText("All day thing");
    fireEvent.dragStart(moved);
    fireEvent.drop(container.querySelector('.calendar-cell[data-date="2026-03-20"]') as HTMLElement);
    await waitFor(() => expect(plan.mock.calls[1]?.[0].date).toBe("2026-03-20"));
  });

  test("dropping on its own day writes nothing", async () => {
    const { client, plan } = fakeClient();
    const { container } = render(widget(client));
    const item = await waitFor(() => within(allDay(container, "2026-03-04")).getByLabelText("All day thing"));
    fireEvent.dragStart(item);
    fireEvent.drop(allDay(container, "2026-03-04"));
    expect(plan).not.toHaveBeenCalled();
  });

  test("a repeat occurrence dropped anywhere writes nothing", async () => {
    const { client, plan } = fakeClient();
    const { container } = render(widget(client));
    const item = await waitFor(() => within(allDay(container, "2026-03-04")).getByLabelText("Stretch"));
    fireEvent.dragStart(item);
    fireEvent.drop(allDay(container, "2026-03-06"));
    expect(plan).not.toHaveBeenCalled();
  });

  test("Alt+Right moves a focused Task a day, the keyboard form of a drag", async () => {
    const { client, plan } = fakeClient();
    const { container } = render(widget(client));
    const item = await waitFor(() => within(allDay(container, "2026-03-04")).getByLabelText("All day thing"));
    fireEvent.keyDown(item, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(plan.mock.calls[0]?.[0].date).toBe("2026-03-05"));
    fireEvent.keyDown(item, { key: "ArrowLeft", altKey: true });
    await waitFor(() => expect(plan.mock.calls[1]?.[0].date).toBe("2026-03-03"));
  });
});

describe("catalogue", () => {
  test("Calendar is offered, can be added more than once, and takes a title and a view", () => {
    const entry = catalogueWidget("calendar");
    expect(entry?.name).toBe("Calendar");
    expect(entry?.tier).toBe("generic");
    expect(entry?.options).toEqual(["title", "view"]);
    expect(entry && canAdd(entry, [{ id: "calendar" }])).toBe(true);
  });

  test("the range a month asks for is inside the Service's 62-day limit", () => {
    const { from, to } = rangeOf("month", "2026-03-04");
    expect(new Date(to).getTime() - new Date(from).getTime()).toBeLessThan(62 * 86_400_000);
  });
});
