/**
 * The few `chrome.*` APIs the extension uses, declared by hand. `@types/chrome`
 * would cover them, but it is a large dependency for a handful of calls; add
 * it when the extension grows past what is declared here.
 */
declare namespace chrome {
  namespace runtime {
    function sendNativeMessage(application: string, message: object): Promise<unknown>;
    function getManifest(): { version: string };
    function getURL(path: string): string;
    const onStartup: { addListener(callback: () => void): void };
    const onInstalled: { addListener(callback: () => void): void };
  }
  namespace alarms {
    interface Alarm {
      name: string;
    }
    function create(name: string, info: { periodInMinutes: number; delayInMinutes?: number }): Promise<void>;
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
      get(keys: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    }
    const session: StorageArea;
  }
  namespace windows {
    const WINDOW_ID_NONE: number;
    function getLastFocused(): Promise<{ focused: boolean }>;
    const onFocusChanged: { addListener(callback: (windowId: number) => void): void };
  }
}

interface Navigator {
  userAgentData?: { brands: ReadonlyArray<{ brand: string }> } | undefined;
}
