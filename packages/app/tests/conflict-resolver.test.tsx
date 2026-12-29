import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GitConflict } from "@ascend/shared";
import { ConflictResolver, type ConflictClient } from "../src/ConflictResolver";

afterEach(cleanup);

const BOTH: GitConflict = {
  path: "Core/Daily/2026-12-29.md",
  hereExists: true,
  thereExists: true,
  herePreview: "Gym at 6",
  therePreview: "Read chapter 3",
};
const GONE: GitConflict = {
  path: "Old.md",
  hereExists: true,
  thereExists: false,
  herePreview: "still here",
  therePreview: undefined,
};

function fakeClient(conflicts: GitConflict[], resolve?: ConflictClient["resolve"]) {
  return {
    conflicts: mock(async () => ({ ok: true, conflicts })),
    resolve: mock(resolve ?? (async () => ({ ok: true, message: "Resolved and synced", pushed: true }))),
  } satisfies ConflictClient;
}

describe("ConflictResolver", () => {
  test("shows each note with both versions and says how it conflicted", async () => {
    render(<ConflictResolver client={fakeClient([BOTH, GONE])} onResolved={() => undefined} />);
    expect(await screen.findByText("Core/Daily/2026-12-29.md")).toBeTruthy();
    expect(screen.getByText("Gym at 6")).toBeTruthy();
    expect(screen.getByText("Read chapter 3")).toBeTruthy();
    expect(screen.getByText("Changed on both computers.")).toBeTruthy();
    expect(screen.getByText("Changed here, and deleted on the other computer.")).toBeTruthy();
    expect(screen.getByText("This note does not exist on this side.")).toBeTruthy();
  });

  test("Apply stays off until every note has a choice, then sends them all at once", async () => {
    const client = fakeClient([BOTH, GONE]);
    const onResolved = mock(() => undefined);
    render(<ConflictResolver client={client} onResolved={onResolved} />);
    await screen.findByText("Old.md");
    const apply = screen.getByRole("button", { name: "Apply my choices" }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);

    const first = screen.getAllByLabelText("Keep this computer's version");
    fireEvent.click(first[0] as HTMLElement);
    expect(apply.disabled).toBe(true);
    fireEvent.click(screen.getAllByLabelText(/Keep both/)[1] as HTMLElement);
    expect(apply.disabled).toBe(false);

    fireEvent.click(apply);
    await waitFor(() => expect(onResolved).toHaveBeenCalled());
    expect(client.resolve).toHaveBeenCalledWith({ "Core/Daily/2026-12-29.md": "mine", "Old.md": "both" });
  });

  test("a refusal from the Service is shown and nothing is reported resolved", async () => {
    const client = fakeClient([BOTH], async () => ({ ok: false, message: "The other computer changed again", pushed: false }));
    const onResolved = mock(() => undefined);
    render(<ConflictResolver client={client} onResolved={onResolved} />);
    await screen.findByText(BOTH.path);
    fireEvent.click(screen.getByLabelText("Keep the other computer's version"));
    fireEvent.click(screen.getByRole("button", { name: "Apply my choices" }));
    expect(await screen.findByText("The other computer changed again")).toBeTruthy();
    expect(onResolved).not.toHaveBeenCalled();
  });

  test("says so when the notes cannot be listed", async () => {
    const client = { conflicts: mock(async () => ({ ok: false, message: "git fetch failed: offline" })), resolve: mock(async () => ({ ok: true, message: "", pushed: true })) };
    render(<ConflictResolver client={client} onResolved={() => undefined} />);
    expect(await screen.findByText("git fetch failed: offline")).toBeTruthy();
  });
});
