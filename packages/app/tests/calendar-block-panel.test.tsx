/**
 * The Schedule block panel (#159): clicking a block in each view opens it, its
 * actions go through the schedule commands with the version it read, a block
 * with a warning can only be removed, and a 409 offers a choice.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CalendarDay, CalendarRange, CalendarScope, ScheduleBlock } from "@ascend/shared";
import { parseRuleTokens } from "@ascend/shared";
import { ApiError } from "../src/api";
import { CalendarWidget, type CalendarClient } from "../src/calendar/CalendarWidget";

afterEach(cleanup);

const TODAY = "2026-03-04";

function scheduleBlock(patch: Partial<ScheduleBlock> = {}): ScheduleBlock {
  return {
    line: 4,
    start: "10:00",
    end: "11:00",
    overnight: false,
    durationMinutes: 60,
    title: "Deep work",
    rule: parseRuleTokens("@weekly"),
    date: "2026-03-02",
    until: undefined,
    realm: "Coding",
    orphaned: false,
    warning: undefined,
    raw: "- 10:00-11:00 Deep work @weekly @2026-03-02",
    ...patch,
  };
}

function setup(blocks: ScheduleBlock[] = [scheduleBlock()]) {
  const first = blocks[0] as ScheduleBlock;
  const day = (date: string): CalendarDay => ({
    tasks: [],
    sessions: [],
    blocks:
      date === TODAY
        ? [{ date, start: first.start, end: first.end, overnight: false, durationMinutes: 60, title: first.title, realm: "Coding", sourceLine: first.line, warning: first.warning !== undefined }]
        : [],
  });
  const range = mock(async (from: string, to: string, scope: CalendarScope): Promise<CalendarRange> => {
    const days: Record<string, CalendarDay> = {};
    for (let at = new Date(`${from}T12:00:00Z`); at.toISOString().slice(0, 10) <= to; at.setUTCDate(at.getUTCDate() + 1)) {
      days[at.toISOString().slice(0, 10)] = day(at.toISOString().slice(0, 10));
    }
    return { from, to, scope, realm: "Coding", days, needsStart: [] };
  });
  const editBlock = mock(async (_line: number, _version: string, _patch: Record<string, string | null>) => undefined);
  const removeBlock = mock(async (_line: number, _version: string) => undefined);
  const stopRepeat = mock(async (_line: number, _version: string, _until: string) => undefined);
  const reopenRepeat = mock(async (_line: number, _version: string) => undefined);
  const readSchedule = mock(async () => ({ version: "v1", blocks }));
  const client: CalendarClient = {
    range,
    tick: async () => undefined,
    addTask: async () => undefined,
    addBlock: async () => undefined,
    plan: async () => undefined,
    readSchedule,
    realmNames: async () => ["Coding", "Writing"],
    editBlock,
    removeBlock,
    stopRepeat,
    reopenRepeat,
  };
  const ui = (view: "day" | "week" | "month" = "week") => (
    <CalendarWidget realm="Coding" defaultView={view} span="full" revision={0} today={() => TODAY} client={client} />
  );
  return { client, ui, range, editBlock, removeBlock, stopRepeat, reopenRepeat, readSchedule };
}

async function open() {
  fireEvent.click(await screen.findByLabelText("Deep work 10:00 to 11:00"));
  return screen.findByRole("dialog", { name: "Schedule block" });
}

async function loadedTitle(panel: HTMLElement) {
  await waitFor(() => expect((within(panel).getByLabelText("Title") as HTMLInputElement).value).toBe("Deep work"));
}

describe("opening the panel", () => {
  for (const view of ["day", "week", "month"] as const) {
    test(`clicking a block in the ${view} view shows its current values`, async () => {
      const { ui } = setup();
      render(ui(view));
      const panel = await open();
      await loadedTitle(panel);
      expect((within(panel).getByLabelText("Start") as HTMLInputElement).value).toBe("10:00");
      expect((within(panel).getByLabelText("End") as HTMLInputElement).value).toBe("11:00");
      expect((within(panel).getByLabelText("Realm") as HTMLSelectElement).value).toBe("Coding");
    });
  }

  test("Enter opens it from the keyboard", async () => {
    const { ui } = setup();
    render(ui());
    fireEvent.keyDown(await screen.findByLabelText("Deep work 10:00 to 11:00"), { key: "Enter" });
    expect(await screen.findByRole("dialog", { name: "Schedule block" })).toBeDefined();
  });
});

describe("panel actions", () => {
  test("saving sends the changed fields with the version it read", async () => {
    const { ui, editBlock, range } = setup();
    render(ui());
    const panel = await open();
    await loadedTitle(panel);
    fireEvent.change(within(panel).getByLabelText("Title"), { target: { value: "Focus" } });
    fireEvent.change(within(panel).getByLabelText("End"), { target: { value: "11:30" } });
    fireEvent.change(within(panel).getByLabelText("Realm"), { target: { value: "Writing" } });
    const before = range.mock.calls.length;
    fireEvent.click(within(panel).getByRole("button", { name: "Save block" }));
    await waitFor(() => expect(editBlock).toHaveBeenCalledTimes(1));
    const [line, version, patch] = editBlock.mock.calls[0] ?? [];
    expect(line).toBe(4);
    expect(version).toBe("v1");
    expect(patch).toMatchObject({ title: "Focus", start: "10:00", end: "11:30", realm: "Writing", repeat: "@weekly", date: "2026-03-02", until: null });
    await waitFor(() => expect(range.mock.calls.length).toBeGreaterThan(before));
    expect(screen.queryByRole("dialog", { name: "Schedule block" })).toBeNull();
  });

  test("Stop repeating after writes the chosen day, and warns about a past one", async () => {
    const { ui, stopRepeat } = setup();
    render(ui());
    const panel = await open();
    fireEvent.click(await within(panel).findByRole("button", { name: "Stop repeating after…" }));
    expect((within(panel).getByLabelText("Stop repeating after") as HTMLInputElement).value).toBe(TODAY);
    fireEvent.change(within(panel).getByLabelText("Stop repeating after"), { target: { value: "2026-03-03" } });
    expect(within(panel).getByRole("status").textContent).toContain("in the past");
    fireEvent.click(within(panel).getByRole("button", { name: "Stop repeating" }));
    await waitFor(() => expect(stopRepeat).toHaveBeenCalledWith(4, "v1", "2026-03-03"));
  });

  test("an ended repeat offers Reopen", async () => {
    const { ui, reopenRepeat } = setup([scheduleBlock({ until: "2026-03-03" })]);
    render(ui());
    const panel = await open();
    fireEvent.click(await within(panel).findByRole("button", { name: "Reopen" }));
    await waitFor(() => expect(reopenRepeat).toHaveBeenCalledWith(4, "v1"));
  });

  test("Remove block asks in the panel first", async () => {
    const { ui, removeBlock } = setup();
    render(ui());
    const panel = await open();
    fireEvent.click(await within(panel).findByRole("button", { name: "Remove block…" }));
    expect(removeBlock).not.toHaveBeenCalled();
    const confirm = within(panel).getByRole("alertdialog", { name: "Remove block" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Remove block" }));
    await waitFor(() => expect(removeBlock).toHaveBeenCalledWith(4, "v1"));
  });

  test("declining the removal keeps the block", async () => {
    const { ui, removeBlock } = setup();
    render(ui());
    const panel = await open();
    fireEvent.click(await within(panel).findByRole("button", { name: "Remove block…" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Keep block" }));
    expect(removeBlock).not.toHaveBeenCalled();
    expect(within(panel).getByRole("button", { name: "Save block" })).toBeDefined();
  });
});

describe("a block with a warning", () => {
  test("shows the warning and the raw line and offers only Remove", async () => {
    const bad = scheduleBlock({
      rule: undefined,
      date: undefined,
      raw: "- 10:00-11:00 Deep work",
      warning: { line: 4, kind: "no-schedule", message: "Add a day (@2026-12-21) or a repeat (@daily, @mon)" },
    });
    const { ui, editBlock, removeBlock } = setup([bad]);
    render(ui());
    const panel = await open();
    expect(await within(panel).findByText(/Add a day/)).toBeDefined();
    expect(within(panel).getByLabelText("Raw line").textContent).toBe("- 10:00-11:00 Deep work");
    expect(within(panel).queryByRole("button", { name: "Save block" })).toBeNull();
    expect(within(panel).queryByLabelText("Title")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Remove block…" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Remove block" }));
    await waitFor(() => expect(removeBlock).toHaveBeenCalledWith(4, "v1"));
    expect(editBlock).not.toHaveBeenCalled();
  });
});

describe("a hand edit racing the panel", () => {
  test("a 409 shows a changed-elsewhere choice, not a silent write", async () => {
    const { ui, editBlock } = setup();
    editBlock.mockImplementationOnce(async () => {
      throw new ApiError(409, "Core/Schedule.md changed outside this editor since it was opened");
    });
    render(ui());
    const panel = await open();
    await loadedTitle(panel);
    fireEvent.change(within(panel).getByLabelText("Title"), { target: { value: "Focus" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Save block" }));
    const choice = await screen.findByRole("alertdialog", { name: "Changed elsewhere" });
    expect(editBlock).toHaveBeenCalledTimes(1);
    expect(within(choice).getByRole("button", { name: "Reload the block" })).toBeDefined();
    // The panel stays open: nothing was lost and nothing was forced.
    expect(screen.getByRole("dialog", { name: "Schedule block" })).toBeDefined();
  });

  test("Keep my change repeats it at the new version when the block's own line is untouched", async () => {
    const { ui, editBlock, readSchedule } = setup();
    editBlock.mockImplementationOnce(async () => {
      throw new ApiError(409, "changed");
    });
    render(ui());
    const panel = await open();
    await loadedTitle(panel);
    fireEvent.change(within(panel).getByLabelText("Title"), { target: { value: "Focus" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Save block" }));
    const keep = await screen.findByRole("button", { name: "Keep my change" });
    readSchedule.mockImplementationOnce(async () => ({ version: "v2", blocks: [scheduleBlock()] }));
    fireEvent.click(keep);
    await waitFor(() => expect(editBlock).toHaveBeenCalledTimes(2));
    expect(editBlock.mock.calls[1]?.[1]).toBe("v2");
  });

  test("Keep my change refuses when the block's line was edited", async () => {
    const { ui, editBlock, readSchedule } = setup();
    editBlock.mockImplementationOnce(async () => {
      throw new ApiError(409, "changed");
    });
    render(ui());
    const panel = await open();
    await loadedTitle(panel);
    fireEvent.click(within(panel).getByRole("button", { name: "Save block" }));
    const keep = await screen.findByRole("button", { name: "Keep my change" });
    readSchedule.mockImplementationOnce(async () => ({ version: "v2", blocks: [scheduleBlock({ raw: "- 10:00-11:00 Deep work @daily" })] }));
    fireEvent.click(keep);
    await waitFor(() => expect(screen.getAllByRole("alert").some((node) => /edited elsewhere/.test(node.textContent ?? ""))).toBe(true));
    expect(editBlock).toHaveBeenCalledTimes(1);
  });

  test("a block that moved since the calendar was read is reported, not edited", async () => {
    const { ui, readSchedule, editBlock } = setup();
    readSchedule.mockImplementation(async () => ({ version: "v1", blocks: [scheduleBlock({ title: "Something else" })] }));
    render(ui());
    fireEvent.click(await screen.findByLabelText("Deep work 10:00 to 11:00"));
    expect(await screen.findByRole("alertdialog", { name: "Changed elsewhere" })).toBeDefined();
    expect(editBlock).not.toHaveBeenCalled();
  });
});
