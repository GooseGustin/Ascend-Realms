import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { InboxDestination, InboxItem } from "@ascend/shared";
import { ApiError } from "../src/api";
import { TriagePanel, destinationsFor, type InboxClient } from "../src/panels/TriagePanel";

afterEach(cleanup);

const FIRST: InboxItem = { hash: "a", line: 5, text: "Buy a domain", reviewedAt: undefined };
const SECOND: InboxItem = { hash: "b", line: 7, text: "Read the RFC", reviewedAt: undefined };
const KEPT: InboxItem = { hash: "c", line: 9, text: "Old idea", reviewedAt: "2026-11-25T09:00" };

/** An in-memory inbox behind the client seam, recording what was asked of it. */
function fakeClient(initial: InboxItem[]) {
  let items = [...initial];
  const remaining = () => items.filter((item) => !item.reviewedAt).length;
  const remove = (item: InboxItem) => {
    items = items.filter((other) => other.hash !== item.hash);
    return { inboxCount: remaining() };
  };
  const filed: { item: InboxItem; destination: InboxDestination }[] = [];
  const client: InboxClient = {
    list: mock(async () => ({ items, inboxCount: remaining() })),
    file: mock(async (item: InboxItem, destination: InboxDestination) => {
      filed.push({ item, destination });
      return remove(item);
    }),
    keep: mock(async (item: InboxItem) => {
      items = items.map((other) =>
        other.hash === item.hash ? { ...other, reviewedAt: "2026-11-25T10:00" } : other,
      );
      return { inboxCount: remaining() };
    }),
    drop: mock(async (item: InboxItem) => remove(item)),
  };
  return { client, filed };
}

function renderPanel(client: InboxClient, onInboxChanged = mock((_count: number) => undefined)) {
  render(
    <TriagePanel
      realm="Coding"
      realms={["Core", "Coding"]}
      files={["Coding/Tasks.md", "Coding/Projects/Launch/index.md", "Coding/Reading.md", "Core/Inbox.md"]}
      onInboxChanged={onInboxChanged}
      onClose={() => undefined}
      client={client}
    />,
  );
  return onInboxChanged;
}

describe("destinationsFor", () => {
  test("offers each Realm's task list, each project, and other notes, never the inbox", () => {
    const keys = destinationsFor(["Core", "Coding"], [
      "Coding/Tasks.md",
      "Coding/Projects/Launch/index.md",
      "Coding/Reading.md",
      "Core/Inbox.md",
      "Coding/.realm.md",
    ]).map((option) => option.key);
    expect(keys).toEqual([
      "realm:Core",
      "realm:Coding",
      "project:Coding/Launch",
      "note:Coding/Reading.md",
    ]);
  });
});

describe("TriagePanel", () => {
  test("lists untriaged items and keeps kept ones apart", async () => {
    const { client } = fakeClient([FIRST, SECOND, KEPT]);
    const onInboxChanged = renderPanel(client);
    await screen.findByText("Buy a domain");
    expect(screen.getByText("Read the RFC")).toBeTruthy();
    expect(screen.getByText("Kept (1)")).toBeTruthy();
    expect(onInboxChanged).toHaveBeenLastCalledWith(2);
  });

  test("files into the current Realm's task list by default and reports the new count", async () => {
    const { client, filed } = fakeClient([FIRST, SECOND]);
    const onInboxChanged = renderPanel(client);
    await screen.findByText("Buy a domain");

    fireEvent.click(screen.getAllByText("File")[0]!);
    fireEvent.submit(screen.getByRole("combobox").closest("form")!);

    await waitFor(() => expect(filed).toHaveLength(1));
    expect(filed[0]?.destination).toEqual({ kind: "realm-tasks", realm: "Coding" });
    await waitFor(() => expect(screen.queryByText("Buy a domain")).toBeNull());
    expect(onInboxChanged).toHaveBeenLastCalledWith(1);
  });

  test("a chosen project is where the item goes", async () => {
    const { client, filed } = fakeClient([FIRST]);
    renderPanel(client);
    await screen.findByText("Buy a domain");

    fireEvent.click(screen.getByText("File"));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "project:Coding/Launch" } });
    fireEvent.submit(screen.getByRole("combobox").closest("form")!);

    await waitFor(() => expect(filed).toHaveLength(1));
    expect(filed[0]?.destination).toEqual({ kind: "project", realm: "Coding", project: "Launch" });
  });

  test("keep and drop each go through the client and update the badge", async () => {
    const { client } = fakeClient([FIRST, SECOND]);
    const onInboxChanged = renderPanel(client);
    await screen.findByText("Buy a domain");

    fireEvent.click(screen.getAllByText("Keep")[0]!);
    await waitFor(() => expect(client.keep).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onInboxChanged).toHaveBeenLastCalledWith(1));

    fireEvent.click(screen.getAllByText("Drop")[0]!);
    await waitFor(() => expect(client.drop).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onInboxChanged).toHaveBeenLastCalledWith(0));
    expect(screen.getByText(/The inbox is clear/)).toBeTruthy();
  });

  test("a conflict reloads the list and says so instead of guessing", async () => {
    const { client } = fakeClient([FIRST]);
    client.drop = mock(async () => {
      throw new ApiError(409, "inbox changed");
    });
    renderPanel(client);
    await screen.findByText("Buy a domain");

    fireEvent.click(screen.getByText("Drop"));
    await screen.findByText(/changed since it was loaded/);
    expect(client.list).toHaveBeenCalledTimes(2);
  });
});
