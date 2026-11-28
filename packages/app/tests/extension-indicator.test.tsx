import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import type { ExtensionConnection } from "@ascend/shared";
import { ExtensionIndicator, extensionLabel } from "../src/ExtensionIndicator";

afterEach(cleanup);

function connection(browser: string): ExtensionConnection {
  return {
    browser,
    version: "0.1.0",
    connectedAt: "2026-11-28T09:00:00.000Z",
    lastHeartbeatAt: "2026-11-28T09:00:20.000Z",
  };
}

describe("extensionLabel", () => {
  test("names each connected browser once", () => {
    expect(extensionLabel([connection("Chrome"), connection("Edge"), connection("Chrome")])).toBe(
      "Extension connected: Chrome, Edge",
    );
    expect(extensionLabel([])).toBe("No extension connected");
  });
});

describe("ExtensionIndicator", () => {
  test("shows the browsers the Service reports", async () => {
    const load = async () => ({ extensions: [connection("Chrome"), connection("Edge")] });
    render(<ExtensionIndicator load={load} />);

    expect((await screen.findByRole("status")).textContent).toBe("Extension connected: Chrome, Edge");
  });

  test("says so when no extension is connected", async () => {
    render(<ExtensionIndicator load={async () => ({ extensions: [] })} />);

    expect((await screen.findByRole("status")).textContent).toBe("No extension connected");
  });

  test("renders nothing while the Service cannot be reached", async () => {
    const { container } = render(<ExtensionIndicator load={() => Promise.reject(new Error("down"))} />);
    await Promise.resolve();

    expect(container.textContent).toBe("");
  });
});
