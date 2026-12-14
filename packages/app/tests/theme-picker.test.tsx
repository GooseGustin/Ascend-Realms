import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PALETTES, type Palette } from "@ascend/shared";
import { ThemePicker } from "../src/ThemePicker";

afterEach(cleanup);

describe("ThemePicker", () => {
  test("offers every palette, marks the current one, and reports a new pick", () => {
    const picks: Palette[] = [];
    render(
      <ThemePicker
        realmName="Coding"
        current={{ background: "#4A2162", accent: "#a855f7" }}
        onPick={(palette) => picks.push(palette)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Theme for Coding" }));

    const swatches = screen.getAllByRole("button", { pressed: false }).concat(
      screen.getAllByRole("button", { pressed: true }),
    ).filter((button) => button.classList.contains("theme-swatch"));
    expect(swatches).toHaveLength(PALETTES.length);
    expect(screen.getByRole("button", { name: "Plum Violet" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Night Plum" }));
    expect(picks.map((palette) => palette.id)).toEqual(["night-plum"]);
    // The menu closes once a theme is picked.
    expect(screen.queryByRole("button", { name: "Deep Sea" })).toBeNull();
  });

  test("picking the current theme writes nothing", () => {
    const picks: Palette[] = [];
    render(
      <ThemePicker
        realmName="Core"
        current={{ background: "#4d2d14", accent: "#f59e0b" }}
        onPick={(palette) => picks.push(palette)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Theme for Core" }));
    fireEvent.click(screen.getByRole("button", { name: "Amber Bronze" }));
    expect(picks).toEqual([]);
  });
});
