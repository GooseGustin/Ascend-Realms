import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RealmImportScan } from "@ascend/shared";
import { ImportRealmDialog, formatBytes } from "../src/ImportRealmDialog";

const realFetch = globalThis.fetch;
const calls: Array<{ url: string; method: string }> = [];

const scan = (extra: Partial<RealmImportScan> = {}): RealmImportScan => ({
  name: "Reading",
  files: 12,
  bytes: 3 * 1024 * 1024,
  skipped: [{ path: ".obsidian", reason: "hidden folder (starts with a dot)" }],
  warnings: [],
  refusal: undefined,
  nameError: undefined,
  ...extra,
});

function serve(answer: RealmImportScan) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

beforeEach(() => {
  calls.length = 0;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

async function toConfirmation() {
  render(<ImportRealmDialog onCancel={() => undefined} onImported={() => undefined} />);
  fireEvent.change(screen.getByLabelText("Folder path"), { target: { value: "C:\\Users\\me\\Reading" } });
  fireEvent.click(screen.getByText("Check folder"));
  await screen.findByText("Copy this folder into a new Realm");
}

describe("the copy-a-folder dialog", () => {
  test("formats sizes", () => {
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MB");
  });

  test("the confirmation says it is a copy, shows the counts and the skipped list, and enables the button", async () => {
    serve(scan());
    await toConfirmation();
    expect(screen.getByText(/not linked/i).textContent).toContain("never appear in the other");
    expect(screen.getByText(".obsidian")).toBeTruthy();
    expect((screen.getByLabelText("Realm name") as HTMLInputElement).value).toBe("Reading");
    expect((screen.getByText("Copy into new Realm") as HTMLButtonElement).disabled).toBe(false);
    // Only the preview was requested; nothing was copied.
    expect(calls.map((call) => call.url)).toEqual(["/api/realm/import/scan"]);
  });

  test("a name already in use, or a folder over the ceiling, keeps the button disabled", async () => {
    serve(scan({ nameError: 'There is already something called "Reading" in the vault.' }));
    await toConfirmation();
    expect((screen.getByText("Copy into new Realm") as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    serve(scan({ refusal: "That folder holds more than 50,000 files." }));
    await toConfirmation();
    expect((screen.getByText("Copy into new Realm") as HTMLButtonElement).disabled).toBe(true);
  });

  test("a warning is shown and does not block the button", async () => {
    serve(scan({ warnings: ["This folder holds 6,000 files."] }));
    await toConfirmation();
    expect(screen.getByText("This folder holds 6,000 files.")).toBeTruthy();
    await waitFor(() => expect((screen.getByText("Copy into new Realm") as HTMLButtonElement).disabled).toBe(false));
  });
});
