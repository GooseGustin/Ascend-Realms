import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { Preset, ProtectionGap } from "@ascend/shared";
import { formatDuration, gapTitle, ProtectionGaps } from "../src/focus/ProtectionGaps";
import { FocusSettings, type PresetClient } from "../src/focus/FocusSettings";

afterEach(cleanup);

// Issue #22: the app lists the Protection Gaps the Service recorded.

const NOW = Date.parse("2026-11-28T15:00:00Z");

const CLOSED: ProtectionGap = {
  id: 1,
  kind: "no-extension",
  browser: undefined,
  code: undefined,
  detail: undefined,
  startedAt: "2026-11-28T09:00:00.000Z",
  endedAt: "2026-11-28T09:18:00.000Z",
};
const INCOGNITO: ProtectionGap = {
  id: 2,
  kind: "incognito",
  browser: "Chrome",
  code: undefined,
  detail: undefined,
  startedAt: "2026-11-28T12:55:00.000Z",
  endedAt: undefined,
};
const RULESET: ProtectionGap = {
  id: 3,
  kind: "fault",
  browser: "Edge",
  code: "ruleset:adult",
  detail: "Rule count limit exceeded",
  startedAt: "2026-11-28T14:00:00.000Z",
  endedAt: undefined,
};

describe("gap wording", () => {
  test("each kind says what was off and where", () => {
    expect(gapTitle(CLOSED)).toBe("No extension heartbeat");
    expect(gapTitle(INCOGNITO)).toBe("Incognito without extension access · Chrome");
    expect(gapTitle(RULESET)).toBe("Ruleset “adult” failed to enable · Edge");
    expect(gapTitle({ ...RULESET, code: "dnr:dynamic" })).toBe("Blocking rules failed to apply · Edge");
    expect(gapTitle({ ...RULESET, code: "other:thing" })).toBe("Extension fault “other:thing” · Edge");
  });

  test("durations read in minutes and hours", () => {
    expect(formatDuration(30_000)).toBe("under a minute");
    expect(formatDuration(18 * 60_000)).toBe("18 min");
    expect(formatDuration(125 * 60_000)).toBe("2 h 5 min");
    expect(formatDuration(120 * 60_000)).toBe("2 h");
  });
});

describe("ProtectionGaps", () => {
  test("lists open and closed gaps, marking the open ones as ongoing", async () => {
    render(<ProtectionGaps load={async () => ({ gaps: [RULESET, INCOGNITO, CLOSED] })} now={() => NOW} />);

    const list = await screen.findByRole("list", { name: "Protection Gaps" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain("Ruleset “adult” failed to enable · Edge");
    expect(rows[0]!.textContent).toContain("ongoing · 1 h");
    expect(rows[0]!.textContent).toContain("Rule count limit exceeded");
    expect(rows[1]!.textContent).toContain("ongoing · 2 h 5 min");
    expect(rows[2]!.textContent).toContain("18 min");
    expect(rows[2]!.textContent).not.toContain("ongoing");
    expect(screen.getByText("2 open")).toBeTruthy();
  });

  test("says so when there are none, and that gaps stay out of the vault", async () => {
    render(<ProtectionGaps load={async () => ({ gaps: [] })} />);
    expect(await screen.findByText("No Protection Gaps recorded.")).toBeTruthy();
    expect(screen.getByText(/not\s+written to the vault/)).toBeTruthy();
  });

  test("reads again when the revision moves", async () => {
    const load = mock(async () => ({ gaps: [] as ProtectionGap[] }));
    const view = render(<ProtectionGaps revision={0} load={load} />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    load.mockImplementation(async () => ({ gaps: [INCOGNITO] }));
    view.rerender(<ProtectionGaps revision={1} load={load} />);
    expect(await screen.findByText("Incognito without extension access · Chrome")).toBeTruthy();
  });

  test("appears on the Focus settings page", async () => {
    const client: PresetClient = {
      list: async () => ({ presets: [] as Preset[] }),
      create: async () => ({ presets: [] }),
      update: async () => ({ presets: [] }),
      remove: async () => ({ presets: [] }),
    };
    render(
      <FocusSettings onClose={() => undefined} client={client} loadGaps={async () => ({ gaps: [CLOSED] })} />,
    );
    const section = await screen.findByRole("region", { name: /Protection Gaps/ });
    expect(await within(section).findByText("No extension heartbeat")).toBeTruthy();
  });
});
