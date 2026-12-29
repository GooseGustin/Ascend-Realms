import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { Stats } from "node:fs";
import { appendFile, mkdir, readdir, rename, rm, readFile, stat, writeFile } from "node:fs/promises";
import type { Note, Project, Realm, Task, VaultLayout } from "@ascend/shared";
import { PALETTES, paletteForName, validateView, sanitizePurpose, type Palette } from "@ascend/shared";
import { BLOCK_ID_PATTERN, isRepeating, localDateString, withoutPlannedDate } from "@ascend/shared";
import { ensureDirectory, getCacheDirectory, getDatabasePath, getEnvironment } from "./config.js";
import { locateFrontmatter, parseFrontmatter, readTags } from "./frontmatter.js";
import { assertPlainName, resolveVaultNote, resolveVaultEntry } from "./vault-path.js";
import { withFileLock, withFileLocks } from "./write-lock.js";

export { parseFrontmatter } from "./frontmatter.js";

/**
 * Whether a filesystem error means the path is simply not there. Only that
 * may be read as "empty" or "free": an `EBUSY` or `EPERM` from antivirus or a
 * sync client is a file that exists and could not be read, and treating it as
 * empty once let the next write replace a whole note with one task line.
 */
export function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

/**
 * Reads a text file, returning `undefined` when it does not exist and
 * rethrowing every other failure, so a caller that goes on to write never
 * mistakes an unreadable file for an empty one.
 */
export async function readTextIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/** `stat`, but `undefined` only when the path does not exist; other failures throw. */
export async function statIfExists(filePath: string): Promise<Stats | undefined> {
  try {
    return await stat(filePath);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

const RESERVED_ROOT_FILES = new Set([
  ".realm.md",
  "Tasks.md",
  "Inbox.md",
  ".git",
  ".ascend",
  ".ascend-dev",
]);
const realmConfiguration = `---\nrealm: Core\nkind: core\nnumber: 1\npurpose: "Everything that is not yet a Realm. Capture here, triage from here."\nview:\n  background: "#4d2d14"\n  accent: "#f59e0b"\n  typography: sans\nwidgets:\n  - id: yesterday-review\n    open: true\n    span: full\n  - id: notes\n    open: true\n    span: full\n  - id: task-pool\n    open: true\n    span: full\n  - id: backlinks\n    open: false\n    span: half\npresets: []\ndefault-preset: Deep\nallowlist: []\n---\n\n# Core\n\nFree-form body. Nothing here is parsed.`;
/**
 * The text of `Core/Welcome.md`, written once when a vault is created (an
 * existing vault keeps whatever its Welcome note already says). Its shortcut
 * table must match `SHORTCUTS` in the app; a test compares them.
 */
export const WELCOME_NOTE = `# Welcome to Ascend

Ascend is organised around **Realms** — areas of work, each with its own notes, its own
look and its own widgets. The tabs along the top switch between them; **Core** is the one
above them all, and holds the things that outlive any single Realm.

A few things worth knowing:

- Every note is a Markdown file you own. Open the vault in Obsidian and it all still works.
- A task is an unchecked line like this one, anywhere in any note:
  - [ ] Tick this box to see what happens
- **Inbox** is where captures land. One inbox, above the Realms, so you never have to decide
  where something goes at the moment you think of it.

## How to write a task

A task is a checklist line. Everything that schedules it goes at the end, as \`@\` words.
The examples below are written as code so they do not become real tasks; type them after
\`- [ ] \` in any note.

- **A planned day:** \`Write the report @2026-12-28\`. This is the day you mean to do it, not a
  deadline. It does not appear in a Daily Note until you commit it.
- **A time and a length:** \`09:30+45m Stretch\` or \`@0930+1h30m Deep work\`. The length is
  \`+45m\`, \`+1h\` or \`+1h30m\`.
- **Days of the week:** \`Water plants @mon @wed @fri\`. Use \`@mon\` to \`@sun\`, as many as you like.
- **Every day:** \`Journal @daily\`.
- **Every week, month or N:** \`Review the budget @weekly @2026-12-28\`,
  \`Pay rent @monthly @2026-12-01\`, \`Call home @every2weeks @2026-12-28\`.
  Use \`@every2days\`, \`@every3weeks\` or \`@every2months\` for other gaps.
  These need a start date, which is the \`@YYYY-MM-DD\`; without one the task shows
  "needs a start date".
- **An end:** \`Water plants @mon @wed @until2026-12-31\`. The last day is included.

You can also type plain words in the Task Pool's add field, such as \`tomorrow\`, \`friday\`,
\`in 3 days\`, \`jan 5\`, \`every other tuesday\` or \`every weekday\`. Ascend turns them into
the \`@\` words above before it saves, so the file never holds a relative word.

To stop a repeat, use **Stop repeating after…** on the task. It adds \`@until\` and keeps
every earlier day. **Remove repeat** keeps the task as a one-off.

## How to write a schedule

\`Core/Schedule.md\` holds your timetable. The calendar edits it for you, and you can edit it
by hand. Each block is a list item that starts with a time range:

- \`- 09:00-10:30 Deep work @mon @wed\`
- \`- 14:00-15:00 Review @weekly @2026-12-28\`
- \`- 23:00-07:00 Sleep @daily\` (an end earlier than the start crosses midnight)

Put \`## Coding\` (a Realm's name) above blocks to show them only in that Realm. Blocks above
any heading show in every Realm. A block with no repeat and no date, or a line Ascend cannot
read, shows a warning in the calendar and is never rewritten. Blocks cannot be ticked and
never ring a reminder.

## Keyboard shortcuts

\`Mod\` is Ctrl on Windows and Linux, and Cmd on macOS.

| Keys | What it does |
|------|--------------|
| \`Mod+P\` | Switch note: open tabs and recent notes |
| \`Mod+K\` | Open the search panel |
| \`Mod+S\` | Save the open note now |
| \`Mod+J\` | Open the Dungeon panel, ready to Start |
| \`Escape\` | Close the Right Panel |
| \`Mod+1 … Mod+9\` | Switch to the Realm with that number |
| \`Arrow keys\` | Move through the file tree; Left and Right fold folders |
| \`Mod+Shift+H\` | Highlight the selection, or remove the highlight it is in |
| \`Mod+Alt+F\` | Add a footnote at the cursor and type its note at the end |
| \`Mod+Alt+C\` | Make a Card from the selection: a cloze, or a question and answer |
| \`Mod+Alt+T\` | Insert a table |
| \`Mod+Alt+I\` | Mark links to images as images (the selection, or the whole note) |
| \`Mod+Alt+Shift+I\` | Add or remove the image mark on the link under the cursor |
| \`Mod+Alt+L\` | Lock or unlock the open note (read-only in the editor) |

## Install, open and update

Ascend is a small program that runs in the background (the Service) and a browser tab that shows it.

- **Install, Windows** (PowerShell, no administrator rights):
  \`irm https://github.com/GooseGustin/Ascend-Realms/releases/latest/download/install.ps1 | iex\`
- **Install, macOS and Linux:**
  \`curl -fsSL https://github.com/GooseGustin/Ascend-Realms/releases/latest/download/install.sh | sh\`
- **Open the app:** run \`ascend open\`. The address changes every time the Service starts, so
  there is nothing to bookmark. The Service starts at login by itself.
- **Update:** \`ascend update --check\` says whether a newer release exists, and \`ascend update\`
  installs it and restarts the Service. Nothing updates itself; you run it.
- **Start, stop, look:** \`ascend start\`, \`ascend stop\`, \`ascend status\`.
- **Uninstall:** \`ascend uninstall\` removes the program and leaves your vault alone.
- **The browser extension** blocks sites during a Dungeon and captures pages to the Inbox. It is
  not in a browser store yet; the user guide says how to load it.

The full guide is at https://github.com/GooseGustin/Ascend-Realms/blob/main/docs/guide.md and the
install notes are at https://github.com/GooseGustin/Ascend-Realms/blob/main/docs/install.md.

## Keep your vault backed up, and on two computers

Your vault is a git repository once you turn that on, and a private remote such as a private GitHub
repository keeps it backed up and in step between computers. Ascend never adds the remote for you.

1. Create an empty **private** repository on GitHub, then run \`gh auth login\` and
   \`gh auth setup-git\` once. The Service cannot type a password, so git has to sign in by itself.
2. Click the git badge in the top bar and choose **Initialize Repository** (or **Enable**).
3. In a terminal inside the vault, run \`git remote add origin <the repository's address>\`, then
   \`git push -u origin HEAD\`.
4. Pick how often Ascend saves on the **Git** tab of Settings. The default is every 15 minutes.

On a second computer, install Ascend and run
\`ascend install --clone <the repository's address>\`. It clones the vault into an empty folder (add
\`--vault <path>\` to choose it), then installs. Click the git badge and choose **Enable** there too.
Each computer pulls what the other pushed when it starts and every five minutes.

If both computers changed the same note, Ascend stops, keeps both versions and the badge shows
"Conflict". Click it, and choose for each note: keep this computer's version, the other computer's,
or both (the other one is saved beside it as a separate note). Nothing is merged for you.

## Where to get help

Report a problem or ask for something at https://github.com/GooseGustin/Ascend-Realms/issues.

This note is an ordinary note. Edit it, or delete it.`;

const presets = `---\npresets:\n  - name: Deep\n    allowlist: []\n    blocklist:\n      - facebook.com\n      - instagram.com\n      - pinterest.com\n      - x.com\n      - reddit.com\n      - youtube.com\n    hard: [facebook.com, instagram.com, pinterest.com]\n    soft: [reddit.com, x.com]\n    phrase: "I am choosing distraction over my goal"\n    suggested-duration-minutes: 50\n---\n`;
const taskLinePattern = /^(\s*)([-*+]|\d+[.)])\s+\[([ xX>])\]\s+(.*)$/;
// One block id grammar for Tasks and Cards; see BLOCK_ID_PATTERN in the shared package.
const blockIdPattern = BLOCK_ID_PATTERN;
const carriedPattern = /\s+%%carried:(\d+)%%(?=\s|$)/;

export interface ParsedTaskLine {
  line: number;
  text: string;
  done: boolean;
  deferred: boolean;
  blockId: string | undefined;
  carried: number | undefined;
  indent: number;
  marker: string;
}
export interface TaskUpdate {
  path: string;
  line?: number;
  blockId?: string;
  done?: boolean;
}

function toPosix(value: string): string {
  return value.split(path.sep).join("/");
}
function relativePath(root: string, filePath: string): string {
  return toPosix(path.relative(root, filePath));
}
export function sanitizeName(name: string): string {
  return (
    name
      .trim()
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
      .replace(/\s+/g, " ")
      .trim() || "Untitled"
  );
}
async function exists(directory: string, name: string): Promise<boolean> {
  try {
    await stat(path.join(directory, name));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
async function uniquePath(directory: string, stem: string, extension: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  const base = `${stem}${extension}`;
  if (!(await exists(directory, base))) return path.join(directory, base);
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${stem} ${index}${extension}`;
    if (!(await exists(directory, candidate))) return path.join(directory, candidate);
  }
  throw new Error(`Unable to create a unique filename for ${stem}`);
}
async function writeIfMissing(filePath: string, contents: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  try {
    await writeFile(filePath, contents, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}
/**
 * Seeds a note that does not exist yet, giving it the frontmatter id every
 * Note carries (IMPLEMENTATION.md section 5). Configuration files such as
 * .realm.md and Daily Notes, which have no frontmatter by design, use
 * writeIfMissing directly instead.
 */
export async function seedNote(filePath: string, contents: string): Promise<void> {
  await writeIfMissing(filePath, ensureNoteIdentity(contents));
}

/**
 * Root files that describe the vault itself to people and to coding agents.
 * They are read where they are, so adopting a vault never moves them.
 */
const VAULT_DESCRIPTION_FILES = new Set(["readme.md", "claude.md", "agents.md"]);

/**
 * Adopts an existing folder by moving its root notes into `Core/` (DESIGN.md:
 * "existing root notes move into /Core/ wholesale"). It is called only on the
 * first bootstrap of a vault. Run on every start, it moved each note the user
 * put back at the root, `README.md` and `CLAUDE.md` included, which made the
 * vault illegible to the tools that read those files.
 */
async function moveExistingRootNotes(root: string, core: string): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (
      !entry.isFile() ||
      path.extname(entry.name).toLowerCase() !== ".md" ||
      RESERVED_ROOT_FILES.has(entry.name) ||
      VAULT_DESCRIPTION_FILES.has(entry.name.toLowerCase())
    )
      continue;
    const source = path.join(root, entry.name);
    const destination = await uniquePath(
      core,
      path.basename(entry.name, path.extname(entry.name)),
      path.extname(entry.name),
    );
    try {
      await rename(source, destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await rm(source, { force: true });
    }
  }
}
/**
 * The name `writeFileAtomic` and `saveNote` give their temporary sibling:
 * `<file>.<pid>.<uuid>.tmp`. The vault sweep removes only names of this shape,
 * so a `.tmp` file the user made is never touched.
 */
const ATOMIC_TEMPORARY = /\.\d+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;

/**
 * Sweeps the cache's orphaned `.tmp` files. The trash is skipped: it holds
 * deleted notes and folders as they were, and a `.tmp` inside a trashed folder
 * belongs to that folder until it is restored or purged.
 */
async function removeTemporaryFiles(directory: string, trash: string): Promise<void> {
  await ensureDirectory(directory);
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entryPath !== trash) await removeTemporaryFiles(entryPath, trash);
    } else if (entry.isFile() && entry.name.endsWith(".tmp")) await rm(entryPath, { force: true });
  }
}

/**
 * Sweeps the temporaries an interrupted atomic write left among the notes
 * (IMPLEMENTATION.md, "Atomic writes and rescan"). Dot-folders are skipped:
 * Ascend writes no notes there, and `.git` and the cache are not the vault's
 * content. Links are not followed, since the target is not the vault's own.
 */
async function removeVaultTemporaryFiles(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith(".")) await removeVaultTemporaryFiles(entryPath);
    } else if (entry.isFile() && ATOMIC_TEMPORARY.test(entry.name)) {
      await rm(entryPath, { force: true });
    }
  }
}

/**
 * Keeps temporaries out of the vault's history. A write interrupted between
 * the sweep and an auto-commit would otherwise reach `git add -A`. Only a
 * vault that is already a repository is touched, and the user's own
 * `.gitignore` is appended to, never rewritten.
 */
async function ensureTemporariesIgnored(root: string): Promise<void> {
  if (!(await statIfExists(path.join(root, ".git")))) return;
  const file = path.join(root, ".gitignore");
  const existing = (await readTextIfExists(file)) ?? "";
  if (existing.split(/\r?\n/).some((line) => line.trim() === "*.tmp")) return;
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const separator = existing.length > 0 && !existing.endsWith("\n") ? eol : "";
  await appendFile(file, `${separator}*.tmp${eol}`, "utf8");
}

/** The vault-relative path of the timetable. */
export const SCHEDULE_PATH = "Core/Schedule.md";

/** What a seeded `Schedule.md` says about its own format. Shown to the user, so it is plain. */
export const SCHEDULE_SEED = `# Schedule

<!--
Your weekly timetable. One block per line:

  - 09:00-10:30 Deep work @mon @wed
  - 14:00-15:00 Review @weekly @2026-12-21
  - 23:00-07:00 Sleep @daily

A block starts with a time range (an end earlier than the start crosses
midnight), then a title, then @mon..@sun, @daily, @weekly, @monthly or
@every2weeks, optionally @YYYY-MM-DD (the start of a repeat, or the day of a
one-off block) and @untilYYYY-MM-DD. A block with neither a repeat nor a day
is ignored with a warning.

Put "## <Realm name>" above blocks that belong to one Realm. Blocks above any
heading show in every Realm. Blocks are not tasks: they cannot be ticked and
they send no reminders.
-->

`;

export async function bootstrapVault(
  vault: string,
  environment: ReturnType<typeof getEnvironment> = getEnvironment(),
): Promise<VaultLayout> {
  const root = path.resolve(vault);
  const core = path.join(root, "Core");
  const cacheDirectory = getCacheDirectory(root, environment);
  await ensureDirectory(root);
  await ensureDirectory(core);
  await ensureDirectory(cacheDirectory);
  // Core's `.realm.md` is the vault's own record that it has been adopted. It
  // lives in the vault, so deleting the cache cannot make adoption run again,
  // and it is written just below, so adoption runs exactly once.
  const coreConfig = path.join(core, ".realm.md");
  if (!(await statIfExists(coreConfig))) await moveExistingRootNotes(root, core);
  await writeIfMissing(coreConfig, realmConfiguration);
  await seedNote(path.join(core, "Tasks.md"), "- [ ] Add tasks here, or use the Task Widget.\n");
  await seedNote(path.join(core, "Inbox.md"), "Captured links and text land here.\n");
  await seedNote(path.join(core, "Welcome.md"), WELCOME_NOTE);
  await mkdir(path.join(core, "Projects"), { recursive: true });
  await seedNote(path.join(core, "Presets.md"), presets);
  await seedNote(path.join(core, "Profile.md"), "# Profile\n\n");
  await seedNote(path.join(core, "Schedule.md"), SCHEDULE_SEED);
  await seedNote(path.join(core, "Goals.md"), "# Goals\n\n");
  await mkdir(path.join(core, "Daily"), { recursive: true });
  await mkdir(path.join(core, "Sessions"), { recursive: true });
  await writeIfMissing(path.join(cacheDirectory, ".gitignore"), "*\n");
  // `trash.ts` keeps deleted entries in `<cache>/trash`.
  await removeTemporaryFiles(cacheDirectory, path.join(cacheDirectory, "trash"));
  await removeVaultTemporaryFiles(root);
  await ensureTemporariesIgnored(root);
  return { root, core, cacheDirectory, databasePath: getDatabasePath(root, environment) };
}

/**
 * Gives a note the frontmatter `id:` and `created:` every Note carries
 * (IMPLEMENTATION.md section 5), and returns it unchanged when it has one.
 *
 * The block is found by `locateFrontmatter`, the parser's own rule, so a byte
 * order mark or CRLF endings cannot hide a real block and earn the note a
 * second one. The mark and the note's line ending are kept: the added lines
 * use the ending the note already uses, and nothing else is rewritten.
 */
export function ensureNoteIdentity(content: string): string {
  const bounds = locateFrontmatter(content);
  const bom = content.startsWith("﻿") ? "﻿" : "";
  const text = content.slice(bom.length);
  const eol = /\r\n/.test(text) ? "\r\n" : "\n";
  const identity = `id: ${randomUUID()}${eol}created: ${new Date().toISOString()}${eol}`;
  if (!bounds) return `${bom}---${eol}${identity}---${eol}${eol}${text}`;
  const [opening = "", ...rest] = bounds.lines;
  if (rest.slice(0, bounds.closing - 1).some((line) => /^id:\s*\S/.test(line))) return content;
  // An opening line with no terminator cannot occur here, since a closing
  // line follows it, so the identity always starts on a line of its own.
  return `${bom}${opening}${identity}${rest.join("")}`;
}
export async function listMarkdownFiles(
  directory: string,
  baseDirectory = directory,
): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") && entry.name !== ".realm.md") continue;
    if (entry.name === ".git" || entry.name === ".ascend" || entry.name === ".ascend-dev") continue;
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await listMarkdownFiles(entryPath, baseDirectory)));
    else if (entry.isFile() && entry.name.endsWith(".md"))
      files.push(toPosix(path.relative(baseDirectory, entryPath)));
  }
  return files.sort();
}
export async function listRealms(vault: string): Promise<Realm[]> {
  const entries = await readdir(vault, { withFileTypes: true });
  const realms: Realm[] = [];
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      entry.name.startsWith(".") ||
      entry.name === "Core" ||
      entry.name === "Projects"
    )
      continue;
    const realmPath = path.join(vault, entry.name);
    const configPath = path.join(realmPath, ".realm.md");
    try {
      realms.push({
        path: relativePath(vault, realmPath),
        name: entry.name,
        config: parseFrontmatter(await readFile(configPath, "utf8")).frontmatter,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const coreConfig = (await readTextIfExists(path.join(vault, "Core", ".realm.md"))) ?? "";
  realms.unshift({
    path: "Core",
    name: "Core",
    config: coreConfig ? parseFrontmatter(coreConfig).frontmatter : {},
  });
  return realms;
}
export function paletteFor(name: string): { background: string; accent: string; typography: string } {
  return paletteForName(name);
}

/**
 * The text of a new Realm's `.realm.md`. Creating an empty Realm and importing
 * a folder both use it, so they start from the same widgets and `view:` block;
 * the importer always writes a fresh one and never trusts a config that came
 * with the folder.
 */
export function realmConfigText(
  realm: string,
  number: number,
  purpose: string,
  palette: { background: string; accent: string; typography: string },
): string {
  const purposeLine = purpose ? "purpose: \"" + sanitizePurpose(purpose) + "\"\n" : "";
  return `---\nrealm: ${realm}\nkind: realm\nnumber: ${number}\n${purposeLine}view:\n  background: "${palette.background}"\n  accent: "${palette.accent}"\n  typography: ${palette.typography}\nwidgets:\n  - id: notes\n    open: true\n    span: full\n  - id: task-pool\n    open: true\n    span: full\n  - id: projects\n    open: true\n    span: full\n  - id: backlinks\n    open: false\n    span: half\npresets: []\nallowlist: []\n---\n\n# ${realm}\n`;
}

export interface CreateRealmOptions {
  view?: { background: string; accent: string; typography?: string };
}

export async function createRealm(vault: string, name: string, purpose = "", options: CreateRealmOptions = {}): Promise<Realm> {
  // A Realm is a top-level folder, so its name must be one plain segment:
  // `..` would place it outside the vault and `.git` inside the repository.
  const realm = assertPlainName(sanitizeName(name), "Realm");
  const directory = await uniquePath(vault, realm, "");
  
  // Use provided view or derive from name
  let palette: { background: string; accent: string; typography: string };
  if (options.view) {
    validateView(options.view);
    palette = {
      background: options.view.background,
      accent: options.view.accent,
      typography: options.view.typography ?? "sans",
    };
  } else {
    palette = paletteForName(realm);
  }
  
  const number = (await listRealms(vault)).length + 1;
  const trimmedPurpose = purpose.trim();
  
  const frontmatter = realmConfigText(realm, number, trimmedPurpose, palette);
  await writeIfMissing(path.join(directory, ".realm.md"), frontmatter);
  await seedNote(path.join(directory, "Tasks.md"), "- [ ] Add tasks here.\n");
  await mkdir(path.join(directory, "Projects"), { recursive: true });
  return { path: relativePath(vault, directory), name: realm, config: {} };
}export async function createProject(
  vault: string,
  realmName: string,
  name: string,
): Promise<Project> {
  // The Realm must already exist: a Realm is a folder holding `.realm.md`.
  // Without this, a typo or a crafted name would conjure a folder wherever it
  // pointed. Both names are single segments, checked before they meet a path.
  const realm = assertPlainName(realmName, "Realm");
  const config = await resolveVaultNote(vault, `${realm}/.realm.md`);
  if (!(await stat(config.absolute).then((entry) => entry.isFile(), () => false))) {
    throw new Error(`No Realm named ${realm}`);
  }
  const displayName = assertPlainName(sanitizeName(name), "project");
  const projects = await resolveVaultEntry(vault, `${config.relative.split("/")[0]}/Projects`, "folder");
  const projectDirectory = await uniquePath(projects.absolute, displayName, "");
  const index = await uniquePath(projectDirectory, "index", ".md");
  await writeFile(
    index,
    ensureNoteIdentity(
      `---\nname: ${displayName}\nstatus: active\n---\n\n# ${displayName}\n\n## Tasks\n`,
    ),
    "utf8",
  );
  return {
    path: relativePath(vault, projectDirectory),
    name: displayName,
    index_path: relativePath(vault, index),
    task_count: 0,
  };
}
async function getNoteStats(filePath: string): Promise<{ mtime: Date }> {
  return { mtime: (await stat(filePath)).mtime };
}
/**
 * The version a save quotes back: a hash of the note's text. A hash rather
 * than the modification time, because Ascend's own task writes often rewrite
 * a file byte-for-byte unchanged, and a bumped time would then refuse the
 * editor's next save for nothing.
 */
export function noteVersion(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex").slice(0, 32);
}

/**
 * Reads a note from disk with what the app shows around the editor: its
 * version, its frontmatter as properties, and its tags.
 */
export async function readNote(vault: string, relativePathValue: string): Promise<Note> {
  const { absolute: filePath, relative } = await resolveVaultNote(vault, relativePathValue);
  const content = await readFile(filePath, "utf8");
  const parsed = parseFrontmatter(content);
  const heading = content.split(/\r?\n/).find((line) => line.startsWith("# ")) ?? "";
  return {
    path: relative,
    id: typeof parsed.frontmatter.id === "string" ? parsed.frontmatter.id : undefined,
    title: heading.slice(2).trim() || path.basename(filePath, ".md"),
    content,
    realm: relative.split("/")[0] ?? "Core",
    updated_at: new Date((await getNoteStats(filePath)).mtime).toISOString(),
    version: noteVersion(content),
    properties: parsed.frontmatter,
    tags: readTags(parsed.frontmatter),
  };
}
export function isDailyNotePath(relativePathValue: string): boolean {
  return relativePathValue.replace(/\\/g, "/").startsWith("Core/Daily/");
}

/**
 * A save refused because the file changed after the client read it: in
 * Obsidian, in Claude Code, or through another Ascend write. `current` is the
 * note as it is now, or `undefined` when it has been deleted since.
 */
export class StaleNoteError extends Error {
  constructor(
    public readonly notePath: string,
    public readonly current: Note | undefined,
  ) {
    super(`${notePath} changed since it was opened`);
    this.name = "StaleNoteError";
  }
}

/** What a save may require of the file it replaces. */
export interface SaveNoteOptions {
  /**
   * The {@link Note.version} the client read. When given, the save lands only
   * if the file still has that version; otherwise it throws
   * {@link StaleNoteError} and leaves the file as it is. Left out, the save
   * is unconditional, as the Service's own writers (Presets) need.
   */
  baseVersion?: string | undefined;
}

/** Writes a note's full content, refusing a stale save when given a base version. */
export async function saveNote(
  vault: string,
  relativePathValue: string,
  content: string,
  options: SaveNoteOptions = {},
): Promise<Note> {
  const { absolute: filePath, relative } = await resolveVaultNote(vault, relativePathValue);
  // The check and the write sit under one lock, or a task write could land
  // between them and be overwritten by a save that had just been approved.
  return withFileLock(filePath, async () => {
    if (options.baseVersion !== undefined) {
      const existing = await readTextIfExists(filePath);
      if (existing === undefined || noteVersion(existing) !== options.baseVersion) {
        throw new StaleNoteError(
          relative,
          existing === undefined ? undefined : await readNote(vault, relative),
        );
      }
    }
    await mkdir(path.dirname(filePath), { recursive: true });
    // The Daily Note exception is decided on the resolved path. The raw string
    // only has to start like a Daily path to look like one, and a body written
    // verbatim, without the identity block, is exactly what that would buy.
    const finalContent = isDailyNotePath(relative) ? content : ensureNoteIdentity(content);
    await writeFileAtomic(filePath, finalContent);
    return readNote(vault, relative);
  });
}
/**
 * Writes a whole file through a temporary sibling and a rename, so a crash
 * leaves either the old file or the new one and never half of each
 * (IMPLEMENTATION.md section 5, "Atomic writes"). Startup sweeps up any
 * orphaned `.tmp` left behind.
 */
export async function writeFileAtomic(filePath: string, contents: string): Promise<void> {
  const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, contents, "utf8");
  await rename(temporary, filePath);
}

export function parseTaskLine(line: string, lineIndex: number): ParsedTaskLine | undefined {
  const match = line.match(taskLinePattern);
  if (!match) return undefined;
  const [, indent, marker, box, remainder] = match;
  if (indent === undefined || !marker || !box || remainder === undefined) return undefined;

  // The block id and the carry count may appear in either order, so each is
  // lifted off the tail rather than pinned to one position in a single pattern.
  let text = remainder;
  const blockIdMatch = text.match(blockIdPattern);
  if (blockIdMatch?.[0]) text = text.replace(blockIdMatch[0], "");
  const carriedMatch = text.match(carriedPattern);
  if (carriedMatch?.[0]) text = text.replace(carriedMatch[0], "");
  text = text.trim();
  if (!text) return undefined;

  return {
    line: lineIndex,
    text,
    done: box.toLowerCase() === "x",
    deferred: box === ">",
    blockId: blockIdMatch?.[1] ?? undefined,
    carried: carriedMatch?.[1] === undefined ? undefined : Number(carriedMatch[1]),
    indent: indent.length,
    marker,
  };
}
export async function listTasks(
  vault: string,
  directory = ".",
  exclude: string[] = [],
): Promise<Task[]> {
  // Not a request path: callers pass the folder of a note they have already
  // resolved through the vault path guard, or nothing for the whole vault.
  const root = path.resolve(vault, directory);
  const excluded = new Set(exclude.map((item) => path.resolve(vault, item)));
  const tasks: Task[] = [];
  async function walk(current: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const filePath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(filePath);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      if (
        excluded.has(path.resolve(filePath)) ||
        entry.name.startsWith(".") ||
        entry.name === "Daily" ||
        entry.name === "Sessions"
      )
        continue;
      const content = await readFile(filePath, "utf8");
      const relative = relativePath(vault, filePath);
      if (relative.startsWith("Core/Daily/") || relative.startsWith("Core/Sessions/")) continue;
      const lines = content.split(/\r?\n/);
      const parents: ParsedTaskLine[] = [];
      lines.forEach((sourceLine, index) => {
        const parsed = parseTaskLine(sourceLine, index + 1);
        if (!parsed) return;
        while (parents.length && parsed.indent <= (parents[parents.length - 1]?.indent ?? -1))
          parents.pop();
        const task: Task = {
          id: parsed.blockId ?? randomUUID(),
          path: relative,
          line: parsed.line,
          text: parsed.text,
          done: parsed.done,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          parentId: undefined,
          blockId: parsed.blockId,
          carried: parsed.carried,
          indent: parsed.indent,
        };
        if (parents.length) task.parentId = parents[parents.length - 1]?.blockId;
        tasks.push(task);
        if (!parsed.done) parents.push(parsed);
      });
    }
  }
  await walk(root);
  return tasks;
}
export interface CreateTaskOptions {
  heading?: string;
  isTaken?: (id: string) => boolean;
}

/**
 * Generate a unique block ID (^ + 6 base36 chars) that isn't already taken.
 * Tasks use it on commit and Cards on their first review, so both stamp ids
 * of the one grammar `BLOCK_ID_PATTERN` reads.
 */
export async function generateUniqueBlockId(isTaken?: (id: string) => boolean): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const blockId = randomUUID().replace(/-/g, "").slice(0, 6).toLowerCase();
    if (!isTaken || !isTaken(blockId)) {
      return blockId;
    }
  }
  // Fallback: use timestamp-based ID if all random attempts collide
  return Date.now().toString(36).padStart(6, "0").slice(-6);
}

/**
 * Insert a task line into the content under a specific heading.
 * If heading is provided, insert at the END OF THAT SECTION (before the next heading
 * of the same or higher level, after the last non-blank line of the section).
 * If heading is missing or not found, append "## Tasks\n" then the task at end of file.
 */
function insertTaskUnderHeading(
  content: string,
  heading: string,
  line: string,
): string {
  const lines = content.split(/\r?\n/);
  const headingPattern = new RegExp(`^#{1,6}\\s+${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i");
  
  let headingIndex = -1;
  let headingLevel = 0;
  
  // Find the heading
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const match = line.match(/^(#{1,6})\s+/);
    if (match) {
      if (headingPattern.test(line)) {
        headingIndex = i;
        headingLevel = match[1]?.length ?? 0;
        break;
      }
    }
  }
  
  if (headingIndex === -1) {
    // Heading not found - append heading and task at end
    const hasContent = content.trim().length > 0;
    const separator = hasContent && !content.endsWith("\n") ? "\n\n" : "\n";
    return `${content}${separator}## ${heading}\n${line}`;
  }
  
  // Find the end of the section (next heading of same or higher level)
  let insertAt = lines.length;
  for (let i = headingIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const match = line.match(/^(#{1,6})\s+/);
    if (match && match[1]) {
      if (match[1].length <= headingLevel) {
        insertAt = i;
        break;
      }
    }
  }
  
  // Find the last non-blank line in the section
  let lastNonBlank = insertAt - 1;
  while (lastNonBlank > headingIndex) {
    const line = lines[lastNonBlank];
    // A blank line is "", which is falsy: test for undefined, not truthiness,
    // or the walk stops at the first blank and the task lands after the gap.
    if (line === undefined || line.trim() !== "") break;
    lastNonBlank -= 1;
  }
  
  // Insert after the last non-blank line. The line arrives newline-terminated
  // for the append branches above; spliced into an array that is joined with
  // newlines, that terminator would leave a blank line under every task.
  const newLines = [
    ...lines.slice(0, lastNonBlank + 1),
    line.replace(/\r?\n$/, ""),
    ...lines.slice(lastNonBlank + 1),
  ];
  
  return newLines.join("\n");
}

export async function createTask(
  vault: string,
  relativePathValue: string,
  text: string,
  options: CreateTaskOptions = {},
): Promise<Task> {
  const filePath = (await resolveVaultNote(vault, relativePathValue)).absolute;
  await mkdir(path.dirname(filePath), { recursive: true });
  // Generate unique block ID
  const blockId = await generateUniqueBlockId(options.isTaken);
  const line = `- [ ] ${text.trim()} ^${blockId}\n`;

  const final = await withFileLock(filePath, async () => {
    // Only a note that does not exist starts empty. Any other read failure
    // stops here: the write below replaces the whole file, so an unread note
    // would be replaced by the one new task.
    const existing = (await readTextIfExists(filePath)) || ensureNoteIdentity("");
    const next = options.heading
      ? insertTaskUnderHeading(existing, options.heading, line)
      : existing.endsWith("\n")
        ? `${existing}${line}`
        : `${existing}\n${line}`;
    await writeFileAtomic(filePath, next);
    return next;
  });
  const tasks = await listTasks(vault, path.dirname(filePath));
  return (
    tasks.find((item) => item.blockId === blockId) ?? {
      id: blockId,
      path: relativePath(vault, filePath),
      line: final.split(/\r?\n/).length,
      text: text.trim(),
      done: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      parentId: undefined,
      blockId,
      carried: undefined,
      indent: 0,
    }
  );
}
function findTaskIndex(lines: string[], update: TaskUpdate): number {
  if (update.line !== undefined && update.line > 0) return update.line - 1;
  if (!update.blockId) return -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (parseTaskLine(lines[index] ?? "", index + 1)?.blockId === update.blockId) return index;
  }
  return -1;
}

/**
 * A repeating task — a recurrence token such as `@daily` or `@mon` in the line — stays in the
 * Pool after being committed, and is never offered as abandoned carry-over.
 */
// The one parser lives in @ascend/shared; re-exported so existing callers keep their import.
export { isRepeating };

export function renderTaskLine(parsed: ParsedTaskLine, done?: boolean): string {
  const box = (done ?? parsed.done) ? "[x]" : parsed.deferred && done === undefined ? "[>]" : "[ ]";
  const carried = parsed.carried === undefined ? "" : ` %%carried:${parsed.carried}%%`;
  const blockId = parsed.blockId ? ` ^${parsed.blockId}` : "";
  return `${" ".repeat(parsed.indent)}${parsed.marker} ${box} ${parsed.text}${carried}${blockId}`;
}

export async function updateTask(vault: string, update: TaskUpdate): Promise<Task | undefined> {
  const filePath = (await resolveVaultNote(vault, update.path)).absolute;
  const targetIndex = await withFileLock(filePath, async () => {
    const lines = (await readFile(filePath, "utf8")).split(/\r?\n/);
    const index = findTaskIndex(lines, update);
    if (index < 0) return -1;
    const parsed = parseTaskLine(lines[index] ?? "", index + 1);
    if (!parsed) return -1;
    lines[index] = renderTaskLine(parsed, update.done);
    await writeFileAtomic(filePath, lines.join("\n"));
    return index;
  });
  if (targetIndex < 0) return undefined;
  const updated = (await listTasks(vault, path.dirname(filePath))).find(
    (item) => item.line === targetIndex + 1,
  );
  return updated ? { ...updated, done: update.done ?? updated.done } : undefined;
}
export async function removeTask(vault: string, update: TaskUpdate): Promise<boolean> {
  const filePath = (await resolveVaultNote(vault, update.path)).absolute;
  return withFileLock(filePath, async () => {
    const lines = (await readFile(filePath, "utf8")).split(/\r?\n/);
    const index = findTaskIndex(lines, update);
    if (index < 0 || !parseTaskLine(lines[index] ?? "", index + 1)) return false;
    lines.splice(index, 1);
    await writeFileAtomic(filePath, lines.join("\n"));
    return true;
  });
}
/**
 * The vault path of a day's Daily Note, whether or not it exists yet. A write
 * that will reach it names it up front, so it can be locked with the other
 * file in the operation before either is read.
 */
export function dailyNotePath(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid daily note date");
  return `Core/Daily/${date}.md`;
}

export async function createDailyNote(
  vault: string,
  date = localDateString(),
): Promise<string> {
  const daily = path.join(vault, ...dailyNotePath(date).split("/"));
  await mkdir(path.dirname(daily), { recursive: true });
  // The empty checkbox under Plan is somewhere to start typing the day's list.
  // It has no text, so the task parser skips it until something is written.
  // Committed and carried tasks land directly under the heading, above it.
  await writeIfMissing(daily, `# ${date}\n\n## Plan\n- [ ] \n\n## Notes\n`);
  return relativePath(vault, daily);
}
export interface CommitTaskOptions {
  /** Whether a block id is already used anywhere in the vault. */
  isTaken?: (id: string) => boolean;
}

/**
 * Commits a pool line to a day's Daily Note (ADR-0008): the line is copied
 * under `## Plan`, and the source and the copy share one block id so that
 * completing either reaches the other.
 *
 * A source line with no id is stamped with one first. Without it the copy is
 * an orphan — ticking it would never reach the source — which is the
 * copy-without-sync design ADR-0008 rejected.
 *
 * Committing an ordinary task twice in a day is a no-op: it is already in the
 * plan. A repeating task (`@daily`, `@mon`, ...) may be committed twice, and both
 * copies carry the same id; doing it twice in one day is a deliberate act, such
 * as two sessions of the same practice.
 */
export async function commitTask(
  vault: string,
  update: TaskUpdate,
  date = localDateString(),
  options: CommitTaskOptions = {},
): Promise<string> {
  const sourceFile = (await resolveVaultNote(vault, update.path)).absolute;
  const dailyFile = (await resolveVaultNote(vault, dailyNotePath(date))).absolute;
  // Both files are locked together, in the lock module's fixed order, so a
  // tick on either copy cannot interleave with the commit.
  return withFileLocks([sourceFile, dailyFile], () =>
    commitLocked(vault, sourceFile, update, date, options),
  );
}

async function commitLocked(
  vault: string,
  sourceFile: string,
  update: TaskUpdate,
  date: string,
  options: CommitTaskOptions,
): Promise<string> {
  const sourceLines = (await readFile(sourceFile, "utf8")).split(/\r?\n/);
  let at = findTaskIndex(sourceLines, update);
  // A stale line number must not commit whichever task now sits there: when
  // the caller also named a block id, the id wins.
  if (
    update.blockId &&
    parseTaskLine(sourceLines[at] ?? "", at + 1)?.blockId !== update.blockId
  ) {
    at = findTaskIndex(sourceLines, { path: update.path, blockId: update.blockId });
  }
  const parsed = at < 0 ? undefined : parseTaskLine(sourceLines[at] ?? "", at + 1);
  if (!parsed) throw new Error("Task not found");

  if (!parsed.blockId) {
    parsed.blockId = await generateUniqueBlockId(options.isTaken);
    sourceLines[at] = renderTaskLine(parsed);
    await writeFileAtomic(sourceFile, sourceLines.join("\n"));
  }

  const dailyPath = await createDailyNote(vault, date);
  const dailyFile = (await resolveVaultNote(vault, dailyPath)).absolute;
  const lines = (await readFile(dailyFile, "utf8")).split(/\r?\n/);
  const alreadyPlanned = lines.some(
    (line, index) => parseTaskLine(line, index + 1)?.blockId === parsed.blockId,
  );
  if (alreadyPlanned && !isRepeating(parsed.text)) return dailyPath;

  // The copy is a top-level, open line whatever the source was: it is today's
  // instance of the work, not a mirror of the source's nesting or state.
  // The `@date` is a plan and committing is the day it happens (spec #145), so
  // the copy drops it and keeps the recurrence tokens.
  const copy = renderTaskLine({
    ...parsed,
    text: withoutPlannedDate(parsed.text),
    indent: 0,
    marker: "-",
    done: false,
    deferred: false,
  });
  const planIndex = lines.indexOf("## Plan");
  const insertion = planIndex === -1 ? lines.length : planIndex + 1;
  lines.splice(insertion, 0, copy);
  await writeFileAtomic(dailyFile, lines.join("\n"));
  return dailyPath;
}

/**
 * Gives every existing Note an `id:`, once. IMPLEMENTATION.md section 5 calls
 * for a one-time, git-visible migration that adds the field without changing
 * anything else, so this only ever prepends to frontmatter: a note that
 * already has an id is left byte-for-byte alone, and Daily Notes are skipped
 * because they carry no frontmatter by design.
 *
 * Returns the paths it rewrote.
 */
export async function ensureVaultIdentity(vault: string): Promise<string[]> {
  const files = await listMarkdownFiles(vault);
  const changed: string[] = [];

  for (const file of files) {
    if (file.split("/").some((segment) => segment.startsWith("."))) continue;
    if (isDailyNotePath(file)) continue;

    // A listed file can still be a link out of the vault; the guard skips it
    // rather than let the migration rewrite something the vault does not own.
    const filePath = await resolveVaultNote(vault, file).then(
      (resolved) => resolved.absolute,
      () => undefined,
    );
    if (filePath === undefined) continue;
    const rewrote = await withFileLock(filePath, async () => {
      // A note that cannot be read is skipped, never written: it keeps what
      // it has, and `saveNote` gives it an id the next time it is saved.
      const content = await readFile(filePath, "utf8").catch(() => undefined);
      if (content === undefined) return false;

      const withIdentity = ensureNoteIdentity(content);
      if (withIdentity === content) return false;

      await writeFileAtomic(filePath, withIdentity);
      return true;
    });
    if (rewrote) changed.push(file);
  }

  return changed;
}
