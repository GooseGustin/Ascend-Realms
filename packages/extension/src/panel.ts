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
import { applyPanelTheme } from "./panel-theme.js";

/**
 * The side panel page (issue #18): the Dungeon countdown beside any tab, with
 * Pause and End early. Plain DOM, no framework, so the Web Store reviews a
 * small page. Every decision is in `panel-model.ts`; this file only draws.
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
const captureForm = document.getElementById("capture");
const captureInput = document.getElementById("capture-text") as HTMLTextAreaElement | null;
const captureStatus = document.getElementById("capture-status");
const queueList = document.getElementById("queue");

// What the worker last sent beside the timer. `undefined` means not known (offline).
let quick: QuickPlan | undefined;
let today: PanelTask[] | undefined;
let queue: QueuedItem[] = [];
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

function quickView(plan: QuickPlan | undefined): HTMLElement {
  const wrap = el("div", { class: "quick" });
  if (plan) {
    const start = el("button", { class: "primary", text: `Start ${quickLabel(plan)}`, attrs: { type: "button" } });
    start.disabled = busy;
    start.addEventListener("click", () => sendExtra({ type: "quick-start", id: crypto.randomUUID() }));
    wrap.append(start, el("p", { class: "allow", text: allowlistLine(plan) }));
  } else {
    wrap.append(el("p", { text: "Start a Dungeon in Ascend first. This button then repeats it." }));
  }
  const open = el("button", { class: "link", text: "Open Ascend to change", attrs: { type: "button" } });
  open.addEventListener("click", () => sendExtra({ type: "open-app", id: crypto.randomUUID() }));
  wrap.append(open);
  if (problem) wrap.append(el("p", { class: "problem", text: problem, attrs: { role: "alert" } }));
  return wrap;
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
  if (queueList) {
    queueList.replaceChildren();
    for (const item of queue) queueList.append(el("li", { text: item.label }));
  }
}

function runView(view: Extract<PanelView, { kind: "run" }>): HTMLElement {
  const wrap = el("div", { class: "run" });
  wrap.append(
    el("div", { class: "clock", text: formatRemaining(view.remainingMs), attrs: { role: "timer", "aria-label": "Time remaining" } }),
    el("div", { class: "scope", text: view.scope }),
    el("div", { class: "meta", text: `${view.paused ? "Paused · " : ""}${view.focusedMinutes} min focused` }),
  );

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

function render(): void {
  if (!root) return;
  const view = viewFor(online, state, receivedAt, Date.now());
  drawn = view.kind;
  root.replaceChildren();
  if (view.kind === "offline") {
    root.append(
      el("div", { class: "note" }, el("h1", { text: "Service not running" }), el("p", { text: "Start it from a terminal:" }), el("code", { text: START_COMMAND })),
    );
  } else if (view.kind === "idle") {
    const note = el("div", { class: "note" }, el("h1", { text: "No Dungeon running" }));
    if (view.last) {
      const scope = view.last.preset ? `${view.last.realm} · ${view.last.preset}` : view.last.realm;
      note.append(el("p", { text: `${endedHeading(view.last.reason)}: ${view.last.focusMinutes} min focused in ${scope}.` }));
    }
    root.append(note, quickView(quick));
  } else {
    root.append(runView(view));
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
  if (view.kind === "run" && clock && meta) {
    clock.textContent = formatRemaining(view.remainingMs);
    meta.textContent = `${view.paused ? "Paused · " : ""}${view.focusedMinutes} min focused`;
    return;
  }
  if (view.kind !== drawn) render();
}

function handle(message: PanelMessage): void {
  if (message.type === "context") {
    applyPanelTheme(document.documentElement, message.realm);
    return;
  }
  if (message.type === "extras") {
    quick = message.quick;
    today = message.today;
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
  if (message.type === "snapshot") {
    online = message.online;
    state = message.state;
    receivedAt = Date.now();
    // A run that ended, or one that was never here, leaves no form behind.
    if (!state?.run) leaving = false;
    // Offline, nothing from the Service may look current.
    if (!online) {
      quick = undefined;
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
