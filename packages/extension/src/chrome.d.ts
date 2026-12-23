/**
 * The few `chrome.*` APIs the extension uses, declared by hand. `@types/chrome`
 * would cover them, but it is a large dependency for a handful of calls; add
 * it when the extension grows past what is declared here.
 */
declare namespace chrome {
  namespace runtime {
    /** The extension's own ID. */
    const id: string;
    interface MessageSender {
      id?: string;
      url?: string;
      /** Present only when the message came from a tab. */
      tab?: { id?: number };
      /** 0 for a tab's top-level document, another number for a frame in it. */
      frameId?: number;
    }
    function sendNativeMessage(application: string, message: object): Promise<unknown>;
    function sendMessage(message: object): Promise<unknown>;
    function getManifest(): { version: string };
    function getURL(path: string): string;
    interface Port {
      name: string;
      sender?: MessageSender;
      postMessage(message: unknown): void;
      onMessage: { addListener(callback: (message: unknown) => void): void };
      onDisconnect: { addListener(callback: () => void): void };
    }
    function connect(connectInfo: { name: string }): Port;
    const onConnect: { addListener(callback: (port: Port) => void): void };
    const onStartup: { addListener(callback: () => void): void };
    const onInstalled: { addListener(callback: () => void): void };
    const onMessage: {
      /**
       * Returning `true` keeps the channel open, so `sendResponse` may be
       * called after the listener has returned.
       */
      addListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response: unknown) => void,
        ) => boolean | void,
      ): void;
    };
  }
  namespace extension {
    /** Whether the user has let this extension run in Incognito windows. */
    function isAllowedIncognitoAccess(): Promise<boolean>;
  }
  namespace tabs {
    interface Tab {
      id?: number;
      /** Present for every tab, since the extension holds `<all_urls>` host access. */
      url?: string;
      title?: string;
      windowId?: number;
    }
    function query(queryInfo: Record<string, never>): Promise<Tab[]>;
    function reload(tabId: number): Promise<void>;
    function create(properties: { url: string; active?: boolean }): Promise<Tab>;
    function update(tabId: number, properties: { active?: boolean }): Promise<Tab>;
    const onUpdated: {
      addListener(callback: (tabId: number, changeInfo: { url?: string }, tab: Tab) => void): void;
    };
  }
  namespace sidePanel {
    /** Per tab with `tabId`, otherwise the default for every tab. */
    function setOptions(options: { tabId?: number; path?: string; enabled?: boolean }): Promise<void>;
    function setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void>;
  }
  namespace alarms {
    interface Alarm {
      name: string;
    }
    function create(
      name: string,
      info: { periodInMinutes?: number; delayInMinutes?: number; when?: number },
    ): Promise<void>;
    function clear(name: string): Promise<boolean>;
    const onAlarm: { addListener(callback: (alarm: Alarm) => void): void };
  }
  namespace notifications {
    interface NotificationOptions {
      type: "basic";
      iconUrl: string;
      title: string;
      message: string;
      priority?: number;
      requireInteraction?: boolean;
    }
    function create(notificationId: string, options: NotificationOptions): Promise<string>;
    function clear(notificationId: string): Promise<boolean>;
    const onClicked: { addListener(callback: (notificationId: string) => void): void };
  }
  namespace storage {
    interface StorageArea {
      get(keys: string | string[]): Promise<Record<string, unknown>>;      set(items: Record<string, unknown>): Promise<void>;
    }
    /** Cleared when the browser closes: the shown-notice record. */
    const session: StorageArea;
    /** Survives browser restarts: the blocking rules and unsent blocked attempts. */
    const local: StorageArea;
  }
  namespace contextMenus {
    interface OnClickData {
      menuItemId: string | number;
      selectionText?: string;
      linkUrl?: string;
      srcUrl?: string;
      pageUrl?: string;
    }
    function create(properties: { id: string; title: string; contexts: string[] }): void;
    function removeAll(): Promise<void>;
    const onClicked: {
      addListener(callback: (info: OnClickData, tab?: tabs.Tab) => void): void;
    };
  }
  namespace windows {
    const WINDOW_ID_NONE: number;
    function getLastFocused(): Promise<{ focused: boolean }>;
    function update(windowId: number, info: { focused?: boolean }): Promise<unknown>;
    const onFocusChanged: { addListener(callback: (windowId: number) => void): void };
  }
  namespace declarativeNetRequest {
    type Rule = import("./rules.js").DnrRule;
    function getDynamicRules(): Promise<Rule[]>;
    function updateDynamicRules(options: { removeRuleIds?: number[]; addRules?: Rule[] }): Promise<void>;
  }
}

interface Navigator {
  userAgentData?: { brands: ReadonlyArray<{ brand: string }> } | undefined;
}
