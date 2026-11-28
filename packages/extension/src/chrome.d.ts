/**
 * The few `chrome.*` APIs the extension uses, declared by hand. `@types/chrome`
 * would cover them, but it is a large dependency for four calls; add it when
 * the extension grows past what is declared here.
 */
declare namespace chrome {
  namespace runtime {
    function sendNativeMessage(application: string, message: object): Promise<unknown>;
    function getManifest(): { version: string };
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
}

interface Navigator {
  userAgentData?: { brands: ReadonlyArray<{ brand: string }> } | undefined;
}
