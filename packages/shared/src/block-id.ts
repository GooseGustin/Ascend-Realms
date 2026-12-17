/**
 * The Obsidian block id Ascend writes and reads: a space, a caret and exactly
 * six letters or digits, followed by whitespace or the end of the line, as in
 * `- [ ] Draft the intro ^a1b2c3`.
 *
 * It lives in the shared package because Tasks and Cards both key on it
 * (ADR-0034), and the app's editor will need the same answer: two grammars for
 * one id would let a Card's identity and a Task's drift apart. Group 1 is the
 * id. The pattern has no `g` flag, so it carries no `lastIndex` state and is
 * safe to share.
 */
export const BLOCK_ID_PATTERN = /\s+\^([A-Za-z0-9]{6})(?=\s|$)/;
