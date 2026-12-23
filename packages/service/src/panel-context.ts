import type { Database } from "bun:sqlite";
import type { PanelContext } from "@ascend/shared";
import { queryRealms } from "./indexer.js";
import { readViewState } from "./view-state.js";

/** The event pushed when the Realm in front in the app changes; the payload is a `PanelContext`. */
export const PANEL_CONTEXT_EVENT = "panel.context.changed";

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * What the side panel needs to dress itself: the Realm the app has in front
 * and that Realm's three tokens. The Service decides the Realm, from the view
 * state every browser shares, so a panel in one browser follows the app tab in
 * another and never names a Realm itself. A Realm that is unknown (deleted, or
 * never saved) reads as none, and a missing token reads as null so the panel
 * keeps its neutral value for just that one.
 */
export function panelContext(database: Database): PanelContext {
  const { realm: active } = readViewState(database);
  if (active === null) return { realm: null };
  const found = queryRealms(database).find((realm) => realm.path === active);
  if (!found) return { realm: null };
  const view = found.config.view;
  const fields = typeof view === "object" && view !== null ? (view as Record<string, unknown>) : {};
  return {
    realm: {
      path: found.path,
      name: found.name,
      wash: text(fields.background),
      accent: text(fields.accent),
      font: text(fields.typography),
    },
  };
}
