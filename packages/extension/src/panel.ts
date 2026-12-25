import { formatRemaining } from "@ascend/shared";
import {
  allowlistLine,
  captureOutcomeText,
  captureText,
  endedHeading,
  errorText,
  PANEL_PORT,
  quickLabel,
  START_COMMAND,
  viewFor,
  type PanelAction,
  type PanelExtraRequest,
  type PanelMessage,
  type PanelRequest,
  type PanelState,
  type PanelTask,
  type PanelView,
  type QueuedItem,
  type QuickPlan,
} from "./panel-model.js";
import { initFilesUi } from "./panel-editor.js";
import { RESCUE_ID_PREFIX } from "./panel-files.js";
import { applyPanelTheme, type PanelRealm } from "./panel-theme.js";
import { othersLine, taskText, todayButtonLabel } from "./panel-today.js";
import {
  nextSheet,
  presetsForRealm,
  shellRealm,
  startMinutes,
  type DockSheet,
  type StartOptions,
} from "./panel-shell.js";

/**
 * The side panel page (issue #18): the Dungeon countdown beside any tab, with
 * Pause and End early. Plain DOM, no framework, so the Web Store reviews a
 * small page. Every decision is in `panel-model.ts`; this file only draws.
 *
 * Issue #128 reshapes it into a shell: a one-line Dungeon header (tap to
 * expand Start or Pause/End), a file picker row, an editor placeholder and a
 * bottom dock. Today's Tasks and Quick-capture now live in the dock's sheets.
 *
 * The countdown is the Service's. The worker hands this page the Service's
 * last report, and the one-second tick below only redraws the difference
 * between that report and the local clock. It never ends a run: at zero the
 * page shows 00:00 until the Service says the run is over.
 *
 * Issue #19 adds, with no run going, a button to start the last Dungeon with
 * its allowlist shown first; and, below the timer in `#slots`, today's Daily
 * Note Tasks to tick and Quick-capture with the queued captures listed. The
 * panel names no Service command: it sends a request kind and the worker maps
 * it (see `panel-bridge.ts`).
 */

const root = document.getElementById("view");
const tasksSection = document.getElementById("tasks-section");
const tasksList = document.getElementById("tasks");
const tasksEmpty = document.getElementById("tasks-empty");
const tasksOthers = document.getElementById("tasks-others");
const taskForm = document.getElementById("task-add");
const taskInput = document.getElementById("task-add-text") as HTMLInputElement | null;
const captureForm =document.getElementById("capture");
const captureInput = document.getElementById("capture-text") as HTMLTextAreaElement | null;
const captureStatus = document.getElementById("capture-status");
const queueList = document.getElementById("queue");
const tasksOffline = document.getElementById("tasks-offline");
const noteName = document.getElementById("note-name");
// The picker and editor (#129). They talk to the worker through the same port, as `files` requests.
const files = initFilesUi((request) => port?.postMessage(request));
const sheets: Record<DockSheet, HTMLElement | null> = {
  today: document.getElementById("sheet-today"),
  inbox: document.getElementById("sheet-inbox"),
};
const dockButtons: Record<DockSheet, HTMLElement | null> = {
  today: document.getElementById("dock-today"),
  inbox: document.getElementById("dock-inbox"),
};

// What the worker last sent beside the timer. `undefined` means not known (offline).
let quick: QuickPlan | undefined;
let today: PanelTask[] | undefined;
// Open Tasks of today that belong to other Realms; shown as a number, never listed.
let todayOthers = 0;
// The id of the "+ Add Task" request in flight, so its field clears only once the Service has the Task.
let addingId: string | undefined;
let startOptions: StartOptions | undefined;
let queue: QueuedItem[] = [];
// Whether the header's detail (Start picker, or Pause and End early) is open, and which dock sheet is.
let contextRealm: PanelRealm | null = null;
let expanded = false;
let openSheet: DockSheet | undefined;
// The kind of view drawn last, so the one-second tick redraws only on a change
// and a button is never replaced between a press and its release.
let drawn: PanelView["kind"] | undefined;
let online = false;
let state: PanelState | undefined;
let receivedAt = Date.now();
let port: ReturnType<typeof chrome.runtime.connect> | undefined;

// Local UI state only: whether the End early form is open, what it says, and
// the answer to the last command. None of it is the run's.
let leaving = false;
let phrase = "";
let busy = false;
let problem: string | undefined;
const pending = new Map<string, () => void>();

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { class?: string; text?: string; attrs?: Record<string, string> } = {},
  ...children: Node[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.class) node.className = props.class;
  if (props.text !== undefined) node.textContent = props.text;
  for (const [name, value] of Object.entries(props.attrs ?? {})) node.setAttribute(name, value);
  for (const child of children) node.append(child);
  return node;
}

function send(action: PanelAction, withPhrase?: string): void {
  if (!port || busy) return;
  const id = crypto.randomUUID();
  const request: PanelRequest = { type: "command", id, action, ...(withPhrase === undefined ? {} : { phrase: withPhrase }) };
  busy = true;
  problem = undefined;
  pending.set(id, () => undefined);
  port.postMessage(request);
  render();
}

/** Sends one of the non-timer requests. Each waits for its result before the next. */
function sendExtra(request: PanelExtraRequest): void {
  if (!port) return;
  busy = true;
  problem = undefined;
  pending.set(request.id, () => undefined);
  port.postMessage(request);
  render();
  renderSlots();
}

/** Redraws today's Tasks and the queued captures. The capture field is never rebuilt, so typing survives. */
function renderSlots(): void {
  if (tasksSection && tasksList && tasksEmpty) {
    tasksSection.hidden = !online || today === undefined;
    tasksList.replaceChildren();
    for (const task of today ?? []) {
      const box = el("input", { attrs: { type: "checkbox", "aria-label": `Done: ${task.text}` } });
      box.disabled = busy;
      box.addEventListener("change", () =>
        sendExtra({ type: "tick", id: crypto.randomUUID(), path: task.path, line: task.line, done: true }),
      );
      const item = el("li", {}, box, el("span", { text: task.text }));
      item.style.paddingLeft = `${Math.min(task.indent, 4) * 12}px`;
      tasksList.append(item);
    }
    tasksEmpty.hidden = (today ?? []).length > 0;
  }
  if (tasksOthers) {
    const line = othersLine(todayOthers);
    tasksOthers.hidden = line === undefined;
    tasksOthers.textContent = line ?? "";
  }
  // The dock shows how many Tasks are left; offline nothing is known, so no number.
  if (dockButtons.today) dockButtons.today.textContent = todayButtonLabel(today?.length);
  if (tasksOffline) tasksOffline.hidden = online && today !== undefined;
  if (queueList) {
    queueList.replaceChildren();
    for (const item of queue) queueList.append(el("li", { text: item.label }));
  }
}

/** The header's second block, open or not: Pause, Resume and End early, with the phrase prompt. */
function runDetail(view: Extract<PanelView, { kind: "run" }>): HTMLElement {
  const wrap = el("div", { class: "head-detail" });
  wrap.append(el("div", { class: "meta", text: `${view.paused ? "Paused · " : ""}${view.focusedMinutes} min focused` }));

  const buttons = el("div", { class: "buttons" });
  const toggle = el("button", { text: view.paused ? "Resume" : "Pause", attrs: { type: "button" } });
  toggle.disabled = busy;
  toggle.addEventListener("click", () => send(view.paused ? "resume" : "pause"));
  const end = el("button", { text: "End early", attrs: { type: "button" } });
  end.disabled = busy || leaving;
  end.addEventListener("click", () => {
    leaving = true;
    phrase = "";
    problem = undefined;
    render();
  });
  buttons.append(toggle, end);
  wrap.append(buttons);

  if (leaving) {
    // Leaving takes a deliberate act, inline: never a browser dialog.
    const form = el("form", { class: "leave" });
    if (view.needsPhrase) {
      const input = el("input", { attrs: { type: "text", autocomplete: "off", "aria-label": "The Preset's phrase", placeholder: "Type the Preset's phrase" } });
      input.value = phrase;
      input.addEventListener("input", () => {
        phrase = input.value;
      });
      form.append(el("label", { text: "Type the Preset's phrase to leave." }), input);
      queueMicrotask(() => input.focus());
    } else {
      form.append(el("p", { text: "End this Dungeon now? It counts as ending early." }));
    }
    const keep = el("button", { text: "Keep going", attrs: { type: "button" } });
    keep.addEventListener("click", () => {
      leaving = false;
      phrase = "";
      problem = undefined;
      render();
    });
    const confirm = el("button", { class: "primary", text: "End now", attrs: { type: "submit" } });
    confirm.disabled = busy;
    form.append(el("div", { class: "buttons" }, keep, confirm));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      send("end", view.needsPhrase ? phrase : undefined);
    });
    wrap.append(form);
  }
  if (problem) wrap.append(el("p", { class: "problem", text: problem, attrs: { role: "alert" } }));
  return wrap;
}

/** The header's detail with no run: the current Realm's Presets, the quick start, and a way to the app. */
function idleDetail(view: Extract<PanelView, { kind: "idle" }>, realm: string | undefined): HTMLElement {
  const wrap = el("div", { class: "head-detail" });
  if (view.last) {
    const scope = view.last.preset ? `${view.last.realm} · ${view.last.preset}` : view.last.realm;
    wrap.append(el("p", { text: `${endedHeading(view.last.reason)}: ${view.last.focusMinutes} min focused in ${scope}.` }));
  }
  const presets = presetsForRealm(realm, startOptions);
  const buttons = el("div", { class: "buttons" });
  for (const preset of presets) {
    const minutes = startMinutes(preset);
    const start = el("button", { text: `${preset.name} · ${minutes} min`, attrs: { type: "button" } });
    start.disabled = busy || realm === undefined;
    start.addEventListener("click", () => {
      if (realm !== undefined) sendExtra({ type: "start", id: crypto.randomUUID(), realm, preset: preset.name, minutes });
    });
    buttons.append(start);
  }
  if (quick) {
    const again = el("button", { class: "primary", text: `Quick: ${quickLabel(quick)}`, attrs: { type: "button" } });
    again.disabled = busy;
    again.addEventListener("click", () => sendExtra({ type: "quick-start", id: crypto.randomUUID() }));
    buttons.append(again);
  }
  if (buttons.childElementCount > 0) wrap.append(buttons);
  if (quick) wrap.append(el("p", { class: "allow", text: allowlistLine(quick) }));
  else if (presets.length === 0) wrap.append(el("p", { text: "Start a Dungeon in Ascend first. Quick start then repeats it." }));
  const open = el("button", { class: "link", text: "Open Ascend to change", attrs: { type: "button" } });
  open.addEventListener("click", () => sendExtra({ type: "open-app", id: crypto.randomUUID() }));
  wrap.append(open);
  if (problem) wrap.append(el("p", { class: "problem", text: problem, attrs: { role: "alert" } }));
  return wrap;
}

/** The one-line header, and below it the detail while it is open. */
function render(): void {
  if (!root) return;
  const view = viewFor(online, state, receivedAt, Date.now());
  drawn = view.kind;
  root.replaceChildren();
  const realm = shellRealm(contextRealm, state?.run, quick, state?.last);
  const line = el("div", { class: "head-line" });
  root.append(line);

  if (view.kind === "offline") {
    line.append(el("span", { class: "realm", text: "Ascend is not running" }));
    root.append(
      el("div", { class: "head-detail" }, el("p", { text: "Start the Service from a terminal:" }), el("code", { text: START_COMMAND })),
    );
    return;
  }

  // The leave form only exists while expanded, so asking to end early opens the detail.
  const open = expanded || leaving;
  const toggle = el("button", { class: "toggle", attrs: { type: "button", "aria-expanded": String(open) } });
  toggle.addEventListener("click", () => {
    expanded = !open;
    if (!expanded) {
      leaving = false;
      phrase = "";
      problem = undefined;
    }
    render();
  });
  if (view.kind === "idle") {
    toggle.append(el("span", { text: "▶ Start" }), el("span", { class: "realm", text: realm ?? "" }));
    line.append(toggle);
    if (open) root.append(idleDetail(view, realm));
  } else {
    toggle.append(
      el("span", { class: "realm", text: view.scope }),
      el("span", { class: "clock", text: formatRemaining(view.remainingMs), attrs: { role: "timer", "aria-label": "Time remaining" } }),
    );
    line.append(toggle);
    if (open) root.append(runDetail(view));
  }
}

/**
 * The one-second redraw. While a run is showing it only rewrites the clock and
 * the focus line, so a phrase being typed keeps its focus and caret.
 */
function tick(): void {
  const view = viewFor(online, state, receivedAt, Date.now());
  const clock = root?.querySelector(".clock");
  const meta = root?.querySelector(".meta");
  if (view.kind === "run" && clock) {
    clock.textContent = formatRemaining(view.remainingMs);
    if (meta) meta.textContent = `${view.paused ? "Paused · " : ""}${view.focusedMinutes} min focused`;
    return;
  }
  if (view.kind !== drawn) render();
}

function handle(message: PanelMessage): void {
  if (message.type === "files-result" || message.type === "files-changed") {
    files.handle(message);
    return;
  }
  // A rescue copy of unsaved note text (#141) answers like a Quick-capture, but
  // it must not touch the Quick-capture field or its status line.
  if (message.type === "result" && message.id.startsWith(RESCUE_ID_PREFIX)) {
    files.handle(message);
    return;
  }
  if (message.type === "compat") {
    const banner = document.getElementById("compat");
    if (banner) {
      banner.textContent = message.message ?? "";
      banner.hidden = message.message === null;
    }
    return;
  }
  if (message.type === "context") {
    // The files belong to one Realm: a different one starts the picker over.
    if ((message.realm?.path ?? null) !== (contextRealm?.path ?? null)) files.realmChanged(message.realm?.path ?? null);
    contextRealm = message.realm;
    applyPanelTheme(document.documentElement, message.realm);
    render();
    return;
  }
  if (message.type === "extras") {
    quick = message.quick;
    startOptions = message.start;
    today = message.today;
    todayOthers = message.others;
    queue = message.queue;
    render();
    renderSlots();
    return;
  }
  if (message.type === "result" && message.outcome !== undefined && captureStatus) {
    // A Quick-capture: its answer goes under the field, and the field is cleared once it is safe.
    captureStatus.textContent = captureOutcomeText(message.outcome);
    if (message.ok && captureInput) captureInput.value = "";
  }
  if (message.type === "result" && message.id === addingId) {
    addingId = undefined;
    if (message.ok && taskInput) taskInput.value = "";
  }
  if (message.type === "snapshot") {
    // A run starting or ending changes what the header's detail holds, so it closes.
    if (Boolean(message.state?.run) !== Boolean(state?.run)) expanded = false;
    const wasOnline = online;
    online = message.online;
    if (online !== wasOnline) files.setOnline(online);
    state = message.state;
    receivedAt = Date.now();
    // A run that ended, or one that was never here, leaves no form behind.
    if (!state?.run) leaving = false;
    // Offline, nothing from the Service may look current.
    if (!online) {
      quick = undefined;
      startOptions = undefined;
      today = undefined;
    }
  } else if (pending.delete(message.id)) {
    busy = false;
    if (message.ok) {
      leaving = false;
      phrase = "";
      problem = undefined;
    } else {
      problem = errorText(message.error);
    }
  }
  render();
  renderSlots();
}

/** Sends the Quick-capture field, if it holds something. Enter saves; Shift+Enter adds a line. */
function submitCapture(): void {
  const text = captureText(captureInput?.value);
  if (!port || text === undefined) {
    if (captureStatus) captureStatus.textContent = port ? "Type something to capture." : "Not connected. Try again in a moment.";
    return;
  }
  if (captureStatus) captureStatus.textContent = "Saving...";
  port.postMessage({ type: "capture", id: crypto.randomUUID(), text });
}

/** Slides the pressed dock button's sheet up, or the open one back down. */
function showSheet(): void {
  for (const name of ["today", "inbox"] as const) {
    const open = openSheet === name;
    sheets[name]?.classList.toggle("open", open);
    dockButtons[name]?.setAttribute("aria-expanded", String(open));
  }
}
for (const name of ["today", "inbox"] as const) {
  dockButtons[name]?.addEventListener("click", () => {
    openSheet = nextSheet(openSheet, name);
    showSheet();
  });
}

// Enter in the field submits the form, which adds the Task to today's list.
taskForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = taskText(taskInput?.value);
  if (text === undefined || busy) return;
  addingId = crypto.randomUUID();
  sendExtra({ type: "add-task", id: addingId, text });
});

captureForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  submitCapture();
});
captureInput?.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    submitCapture();
  }
});

/**
 * Opens the port to the worker. A suspended and restarted worker closes it,
 * so the page connects again a moment later rather than going stale.
 */
function connect(): void {
  port = chrome.runtime.connect({ name: PANEL_PORT });
  port.onMessage.addListener((message) => handle(message as PanelMessage));
  port.onDisconnect.addListener(() => {
    port = undefined;
    online = false;
    busy = false;
    pending.clear();
    render();
    setTimeout(connect, 1_000);
  });
}

connect();
render();
// Redraw only. The Service's report is what sets the time; this tick just moves it along.
setInterval(tick, 1_000);
