/**
 * Capture from the browser's right-click menu (issue #112, ADR-0025): what the
 * extension sends and the Service appends to `Core/Inbox.md`. The extension
 * never formats Markdown. It reports what the user pointed at, and the Service
 * decides how that reads in the vault, so the format has one home.
 */

/** The socket command the extension sends for one capture. Extension only. */
export const CAPTURE_COMMAND = "capture.add";

/**
 * How many captures the extension keeps while the Service is unreachable. The
 * outbox is a short-lived buffer and not app state, so it has a hard ceiling:
 * the 51st capture is refused and the user is told.
 */
export const OUTBOX_LIMIT = 50;

/** What the user right-clicked: a selection, a link, or an image. */
export type CaptureKind = "text" | "link" | "image";

/**
 * One capture, as it travels from the extension to the Service.
 *
 * - `text`: `text` is the selection.
 * - `link`: `url` is the destination and `label` the link text.
 * - `image`: `url` is the image address and `label` its alt text. The image
 *   is not downloaded; the entry points at the remote site.
 *
 * `pageTitle` and `pageUrl` say where it was captured.
 */
export interface Capture {
  kind: CaptureKind;
  text?: string | undefined;
  url?: string | undefined;
  label?: string | undefined;
  pageTitle?: string | undefined;
  pageUrl?: string | undefined;
}
