/**
 * What an Anki import tells the user afterwards (#80). Shared because the
 * Service builds it and the Settings page shows it.
 */

/** One deck note the import wrote lines to. */
export interface AnkiImportedDeck {
  /** Vault-relative path of the deck note, `<Realm>/Decks/<Deck name>.md`. */
  path: string;
  /** Lines this import added to it. */
  notes: number;
}

/** A count of something left out or treated specially, with the reason or name. */
export interface AnkiImportTally {
  name: string;
  count: number;
}

/** The report `POST /api/import/anki` answers with. */
export interface AnkiImportReport {
  format: "apkg" | "csv";
  realm: string;
  /** The deck notes written, in path order. */
  decks: AnkiImportedDeck[];
  /** Lines (Anki notes) added to deck notes. */
  notes: number;
  /** Cards those lines make: two for `:::`, one per distinct `cN` for a cloze. */
  cards: number;
  /** Lines whose `^blockid` was already in the Realm, left untouched: what a re-import finds. */
  existing: number;
  /** Note types without a dedicated mapping, imported as their first two fields with `::`. */
  otherNoteTypes: AnkiImportTally[];
  /** Notes that could not become a line, by reason. */
  skippedNotes: AnkiImportTally[];
  /** Media files newly written to `<Realm>/attachments/`. */
  media: number;
  /** Media already stored under the same content hash. */
  mediaReused: number;
  /** Media left out: an unsafe or missing file, or one over the size cap. */
  mediaSkipped: number;
  /** Review Log entries added. */
  reviews: number;
  /** Review entries a previous import had already written. */
  reviewsExisting: number;
  /** Review entries left out, by reason: manual or rescheduled, no matching Card, and so on. */
  reviewsSkipped: AnkiImportTally[];
}
