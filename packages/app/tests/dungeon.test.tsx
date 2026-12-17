import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DungeonOverview, DungeonRun, DungeonState, Preset, Realm, SessionRecord } from "@ascend/shared";
import { resolveEffectiveRules } from "@ascend/shared";
import { ApiError } from "../src/api";
import {
  DungeonPanel,
  formatRemaining,
  launcherChoices,
  type DungeonClient,
} from "../src/panels/DungeonPanel";
import { shortcutFor } from "../src/shortcuts";

afterEach(cleanup);

const PHRASE = "I am choosing distraction over my goal";
const MINUTE = 60_000;

const DEEP: Preset = {
  name: "Deep",
  allowlist: ["docs.rs"],
  blocklist: ["facebook.com", "reddit.com", "youtube.com"],
  hard: ["facebook.com"],
  soft: ["reddit.com"],
  phrase: PHRASE,
  suggestedMinutes: 50,
};
const SKIM: Preset = { ...DEEP, name: "Skim", phrase: undefined, suggestedMinutes: 15 };
const WRITE: Preset = { ...DEEP, name: "Write", suggestedMinutes: 90 };

const REALMS: Realm[] = [
  { path: "Core", name: "Core", config: { presets: [], allowlist: [] } },
  {
    path: "Coding",
    name: "Coding",
    config: { presets: ["Deep", "Skim"], "default-preset": "Deep", allowlist: ["github.com"] },
  },
];

/**
 * A Service behind the client seam: a tiny state machine that answers the way
 * the real one does, so the panel is driven through its states by clicks.
 */
function fakeClient(presets: Preset[] = [DEEP, SKIM, WRITE]) {
  const now = Date.now();
  let run: (DungeonRun & { phrase: string | undefined }) | undefined;
  let last: SessionRecord | undefined;
  const state = (): DungeonState => ({
    now,
    run: run ? { ...run } : undefined,
    last,
  });
  const close = (): void => {
    if (!run) return;
    last = {
      id: run.id,
      realm: run.realm,
      preset: run.preset,
      startedAt: run.startedAt,
      endedAt: now + 20 * MINUTE,
      focusMinutes: 20,
      interruptions: run.interruptions,
      overrides: run.overrides + 1,
      blockedAttempts: 0,
      reason: "ended-early",
      path: "Core/Sessions/2026-11-28.md",
    };
    run = undefined;
  };
  const client: DungeonClient = {
    state: mock(async (): Promise<DungeonOverview> => ({ ...state(), presets, alwaysBlocked: [] })),
    start: mock(async (input) => {
      const preset = presets.find((item) => item.name === input.preset);
      run = {
        id: "run-1",
        realm: input.realm,
        preset: input.preset,
        status: "running",
        startedAt: now,
        endsAt: now + input.minutes * MINUTE,
        pausedAt: undefined,
        pausedMs: 0,
        interruptions: 0,
        overrides: 0,
        blockedAttempts: 0,
        needsPhrase: preset?.phrase !== undefined,
        rules: resolveEffectiveRules([], preset),
        passes: [],
        phrase: preset?.phrase,
      };
      return state();
    }),
    pause: mock(async () => {
      if (run) run = { ...run, status: "paused", pausedAt: now, interruptions: run.interruptions + 1 };
      return state();
    }),
    resume: mock(async () => {
      if (run) run = { ...run, status: "running", pausedAt: undefined };
      return state();
    }),
    extend: mock(async (minutes: number) => {
      if (run) run = { ...run, endsAt: run.endsAt + minutes * MINUTE };
      return state();
    }),
    shorten: mock(async (minutes: number, phrase: string | undefined) => {
      if (run?.phrase !== undefined && phrase !== run.phrase) throw new ApiError(400, "That is not the Preset's phrase");
      if (run) run = { ...run, endsAt: run.endsAt - minutes * MINUTE, overrides: run.overrides + 1 };
      return state();
    }),
    end: mock(async (phrase: string | undefined) => {
      if (run?.phrase !== undefined && phrase !== run.phrase) throw new ApiError(400, "That is not the Preset's phrase");
      close();
      return state();
    }),
    dismiss: mock(async () => {
      last = undefined;
      return state();
    }),
  };
  return client;
}

function renderPanel(client: DungeonClient, props: { realm?: string; focusRequest?: number } = {}) {
  const onOpenNote = mock((_path: string) => undefined);
  const view = render(
    <DungeonPanel
      realm={props.realm ?? "Coding"}
      realms={REALMS}
      focusRequest={props.focusRequest ?? 0}
      onOpenNote={onOpenNote}
      onClose={() => undefined}
      client={client}
    />,
  );
  return { ...view, onOpenNote };
}

function pressed(name: string): string | null {
  return screen.getByRole("button", { name }).getAttribute("aria-pressed");
}

describe("launcherChoices", () => {
  test("surfaces the Realm's Presets with its default selected", () => {
    const choices = launcherChoices(REALMS[1], [DEEP, SKIM, WRITE]);
    expect(choices.surfaced.map((preset) => preset.name)).toEqual(["Deep", "Skim"]);
    expect(choices.defaultPreset).toBe("Deep");
  });

  test("a Realm that names no Presets surfaces them all", () => {
    const choices = launcherChoices(REALMS[0], [DEEP, SKIM]);
    expect(choices.surfaced.map((preset) => preset.name)).toEqual(["Deep", "Skim"]);
    expect(choices.defaultPreset).toBe("Deep");
  });

  test("a default the Realm does not list is surfaced first", () => {
    const realm: Realm = { path: "W", name: "W", config: { presets: ["Skim"], "default-preset": "Write" } };
    expect(launcherChoices(realm, [DEEP, SKIM, WRITE]).surfaced.map((preset) => preset.name)).toEqual([
      "Write",
      "Skim",
    ]);
  });
});

describe("formatRemaining", () => {
  test("counts down in minutes and seconds, with hours past an hour, never below zero", () => {
    expect(formatRemaining(50 * MINUTE)).toBe("50:00");
    expect(formatRemaining(61 * 1000)).toBe("01:01");
    expect(formatRemaining(90 * MINUTE)).toBe("1:30:00");
    expect(formatRemaining(-5000)).toBe("00:00");
  });
});

describe("the Dungeon shortcut", () => {
  test("Mod+J opens the Dungeon panel", () => {
    const chord = { key: "j", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false };
    expect(shortcutFor(chord)).toEqual({ type: "dungeon" });
  });
});

describe("DungeonPanel — the launcher", () => {
  test("defaults to the current Realm Tab, its default Preset and the suggested duration", async () => {
    renderPanel(fakeClient());
    await screen.findByRole("button", { name: "Start" });
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("Coding");
    expect(pressed("Deep")).toBe("true");
    expect(pressed("Skim")).toBe("false");
    // Write is not surfaced by Coding, so it waits behind All….
    expect(screen.queryByRole("button", { name: "Write" })).toBeNull();
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("50");
  });

  test("All… shows every Preset, and choosing one brings its duration", async () => {
    renderPanel(fakeClient());
    fireEvent.click(await screen.findByRole("button", { name: "All…" }));
    fireEvent.click(screen.getByRole("button", { name: "Write" }));
    expect(pressed("Write")).toBe("true");
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("90");
    fireEvent.click(screen.getByRole("button", { name: "Fewer" }));
    // The selection stays visible after the list folds back.
    expect(pressed("Write")).toBe("true");
  });

  test("Edit Presets… opens Focus settings, and a Preset chosen there is selected with its duration", async () => {
    const onOpenFocusSettings = mock((_choose: (name: string) => void) => undefined);
    render(
      <DungeonPanel
        realm="Coding"
        realms={REALMS}
        onOpenNote={() => undefined}
        onOpenFocusSettings={onOpenFocusSettings}
        onClose={() => undefined}
        client={fakeClient()}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Edit Presets…" }));
    expect(onOpenFocusSettings).toHaveBeenCalledTimes(1);
    const choose = onOpenFocusSettings.mock.calls[0]![0];
    act(() => choose("Write"));
    expect(pressed("Write")).toBe("true");
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("90");
  });

  test("the launcher reads the Presets again when they change", async () => {
    const client = fakeClient();
    const view = render(
      <DungeonPanel realm="Coding" realms={REALMS} onOpenNote={() => undefined} onClose={() => undefined} client={client} />,
    );
    await screen.findByRole("button", { name: "Start" });
    expect(client.state).toHaveBeenCalledTimes(1);
    view.rerender(
      <DungeonPanel
        realm="Coding"
        realms={REALMS}
        presetRevision={1}
        onOpenNote={() => undefined}
        onClose={() => undefined}
        client={client}
      />,
    );
    await waitFor(() => expect(client.state).toHaveBeenCalledTimes(2));
  });

  test("the steppers move the duration by five minutes", async () => {
    renderPanel(fakeClient());
    await screen.findByRole("button", { name: "Start" });
    fireEvent.click(screen.getByRole("button", { name: "Five minutes longer" }));
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("55");
    fireEvent.click(screen.getByRole("button", { name: "Five minutes shorter" }));
    fireEvent.click(screen.getByRole("button", { name: "Five minutes shorter" }));
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("45");
  });

  test("the rules summary expands to the effective allowlist, Hard and Soft blocks", async () => {
    renderPanel(fakeClient());
    const summary = await screen.findByRole("button", { name: /Rules: 2 allowed · 3 blocked/ });
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(summary);
    // The Realm's github.com united with the Preset's docs.rs.
    expect(screen.getByText("github.com")).toBeTruthy();
    expect(screen.getByText("docs.rs")).toBeTruthy();
    expect(screen.getByText("Hard blocks")).toBeTruthy();
    expect(screen.getByText("facebook.com")).toBeTruthy();
    expect(screen.getByText("Soft blocks")).toBeTruthy();
    expect(screen.getByText("reddit.com")).toBeTruthy();
  });

  test("the summary puts the Always-Blocked List first, and no allowlist reopens a site on it", async () => {
    const client = fakeClient();
    const base = client.state;
    // github.com is on the Realm's allowlist.
    client.state = mock(async () => ({ ...(await base()), alwaysBlocked: ["github.com"] }));
    renderPanel(client);
    const summary = await screen.findByRole("button", { name: /Rules: 1 allowed · 4 blocked/ });
    fireEvent.click(summary);
    expect(screen.getByText("Always blocked")).toBeTruthy();
    expect(screen.getAllByText("github.com")).toHaveLength(1);
  });

  test("No Preset blocks nothing per run", async () => {
    renderPanel(fakeClient());
    fireEvent.click(await screen.findByRole("button", { name: "No Preset" }));
    expect(screen.getByRole("button", { name: /Rules: 0 allowed · 0 blocked/ })).toBeTruthy();
  });

  test("the keyboard shortcut's focus request lands on Start", async () => {
    const client = fakeClient();
    const { rerender } = renderPanel(client, { focusRequest: 1 });
    const start = await screen.findByRole("button", { name: "Start" });
    await waitFor(() => expect(document.activeElement).toBe(start));
    (screen.getByRole("combobox") as HTMLSelectElement).focus();
    rerender(
      <DungeonPanel
        realm="Coding"
        realms={REALMS}
        focusRequest={2}
        onOpenNote={() => undefined}
        onClose={() => undefined}
        client={client}
      />,
    );
    await waitFor(() => expect(document.activeElement).toBe(start));
  });
});

describe("DungeonPanel — running", () => {
  async function started(client = fakeClient()) {
    const view = renderPanel(client);
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    await screen.findByRole("timer");
    return { client, ...view };
  }

  test("Start sends the chosen Realm, Preset and duration, then counts down", async () => {
    const { client } = await started();
    expect(client.start).toHaveBeenCalledWith({ realm: "Coding", preset: "Deep", minutes: 50 });
    expect(screen.getByRole("timer").textContent).toMatch(/^(50:00|49:5\d)$/);
    expect(screen.getByText("Coding · Deep")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Pause/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "+5m" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "End early" })).toBeTruthy();
  });

  test("the Realm stays fixed when the Realm Tab changes mid-run", async () => {
    const { client, rerender } = await started();
    rerender(
      <DungeonPanel realm="Core" realms={REALMS} onOpenNote={() => undefined} onClose={() => undefined} client={client} />,
    );
    expect(screen.getByText("Coding · Deep")).toBeTruthy();
  });

  test("Pause becomes Resume", async () => {
    await started();
    fireEvent.click(screen.getByRole("button", { name: /Pause/ }));
    await screen.findByRole("button", { name: /Resume/ });
    expect(screen.getByText(/Paused/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Resume/ }));
    await screen.findByRole("button", { name: /Pause/ });
  });

  test("+5m extends without asking for anything", async () => {
    const { client } = await started();
    fireEvent.click(screen.getByRole("button", { name: "+5m" }));
    await waitFor(() => expect(client.extend).toHaveBeenCalledWith(5));
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("End early asks for the phrase inline, never in a browser dialog", async () => {
    const prompt = mock(() => null);
    const confirm = mock(() => false);
    const alert = mock(() => undefined);
    Object.assign(window, { prompt, confirm, alert });

    const { client } = await started();
    fireEvent.click(screen.getByRole("button", { name: "End early" }));
    const field = screen.getByLabelText(/Type the Preset/);
    fireEvent.change(field, { target: { value: "let me out" } });
    fireEvent.click(screen.getByRole("button", { name: "End now" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not the Preset's phrase");
    // Still running, and the form stays for another try.
    expect(screen.getByRole("timer")).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Type the Preset/), { target: { value: PHRASE } });
    fireEvent.click(screen.getByRole("button", { name: "End now" }));
    await screen.findByText("Ended early");
    expect(client.end).toHaveBeenLastCalledWith(PHRASE);
    expect(prompt).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  test("the phrase must be typed: paste and drop are refused", async () => {
    await started();
    fireEvent.click(screen.getByRole("button", { name: "End early" }));
    const field = screen.getByLabelText(/Type the Preset/);
    // fireEvent returns false when a handler cancelled the event.
    expect(fireEvent.paste(field)).toBe(false);
    expect(fireEvent.drop(field)).toBe(false);
  });

  test("−5m asks for the phrase too, because shortening is ending early", async () => {
    const { client } = await started();
    fireEvent.click(screen.getByRole("button", { name: "−5m" }));
    fireEvent.change(screen.getByLabelText(/Type the Preset/), { target: { value: PHRASE } });
    fireEvent.click(screen.getByRole("button", { name: "Shorten" }));
    await waitFor(() => expect(client.shorten).toHaveBeenCalledWith(5, PHRASE));
    await waitFor(() => expect(screen.queryByLabelText(/Type the Preset/)).toBeNull());
  });

  test("a Preset-less run ends early without a phrase field", async () => {
    const client = fakeClient();
    renderPanel(client);
    fireEvent.click(await screen.findByRole("button", { name: "No Preset" }));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByRole("timer");
    fireEvent.click(screen.getByRole("button", { name: "End early" }));
    expect(screen.queryByLabelText(/Type the Preset/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "End now" }));
    await screen.findByText("Ended early");
    expect(client.end).toHaveBeenCalledWith(undefined);
  });
});

describe("DungeonPanel — ended", () => {
  test("summarises the Session, links its note, and Start another returns to the launcher", async () => {
    const client = fakeClient();
    const { onOpenNote } = renderPanel(client);
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    fireEvent.click(await screen.findByRole("button", { name: "End early" }));
    fireEvent.change(screen.getByLabelText(/Type the Preset/), { target: { value: PHRASE } });
    fireEvent.click(screen.getByRole("button", { name: "End now" }));

    await screen.findByText("Ended early");
    expect(screen.getByText("Focus minutes")).toBeTruthy();
    expect(screen.getByText("20")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open the Session note" }));
    expect(onOpenNote).toHaveBeenCalledWith("Core/Sessions/2026-11-28.md");

    fireEvent.click(screen.getByRole("button", { name: "Start another" }));
    await screen.findByRole("button", { name: "Start" });
    expect(client.dismiss).toHaveBeenCalled();
  });

  test("a run that ended while the tab was closed opens as its summary", async () => {
    const record: SessionRecord = {
      id: "r",
      realm: "Coding",
      preset: "Deep",
      startedAt: Date.now() - 50 * MINUTE,
      endedAt: Date.now(),
      focusMinutes: 46,
      interruptions: 2,
      overrides: 0,
      blockedAttempts: 0,
      reason: "completed",
      path: "Core/Sessions/2026-11-28.md",
    };
    const client = fakeClient();
    client.state = mock(async () => ({ now: Date.now(), run: undefined, last: record, presets: [DEEP], alwaysBlocked: [] }));
    renderPanel(client);
    await screen.findByText("Dungeon complete");
    expect(screen.getByText("46")).toBeTruthy();
  });
});

describe("DungeonPanel — blocked attempts", () => {
  test("a running Dungeon shows how many page loads its Hard Blocks stopped", async () => {
    const now = Date.now();
    const client = fakeClient();
    client.state = mock(async () => ({
      now,
      run: {
        id: "run-1",
        realm: "Coding",
        preset: "Deep",
        status: "running" as const,
        startedAt: now - 5 * MINUTE,
        endsAt: now + 45 * MINUTE,
        pausedAt: undefined,
        pausedMs: 0,
        interruptions: 0,
        overrides: 0,
        blockedAttempts: 3,
        needsPhrase: true,
        rules: resolveEffectiveRules([], DEEP),
        passes: [],
      },
      last: undefined,
      presets: [DEEP],
      alwaysBlocked: [],
    }));
    renderPanel(client);
    await screen.findByRole("timer");
    expect(screen.getByText(/3 blocked/)).toBeTruthy();
  });
});

describe("DungeonPanel — Soft Block passes", () => {
  test("a running Dungeon shows its Overrides and which Soft Blocks are open, and until when", async () => {
    const now = Date.now();
    const until = now + 8 * MINUTE;
    const client = fakeClient();
    client.state = mock(async () => ({
      now,
      run: {
        id: "run-1",
        realm: "Coding",
        preset: "Deep",
        status: "running" as const,
        startedAt: now - 5 * MINUTE,
        endsAt: now + 45 * MINUTE,
        pausedAt: undefined,
        pausedMs: 0,
        interruptions: 0,
        overrides: 2,
        blockedAttempts: 0,
        needsPhrase: true,
        rules: resolveEffectiveRules([], DEEP),
        passes: [
          { host: "reddit.com", until },
          { host: "x.com", until: now - 1_000 },
        ],
      },
      last: undefined,
      presets: [DEEP],
      alwaysBlocked: [],
    }));
    renderPanel(client);
    await screen.findByRole("timer");
    expect(screen.getByText(/2 overrides/)).toBeTruthy();
    const open = screen.getByRole("list", { name: "Open Soft Blocks" });
    expect(open.textContent).toContain("reddit.com open until");
    // A pass whose time has come is not shown as open.
    expect(open.textContent).not.toContain("x.com");
  });
});
