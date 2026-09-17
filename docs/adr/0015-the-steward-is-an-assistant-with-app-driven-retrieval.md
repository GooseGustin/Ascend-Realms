# The Steward is an assistant with app-driven retrieval, not an agent

The Steward makes **one model call per request**. The app assembles the context; the model
returns text. It does not run a tool-calling loop.

This revises `DESIGN.md` §8, which specified an index plus "a tool it calls to read any specific
note." That tool loop demotes to a later optimisation for large vaults on capable models, not the
foundation.

What the Steward does, and how each is served:

| Capability | Mechanism |
|---|---|
| Morning brief, end-of-day review, suggestions | Fixed context — `Profile.md`, `Schedule.md`, `Goals.md`, the week note, the last 14 daily notes, carry counts |
| Creating a note | The model writes Markdown; the app writes the file |
| Editing a note | The model writes the revision; the app diffs it for approval |
| Anchored chat | The note it was opened in, plus its Realm — the app already knows which (ADR-0009) |
| Cross-vault questions | The app searches, then includes the top matches |
| General knowledge | No retrieval at all |

**Search is SQLite FTS5** over note bodies, rebuildable from the vault like every other index.
No embeddings.

**General knowledge is in scope, unadvertised and unoptimised.** There is no chat surface of its
own, no model picker, and nothing suggesting this is what the Steward is for. The token budget
does the enforcing, since it does not care what the tokens bought.

## Why

The distinction that matters is not whether the Steward can read notes — it is **who decides what
to read**. An agent decides, which requires reliable structured output and a multi-step loop. An
assistant with app-driven retrieval reads just as much, because the app did the deciding.

Every capability above falls on the assistant side. Writing is not retrieval: a model that can
write Markdown can create a note, and the diff is computed by the app. Suggestions run on a set
the app knows in advance. Anchored chat was *already* app-decided — ADR-0009 made the chat belong
to a note precisely so its context would be unambiguous.

§8 chose index-plus-fetch to cut the prefix and scale with the vault, which is a real benefit. But
it buys efficiency, not capability, and pays in the one currency the free tier has none of: §8
records in the same breath that free endpoints are rate-limited and that "tool calling is where
small models are least reliable — which is exactly what the index-plus-fetch design depends on."
That made the free product's headline feature broken by design — fatal as a funnel, because a
user meets a Steward that invents note contents and concludes the AI is bad before ever reaching
the tier where it works.

Failure modes differ in kind, not just degree. An assistant given the wrong note gives a visibly
irrelevant answer. An agent that fumbles a tool call stalls, loops, or confabulates the contents
of a file it never opened.

## Considered Options

**Embeddings for search** were rejected: an embedding model, a vector store, re-embedding on every
edit, a second provider relationship, and a per-query cost that cannot be passed on to free users
— against keyword search over a personal vault whose every note the user wrote themselves.

**Refusing general knowledge** was rejected. "Explain this error" is real in-context work that
happens not to touch a note, and refusing it makes the Steward feel broken.

**Gating retrieval behind the paid tier** was rejected in favour of splitting on model quality and
volume (ADR-0012). Gating scale punishes long-term users and puts the flakiest mechanism on the
free side.

## Consequences

**The free Steward does everything the paid one does**, with a weaker model and a smaller
allowance. Free is limited-but-reliable rather than unlimited-but-broken.

**The Service owns context assembly**, which is now a real component: choose the notes, search when
the question is cross-vault, fit the budget, make one call. This is the piece to get right at
stage 6.

**An FTS5 index joins the cache**, rebuilt on rescan alongside the checklist index.

**The agentic loop is not forbidden, only deferred.** If a vault grows past what one prefix can
hold, or a capable model is in use, single-step fetch is the next increment — bounded to one
call, not an open loop.
