# Hosted vault sync and a managed Steward are the only paid offerings

Ascend is free and its revenue comes from two hosted services, neither of which the user is
obliged to use:

- **Hosted vault sync** — a private vault remote the project operates, so the user never sets up
  git. The self-hosted path stays first class: point Ascend at your own remote and pay nothing.
- **A managed Steward tier** — inference at a margin. **Bring-your-own key stays first class**,
  and works against any OpenAI-compatible endpoint, OpenRouter's free tier included.

Not chosen: a paid licence for the app, and revenue sharing on a widget marketplace.

## Why

Local-first leaves nothing to gate. There is no account, no server and no sync to withhold, so the
app itself cannot carry a price without being crippled first. The two things that do cost money
every month — storage the project operates, and tokens the project buys — are the only honest
basis for charging every month.

Sync is also where the product actually loses people. The design requires a private git remote.
For a developer that is five minutes; for everyone else it is the wall the app dies against.
Removing that wall is a service worth paying for, and it is what Obsidian earns from while the
editor stays free.

Inference cannot be given away. The Steward runs on OpenRouter's free tier, which is rate-limited
per key and already recorded as an accepted risk — flaky for *one* user. It does not survive being
shared across a user base. Either the user brings a key, or the project buys the tokens; a managed
tier makes the second case scale with revenue instead of against it.

There is a liability here that is not a cost. Sending the author's own goals, difficulties and
self-profile to an endpoint with training rights is an accepted personal tradeoff. Imposing it on
other people is a different act, and requires that the free tier's terms be stated plainly at the
point the Steward is first enabled — not buried. The managed tier must use endpoints without
training rights, or it is not worth selling.

## Considered Options

**A paid licence or one-time purchase** was declined: the ceiling is low, and a price at the door
suppresses exactly the adoption that plugins and the registry need.

**Widget marketplace revenue sharing** was declined. It pays only at scale and only with
third-party authors, while ADR-0011 keeps the registry to data producers with few authors. It
would also put a commercial incentive behind loading third-party code into the app, which is the
thing that ADR deliberately refuses.

**Ads, or selling anything derived from vault content**, were never considered and are excluded
here so the question does not return. The vault is the user's.

## Consequences

**Two free paths must keep working, and must be tested.** Self-hosted remote and BYO key are not
grudging fallbacks; they are how the app is used without paying, and a regression in either is a
release blocker.

**BYO key has to exist from day one.** It is a settings field and a base-URL switch while the
Steward is being built at stage 6, and a refactor afterwards if the code assumes one hardcoded
free endpoint. This is the only part of this ADR that constrains the build.

**Hosted sync means operating storage for other people's notes.** Encryption at rest, a deletion
path, and an export that hands back a plain git repository are requirements of shipping it, not
later polish. It syncs one user's machines — ADR-0010 rules out multiple writers.

**Nothing here is built before there is an app.** The project is at build-order stage 1 with no
paying user and no application code; this ADR fixes the shape so that stage-6 and stage-7 work
does not foreclose it.
