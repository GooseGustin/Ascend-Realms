import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AlwaysBlockedList } from "@ascend/shared";
import { ApiError } from "../src/api";
import { AlwaysBlocked, type AlwaysBlockedClient } from "../src/focus/AlwaysBlocked";

afterEach(cleanup);

/**
 * The Service behind the client seam: the enforced list and the file, which
 * an add writes to both, so every assertion is about what the user would see
 * and what the Service was asked.
 */
function fakeClient(sites: string[] = ["reddit.com"], removedFromFile: string[] = []) {
  let list: AlwaysBlockedList = { sites: [...sites], removedFromFile: [...removedFromFile] };
  const client = {
    list: mock(async () => structuredClone(list)),
    add: mock(async (site: string) => {
      if (site === "refused.com") throw new ApiError(400, '"refused.com" is not a site');
      list = {
        sites: [...new Set([...list.sites, site])].sort(),
        removedFromFile: list.removedFromFile.filter((item) => item !== site),
      };
      return structuredClone(list);
    }),
    /** Stands in for a hand edit, seen by the next read. */
    handEdit: (next: AlwaysBlockedList) => {
      list = next;
    },
  } satisfies AlwaysBlockedClient & { handEdit: (next: AlwaysBlockedList) => void };
  return client;
}

function section() {
  return within(screen.getByRole("region", { name: /Always-Blocked List/ }));
}

async function typeSite(value: string) {
  const input = (await screen.findByLabelText("Always block a site")) as HTMLInputElement;
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}

describe("the Always-Blocked section", () => {
  test("lists the sites the Service enforces", async () => {
    render(<AlwaysBlocked client={fakeClient(["reddit.com", "x.com"])} />);
    const list = await screen.findByRole("list", { name: "Always-blocked sites" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["reddit.com", "x.com"]);
  });

  test("says when nothing is always blocked", async () => {
    render(<AlwaysBlocked client={fakeClient([])} />);
    expect(await screen.findByText("Nothing is always blocked yet.")).toBeTruthy();
  });

  test("adds a site after an inline confirmation, then lists it", async () => {
    const client = fakeClient();
    render(<AlwaysBlocked client={client} />);
    await typeSite("https://www.YouTube.com/watch?v=1");
    // Nothing is sent until the user confirms: an addition cannot be taken back here.
    expect(client.add).not.toHaveBeenCalled();
    const confirm = screen.getByRole("form", { name: "Always block www.youtube.com" });
    expect(confirm.textContent).toContain("24-hour wait");
    fireEvent.click(within(confirm).getByRole("button", { name: "Block it" }));
    await waitFor(() => expect(client.add).toHaveBeenCalledWith("www.youtube.com"));
    expect(await section().findByText("www.youtube.com")).toBeTruthy();
    expect(screen.queryByRole("form")).toBeNull();
  });

  test("cancelling the confirmation adds nothing", async () => {
    const client = fakeClient();
    render(<AlwaysBlocked client={client} />);
    await typeSite("youtube.com");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(client.add).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Always block a site")).toBeTruthy();
  });

  test("refuses what is not a site, and a site already listed, without asking the Service", async () => {
    const client = fakeClient();
    render(<AlwaysBlocked client={client} />);
    await typeSite("not a site");
    expect((await screen.findByRole("alert")).textContent).toContain("is not a site");
    await typeSite("reddit.com");
    expect((await screen.findByRole("alert")).textContent).toContain("already listed");
    expect(client.add).not.toHaveBeenCalled();
  });

  test("shows the Service's refusal", async () => {
    render(<AlwaysBlocked client={fakeClient()} />);
    await typeSite("refused.com");
    fireEvent.click(screen.getByRole("button", { name: "Block it" }));
    expect((await screen.findByRole("alert")).textContent).toContain("is not a site");
  });

  test("offers no way to remove a site", async () => {
    render(<AlwaysBlocked client={fakeClient(["reddit.com"])} />);
    await screen.findByRole("list", { name: "Always-blocked sites" });
    expect(section().queryByRole("button", { name: /remove|unblock|stop/i })).toBeNull();
  });

  test("marks a site deleted from the file as still blocked, and reads again when the revision moves", async () => {
    const client = fakeClient(["reddit.com"]);
    const view = render(<AlwaysBlocked revision={0} client={client} />);
    await screen.findByText("reddit.com");
    expect(screen.queryByText(/still blocked/)).toBeNull();
    client.handEdit({ sites: ["reddit.com"], removedFromFile: ["reddit.com"] });
    view.rerender(<AlwaysBlocked revision={1} client={client} />);
    expect(await screen.findByText("Removed from Core/Blocklist.md, still blocked")).toBeTruthy();
    expect(screen.getByText(/does not unblock a site/)).toBeTruthy();
  });

  test("a site the file lost can be added again, which writes it back", async () => {
    const client = fakeClient(["reddit.com"], ["reddit.com"]);
    render(<AlwaysBlocked client={client} />);
    await screen.findByText("Removed from Core/Blocklist.md, still blocked");
    await typeSite("reddit.com");
    fireEvent.click(screen.getByRole("button", { name: "Block it" }));
    await waitFor(() => expect(client.add).toHaveBeenCalledWith("reddit.com"));
    await waitFor(() => expect(screen.queryByText(/still blocked/)).toBeNull());
  });
});
