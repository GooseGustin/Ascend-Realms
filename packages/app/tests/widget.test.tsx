import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Widget } from "../src/layout";

afterEach(cleanup);

describe("Widget", () => {
  test("open shows the body; collapsed hides it and marks the frame", () => {
    const { container, rerender } = render(
      <Widget title="Projects" span="full" open onToggle={() => undefined}>
        <p>body</p>
      </Widget>,
    );
    expect(screen.getByText("body")).toBeDefined();

    rerender(
      <Widget title="Projects" span="full" open={false} onToggle={() => undefined}>
        <p>body</p>
      </Widget>,
    );
    expect(screen.queryByText("body")).toBeNull();
    expect(container.querySelector(".widget.collapsed")).not.toBeNull();
  });

  test("both the title and the chevron toggle it, and say which way", () => {
    const onToggle = mock(() => undefined);
    render(
      <Widget title="Projects" span="full" open onToggle={onToggle}>
        <p>body</p>
      </Widget>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    const chevron = screen.getByRole("button", { name: "Collapse Projects" });
    expect(chevron.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(chevron);
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  test("a custom head receives the same open state and toggle", () => {
    const onToggle = mock(() => undefined);
    render(
      <Widget
        title="Notes"
        span="full"
        open={false}
        onToggle={onToggle}
        head={({ open, toggle }) => (
          <button onClick={toggle} type="button">
            {open ? "open" : "closed"}
          </button>
        )}
      >
        <p>body</p>
      </Widget>,
    );

    fireEvent.click(screen.getByRole("button", { name: "closed" }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

describe("Task Pool head", () => {
  test("the title collapses the pool and does not repeat the Realm", async () => {
    const { PoolHead } = await import("../src/tasks/TaskPool");
    const onToggleOpen = mock(() => undefined);
    render(
      <PoolHead
        realm="Writing"
        count={3}
        open
        flat={false}
        value=""
        onToggleOpen={onToggleOpen}
        onToggleFlat={() => undefined}
        onChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Task Pool" }));
    fireEvent.click(screen.getByRole("button", { name: "Collapse Task Pool" }));
    expect(onToggleOpen).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Writing Workspace/)).toBeNull();
  });
});
