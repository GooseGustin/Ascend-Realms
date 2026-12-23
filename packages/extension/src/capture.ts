import type { Capture } from "@ascend/shared";

/**
 * What the right-click menu offers and how a click becomes a `Capture`
 * (issue #112). This file only decides; `outbox.ts` sends, and `background.ts`
 * hands both of them the browser.
 */

/** The three menu items, with the context each appears in. */
export const CAPTURE_MENU = [
  { id: "ascend-capture-text", title: "Send selection to Ascend Inbox", contexts: ["selection"] },
  { id: "ascend-capture-link", title: "Send link to Ascend Inbox", contexts: ["link"] },
  { id: "ascend-capture-image", title: "Send image to Ascend Inbox", contexts: ["image"] },
] as const;

/** The parts of Chrome's `OnClickData` and `Tab` this module reads. */
export interface MenuClick {
  menuItemId: string | number;
  selectionText?: string | undefined;
  linkUrl?: string | undefined;
  srcUrl?: string | undefined;
  pageUrl?: string | undefined;
}

/** The tab the click happened in. */
export interface MenuTab {
  title?: string | undefined;
  url?: string | undefined;
}

/**
 * The capture a click means, or `undefined` for a click on something that is
 * not ours or that carries nothing to save.
 *
 * Chrome's click data has no link text and no `alt`, and reading them would
 * need a content script and the `scripting` permission. So a link is labelled
 * with the selection when the user has selected its text, and otherwise saved
 * as its own address, and an image carries no alt text.
 *
 * Chrome offers both the link and the image item over an image that sits in a
 * link. Choosing the image item there saves the link only, because the link is
 * what the page's author pointed at and the image has its own item when it is
 * not wrapped.
 */
export function captureFromClick(click: MenuClick, tab: MenuTab | undefined): Capture | undefined {
  const page = {
    ...(tab?.title ? { pageTitle: tab.title } : {}),
    ...(click.pageUrl || tab?.url ? { pageUrl: click.pageUrl ?? tab?.url } : {}),
  };
  const selection = click.selectionText?.trim();
  switch (click.menuItemId) {
    case "ascend-capture-text":
      return selection ? { kind: "text", text: selection, ...page } : undefined;
    case "ascend-capture-link":
      return click.linkUrl
        ? { kind: "link", url: click.linkUrl, ...(selection ? { label: selection } : {}), ...page }
        : undefined;
    case "ascend-capture-image":
      if (click.linkUrl) return { kind: "link", url: click.linkUrl, ...page };
      return click.srcUrl ? { kind: "image", url: click.srcUrl, ...page } : undefined;
    default:
      return undefined;
  }
}
