# Widget taxonomy and the Video Spot

## Status

Accepted by Session 2. The taxonomy is a design contract; Video Spot itself ships later.

## Decision

Widgets have three tiers:

| Tier | Examples | Rule |
|---|---|---|
| **Universal** | Notes, Task Pool, Task Widget, Garden, Chat, Streaks, Analytics, Yesterday's Review, Projects, Backlinks | Available in every Realm; order and visibility are configurable. Stage 1 implements only the subset listed in its PRD. |
| **Specialised** | Flashcards, Repo Status, Word Count, Video Spot | Purpose-built presentation for a media type or workflow that generic configuration cannot express well. |
| **Generic** | Chart, Gallery, Query List, Embed | Reads a versioned data contract and gains character through configuration rather than new UI code. |

A Realm should have one signature widget that makes its view distinctive—Repo Status for Coding, Flashcards for Studying, Word Count for Writing and Yesterday's Review for Core. A generic music player or weather panel should not appear in every Realm.

## Video Spot

Video Spot is one embedded YouTube video at a time, not a feed. It is a specialised widget that renders the same way as Embed and is scheduled by the Service.

```yaml
widgets:
  - id: video-spot
    open: true
    config:
      mode: channel           # channel | playlist | fixed
      source: https://www.youtube.com/channel/UCxxxxx
      frequency: daily        # daily | on-open | manual
      exclude-watched: true
```

Modes:

- `fixed` shows the configured URL unchanged.
- `channel` selects the next unwatched item from a channel's recent uploads.
- `playlist` selects the next unwatched item from a playlist.

Frequencies:

- `daily` advances once per calendar day at a configurable local time, default 06:00.
- `on-open` advances each time the Realm tab is opened when the current item is stale.
- `manual` advances only on an explicit refresh.

The Service fetches public YouTube RSS feeds, writes `<Realm>/data/video-spot.md`, and exposes the item through the versioned `spot-v1` contract. It does not require an API key, OAuth or a Steward model call. The Steward may comment on or suggest a video, but it does not perform the fetch.

## `spot-v1` contract

```jsonc
{
  "contract": "spot",
  "version": 1,
  "item": { "title": "string", "url": "string?", "body": "string?" },
  "metadata": { "channel": "string?", "playlist": "string?", "source": "string?" },
  "published": "ISO-8601",
  "seen": "boolean"
}
```

The contract is designed before the widget ships so a future verse-of-the-day, word-of-the-day or quote-of-the-day implementation can reuse the same rotating-item pattern.

## Considered options

**A feed** was rejected because it creates another place to browse. **A Steward-driven fetch** was rejected because a timer and model call mix two different failure modes and rate limits. **A one-off set of video-specific keys** was rejected in favor of the generic `spot-v1` contract.

## Consequences

- Video Spot is Stage 5, not Stage 1.
- The Service owns scheduling and the generated Markdown file.
- Generic widgets can consume the same contract without sharing widget code.
- The taxonomy prevents the catalogue from becoming a pile of universal panels.
