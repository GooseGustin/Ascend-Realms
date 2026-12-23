import { formatRemaining } from "@ascend/shared";
import {
  endedHeading,
  errorText,
  PANEL_PORT,
  START_COMMAND,
  viewFor,
  type PanelAction,
  type PanelMessage,
  type PanelRequest,
  type PanelState,
  type PanelView,
} from "./panel-model.js";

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
 * Reserved for issue #19, which adds the quick-start launcher, today's Tasks
 * and Quick-capture. They go in the `#slots` element in `panel.html`, below
 * the timer, and read the same snapshot. Nothing from the outbox is listed yet.
 */

const root = document.getElementById("view");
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
    note.append(el("p", { text: "Start one in the Ascend app." }));
    root.append(note);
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
  render();
}

function handle(message: PanelMessage): void {
  if (message.type === "snapshot") {
    online = message.online;
    state = message.state;
    receivedAt = Date.now();
    // A run that ended, or one that was never here, leaves no form behind.
    if (!state?.run) leaving = false;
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
}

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
