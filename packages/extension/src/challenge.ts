import { PASS_MINUTES } from "@ascend/shared";
import { blockedHost, isFramed, isFreshAttempt } from "./page.js";
import type { Challenge, NotChallenged, PassOutcome } from "./passes.js";
import { BLOCKED_MESSAGE, CHALLENGE_MESSAGE, PASS_MESSAGE } from "./rules.js";

/**
 * The page a Soft Block sends a page load to (issue #13). It names the site
 * and the Dungeon, and takes the Preset's phrase. The worker carries the
 * phrase to the Service, which alone decides: a right phrase opens the site
 * for ten minutes in every browser and counts one Override, a wrong one opens
 * nothing.
 *
 * Like the blocked page, a fresh load counts as a blocked attempt: the user
 * tried to reach the site mid-run, whether or not they then pass.
 */

/** The Dungeon as the panel names it: its Realm, and its Preset when it has one. */
export function dungeonName(challenge: Pick<Challenge, "realm" | "preset">): string {
  const realm = challenge.realm.length > 0 ? challenge.realm : "your Realm";
  return challenge.preset ? `${realm} · ${challenge.preset}` : realm;
}

/** Where a pass sends the tab: the site's front page, since the redirect kept no other URL. */
export function siteUrl(host: string): string {
  return `https://${host}/`;
}

/** What the page says when a phrase does not open the site. */
export function failureText(outcome: Exclude<PassOutcome, { ok: true }>): string {
  switch (outcome.reason) {
    case "wrong_phrase":
      return "That is not the Preset's phrase. The site stays closed.";
    case "offline":
      return "Ascend is not reachable from this browser, so it cannot grant a pass. The site stays closed.";
    case "refused":
      return outcome.code === "not_soft_block" || outcome.code === "no_dungeon"
        ? "This site is not a Soft Block in the running Dungeon any more. Reload to see where it stands."
        : `Ascend refused the pass (${outcome.code ?? "unknown error"}). The site stays closed.`;
  }
}

function clockTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function isOutcome(value: unknown): value is PassOutcome {
  return typeof value === "object" && value !== null && typeof (value as { ok?: unknown }).ok === "boolean";
}

function isChallenge(value: unknown): value is Challenge | NotChallenged {
  const kind = typeof value === "object" && value !== null ? (value as { kind?: unknown }).kind : undefined;
  return kind === "challenge" || kind === "open";
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`challenge.html has no #${id}`);
  return found as T;
}

async function run(): Promise<void> {
  const host = blockedHost(location.search) ?? "";
  // textContent, never innerHTML: the query string is whatever the URL says.
  for (const target of document.querySelectorAll(".host")) target.textContent = host || "This site";
  const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (isFreshAttempt(entry?.type)) {
    void chrome.runtime.sendMessage({ type: BLOCKED_MESSAGE }).catch(() => undefined);
  }

  const reply = await chrome.runtime.sendMessage({ type: CHALLENGE_MESSAGE, host }).catch(() => undefined);
  const form = element<HTMLFormElement>("challenge");
  const open = element<HTMLElement>("open");
  if (!isChallenge(reply) || reply.kind === "open") {
    // Never send the tab on to the site from here: if the browser still holds
    // the redirect, that would bounce between the two pages for ever.
    element<HTMLAnchorElement>("open-link").href = siteUrl(host);
    open.hidden = false;
    return;
  }

  element<HTMLElement>("dungeon").textContent = dungeonName(reply);
  element<HTMLElement>("ends").textContent = clockTime(reply.endsAt);
  const phrase = element<HTMLInputElement>("phrase");
  const phraseRow = element<HTMLElement>("phrase-row");
  const submit = element<HTMLButtonElement>("submit");
  const error = element<HTMLElement>("error");
  submit.textContent = `Open for ${PASS_MINUTES} minutes`;
  phraseRow.hidden = !reply.needsPhrase;
  // A hidden required field would stop the form submitting at all.
  phrase.required = reply.needsPhrase;
  // Typing the phrase out is the friction a Soft Block exists for, so a pasted
  // or dropped copy is refused, as on the app's end-early field.
  phrase.addEventListener("paste", (event) => event.preventDefault());
  phrase.addEventListener("drop", (event) => event.preventDefault());
  form.hidden = false;
  if (reply.needsPhrase) phrase.focus();
  else submit.focus();

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit.disabled = true;
    error.textContent = "";
    const typed = reply.needsPhrase ? phrase.value : undefined;
    void chrome.runtime
      .sendMessage({ type: PASS_MESSAGE, host: reply.host, ...(typed === undefined ? {} : { phrase: typed }) })
      .catch(() => undefined)
      .then((outcome) => {
        if (isOutcome(outcome) && outcome.ok) {
          // replace, not assign: Back from the site should not land here.
          location.replace(siteUrl(reply.host));
          return;
        }
        // No answer at all means the worker could not be reached, which is
        // offline as far as the user can tell.
        const failed = isOutcome(outcome) && !outcome.ok ? outcome : ({ ok: false, reason: "offline" } as const);
        error.textContent = failureText(failed);
        submit.disabled = false;
        phrase.select();
      });
  });
}

// A framed copy never runs, so a web page cannot put the form under a decoy
// (issue #50); the form is hidden until `run` shows it.
if (typeof document !== "undefined" && typeof chrome !== "undefined" && !isFramed(window)) void run();
