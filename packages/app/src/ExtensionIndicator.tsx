import { useEffect, useState } from "react";
import { Puzzle } from "lucide-react";
import type { ExtensionConnection } from "@ascend/shared";
import { api } from "./api";

/**
 * Which browsers have the extension connected to this Service (issue #10).
 * Later Stage 2 work leans on this: blocking only applies in a browser listed
 * here, so the user should be able to see at a glance that one is missing.
 */

/** The line the indicator shows, e.g. "Extension connected: Chrome, Edge". */
export function extensionLabel(extensions: ExtensionConnection[]): string {
  // Two windows of one browser are one browser to the user.
  const browsers = [...new Set(extensions.map((entry) => entry.browser))];
  return browsers.length ? `Extension connected: ${browsers.join(", ")}` : "No extension connected";
}

// Module-level so the default is one stable function: an inline default would
// be new on every render and restart the effect, and the poll, each time.
const loadExtensions = (): Promise<{ extensions: ExtensionConnection[] }> => api.extensions();

/**
 * Polls `GET /api/extensions` and on tab focus. It renders nothing until the
 * first answer, and keeps the last known answer through a failed poll, because
 * a Service hiccup is not news about the extension.
 */
export function ExtensionIndicator({
  load = loadExtensions,
  intervalMs = 15_000,
}: {
  load?: () => Promise<{ extensions: ExtensionConnection[] }>;
  intervalMs?: number;
}) {
  const [extensions, setExtensions] = useState<ExtensionConnection[] | undefined>(undefined);

  useEffect(() => {
    let live = true;
    const refresh = (): void => {
      load().then(
        (result) => {
          if (live) setExtensions(result.extensions);
        },
        () => undefined,
      );
    };
    refresh();
    const timer = setInterval(refresh, intervalMs);
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [load, intervalMs]);

  if (extensions === undefined) return null;
  const label = extensionLabel(extensions);
  const detail = extensions.map((entry) => `${entry.browser} ${entry.version}`.trim()).join(", ");
  return (
    <span
      className={`extension-indicator ${extensions.length ? "connected" : "off"}`}
      role="status"
      title={detail ? `${label} (${detail})` : "Install the Ascend extension in Chrome or Edge to enable blocking"}
    >
      <Puzzle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      {label}
    </span>
  );
}
