import { randomUUID } from "node:crypto";
import path from "node:path";
import { mkdir, readdir, rename, rm, readFile, stat, writeFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
import type { Note, Project, Realm, Task, VaultLayout } from "@ascend/shared";
import { ensureDirectory, getCacheDirectory, getDatabasePath, getEnvironment } from "./config.js";

const RESERVED_ROOT_FILES = new Set([".realm.md", "Tasks.md", "Inbox.md", ".git", ".ascend", ".ascend-dev"]);
const realmConfiguration = `---\nrealm: Core\nkind: core\nwidgets:\n  - id: notes\n    open: true\n  - id: task-widget\n    open: true\n  - id: task-pool\n    open: true\n  - id: projects\n    open: true\n  - id: yesterday-review\n    open: true\npresets: []\ndefault-preset: Deep\nallowlist: []\n---\n\n# Core\n\nFree-form body. Nothing here is parsed.`;
const presets = `---\npresets:\n  - name: Deep\n    allowlist: []\n    blocklist:\n      - facebook.com\n      - instagram.com\n      - pinterest.com\n      - x.com\n      - reddit.com\n      - youtube.com\n    hard: [facebook.com, instagram.com, pinterest.com]\n    soft: [reddit.com, x.com]\n    phrase: "I am choosing distraction over my goal"\n    suggested-duration-minutes: 50\n---\n`;
const taskLinePattern = /^(\s*)([-*+]|\d+[.)])\s+\[([ xX>])\]\s+(.*)$/;
const blockIdPattern = /\s+\^([A-Za-z0-9]{6})(?=\s|$)/;
const carriedPattern = /\s+%%carried:(\d+)%%(?=\s|$)/;

export interface ParsedTaskLine { line: number; text: string; done: boolean; deferred: boolean; blockId: string | undefined; carried: number | undefined; indent: number; marker: string; }
export interface TaskUpdate { path: string; line?: number; blockId?: string; done?: boolean; }

function toPosix(value: string): string { return value.split(path.sep).join("/"); }
function relativePath(root: string, filePath: string): string { return toPosix(path.relative(root, filePath)); }
function resolveInside(root: string, relativePathValue: string): string { const candidate = path.resolve(root, relativePathValue.replace(/\\/g, "/").replace(/^\/+/, "")); const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`; if (candidate !== root && !candidate.startsWith(prefix)) throw new Error(`Path is outside the vault: ${relativePathValue}`); return candidate; }
function sanitizeName(name: string): string { return name.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/\s+/g, " ").trim() || "Untitled"; }
async function exists(directory: string, name: string): Promise<boolean> { try { await stat(path.join(directory, name)); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; } }
async function uniquePath(directory: string, stem: string, extension: string): Promise<string> { await mkdir(directory, { recursive: true }); const base = `${stem}${extension}`; if (!(await exists(directory, base))) return path.join(directory, base); for (let index = 2; index < 1000; index += 1) { const candidate = `${stem} ${index}${extension}`; if (!(await exists(directory, candidate))) return path.join(directory, candidate); } throw new Error(`Unable to create a unique filename for ${stem}`); }
async function writeIfMissing(filePath: string, contents: string): Promise<void> { await mkdir(path.dirname(filePath), { recursive: true }); try { await writeFile(filePath, contents, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; } }
async function moveExistingRootNotes(root: string, core: string): Promise<void> { const entries = await readdir(root, { withFileTypes: true }); for (const entry of entries) { if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".md" || RESERVED_ROOT_FILES.has(entry.name)) continue; const source = path.join(root, entry.name); const destination = await uniquePath(core, path.basename(entry.name, path.extname(entry.name)), path.extname(entry.name)); try { await rename(source, destination); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; await rm(source, { force: true }); } } }
async function removeTemporaryFiles(directory: string): Promise<void> { await ensureDirectory(directory); const entries = await readdir(directory, { withFileTypes: true }); for (const entry of entries) { const entryPath = path.join(directory, entry.name); if (entry.isDirectory()) await removeTemporaryFiles(entryPath); else if (entry.isFile() && entry.name.endsWith(".tmp")) await rm(entryPath, { force: true }); } }

export async function bootstrapVault(vault: string, environment: ReturnType<typeof getEnvironment> = getEnvironment()): Promise<VaultLayout> { const root = path.resolve(vault); const core = path.join(root, "Core"); const cacheDirectory = getCacheDirectory(root, environment); await ensureDirectory(root); await ensureDirectory(core); await ensureDirectory(cacheDirectory); await moveExistingRootNotes(root, core); await writeIfMissing(path.join(root, ".realm.md"), realmConfiguration); await writeIfMissing(path.join(root, "Tasks.md"), "- [ ] Add tasks here, or use the Task Widget.\n"); await writeIfMissing(path.join(root, "Inbox.md"), "Captured links and text land here.\n"); await mkdir(path.join(root, "Projects"), { recursive: true }); await writeIfMissing(path.join(core, ".realm.md"), realmConfiguration); await writeIfMissing(path.join(core, "Presets.md"), presets); await writeIfMissing(path.join(core, "Profile.md"), "# Profile\n\n"); await writeIfMissing(path.join(core, "Schedule.md"), "# Schedule\n\n"); await writeIfMissing(path.join(core, "Goals.md"), "# Goals\n\n"); await mkdir(path.join(core, "Daily"), { recursive: true }); await mkdir(path.join(core, "Sessions"), { recursive: true }); await writeIfMissing(path.join(cacheDirectory, ".gitignore"), "*\n"); await removeTemporaryFiles(cacheDirectory); return { root, core, cacheDirectory, databasePath: getDatabasePath(root, environment) }; }

export function parseFrontmatter(content: string): { frontmatter: Record<string, unknown>; body: string } { const lines = content.split(/\r?\n/); if (lines[0]?.trim() !== "---") return { frontmatter: {}, body: content }; const closing = lines.findIndex((line, index) => index > 0 && line.trim() === "---"); if (closing === -1) return { frontmatter: {}, body: content }; const frontmatter: Record<string, unknown> = {}; for (const line of lines.slice(1, closing)) { const match = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/); if (!match) continue; const [, key, raw] = match; if (!key || raw === undefined) continue; const value = raw.trim(); if (value === "") frontmatter[key] = []; else if (value.startsWith("[") && value.endsWith("]")) frontmatter[key] = value.slice(1, -1).split(",").map((item) => item.trim().replace(/^['"]|['"]$/g, "")); else if (value === "true") frontmatter[key] = true; else if (value === "false") frontmatter[key] = false; else if (/^-?\d+(?:\.\d+)?$/.test(value)) frontmatter[key] = Number(value); else frontmatter[key] = value.replace(/^['"]|['"]$/g, ""); } return { frontmatter, body: lines.slice(closing + 1).join("\n") }; }
export function ensureNoteIdentity(content: string): string {
  const identity = `id: ${randomUUID()}\ncreated: ${new Date().toISOString()}`;
  const opening = "---\n";
  if (!content.startsWith(opening)) return `---\n${identity}\n---\n\n${content}`;
  const closing = content.indexOf("\n---", opening.length);
  if (closing === -1) return `---\n${identity}\n---\n\n${content}`;
  const block = content.slice(opening.length, closing);
  if (/^id:\s*\S/m.test(block)) return content;
  return `---\n${identity}\n${block}${content.slice(closing)}`;
}
export async function listMarkdownFiles(directory: string, baseDirectory = directory): Promise<string[]> { const entries = await readdir(directory, { withFileTypes: true }); const files: string[] = []; for (const entry of entries) { if (entry.name.startsWith(".") && entry.name !== ".realm.md") continue; if (entry.name === ".git" || entry.name === ".ascend" || entry.name === ".ascend-dev") continue; const entryPath = path.join(directory, entry.name); if (entry.isDirectory()) files.push(...(await listMarkdownFiles(entryPath, baseDirectory))); else if (entry.isFile() && entry.name.endsWith(".md")) files.push(toPosix(path.relative(baseDirectory, entryPath))); } return files.sort(); }
export async function listRealms(vault: string): Promise<Realm[]> { const entries = await readdir(vault, { withFileTypes: true }); const realms: Realm[] = []; for (const entry of entries) { if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "Core" || entry.name === "Projects") continue; const realmPath = path.join(vault, entry.name); const configPath = path.join(realmPath, ".realm.md"); try { realms.push({ path: relativePath(vault, realmPath), name: entry.name, config: parseFrontmatter(await readFile(configPath, "utf8")).frontmatter }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } } realms.unshift({ path: "Core", name: "Core", config: {} }); return realms; }
export async function createRealm(vault: string, name: string): Promise<Realm> { const realm = sanitizeName(name); const directory = await uniquePath(vault, realm, ""); await writeIfMissing(path.join(directory, ".realm.md"), `---\nrealm: ${realm}\nkind: workspace\n---\n\n# ${realm}\n`); await writeIfMissing(path.join(directory, "Tasks.md"), "- [ ] Add tasks here.\n"); await mkdir(path.join(directory, "Projects"), { recursive: true }); return { path: relativePath(vault, directory), name: realm, config: {} }; }
export async function createProject(vault: string, realmName: string, name: string): Promise<Project> { const realm = sanitizeName(realmName); const projects = path.join(vault, realm, "Projects"); const projectDirectory = await uniquePath(projects, sanitizeName(name), ""); const index = await uniquePath(projectDirectory, "index", ".md"); const displayName = sanitizeName(name); await writeFile(index, `---\nname: ${displayName}\nstatus: active\n---\n\n# ${displayName}\n\n## Tasks\n`, "utf8"); return { path: relativePath(vault, projectDirectory), name: displayName, index_path: relativePath(vault, index), task_count: 0 }; }
export async function listProjects(vault: string, realmName?: string): Promise<Project[]> { const realms = realmName ? [realmName] : (await listRealms(vault)).map((realm) => realm.name); const projects: Project[] = []; for (const realm of realms) { const projectsRoot = path.join(vault, realm, "Projects"); let entries: Dirent[]; try { entries = await readdir(projectsRoot, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; } for (const entry of entries) { if (!entry.isDirectory()) continue; const index = path.join(projectsRoot, entry.name, "index.md"); try { const taskCount = (await listTasks(vault, `${realm}/Projects/${entry.name}`)).length; projects.push({ path: relativePath(vault, path.join(projectsRoot, entry.name)), name: entry.name, index_path: relativePath(vault, index), task_count: taskCount }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } } } return projects.sort((a, b) => a.name.localeCompare(b.name)); }
async function getNoteStats(filePath: string): Promise<{ mtime: Date }> { return { mtime: (await stat(filePath)).mtime }; }
export async function readNote(vault: string, relativePathValue: string): Promise<Note> { const filePath = resolveInside(vault, relativePathValue); const content = await readFile(filePath, "utf8"); const parsed = parseFrontmatter(content); const heading = content.split(/\r?\n/).find((line) => line.startsWith("# ")) ?? ""; const relative = relativePath(vault, filePath); return { path: relative, id: typeof parsed.frontmatter.id === "string" ? parsed.frontmatter.id : undefined, title: heading.slice(2).trim() || path.basename(filePath, ".md"), content, realm: relative.split("/")[0] ?? "Core", updated_at: new Date((await getNoteStats(filePath)).mtime).toISOString() }; }
export function isDailyNotePath(relativePathValue: string): boolean {
  return relativePathValue.replace(/\\/g, "/").startsWith("Core/Daily/");
}

export async function saveNote(vault: string, relativePathValue: string, content: string): Promise<Note> {
  const filePath = resolveInside(vault, relativePathValue);
  await mkdir(path.dirname(filePath), { recursive: true });
  const finalContent = isDailyNotePath(relativePathValue) ? content : ensureNoteIdentity(content);
  const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, finalContent, "utf8");
  await rename(temporary, filePath);
  return readNote(vault, relativePathValue);
}
export async function deleteNote(vault: string, relativePathValue: string): Promise<void> { await rm(resolveInside(vault, relativePathValue), { force: true }); }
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
export async function listTasks(vault: string, directory = ".", exclude: string[] = []): Promise<Task[]> { const root = resolveInside(vault, directory); const excluded = new Set(exclude.map((item) => path.resolve(vault, item))); const tasks: Task[] = []; async function walk(current: string): Promise<void> { const entries = await readdir(current, { withFileTypes: true }); for (const entry of entries) { const filePath = path.join(current, entry.name); if (entry.isDirectory()) { await walk(filePath); continue; } if (!entry.isFile() || !entry.name.endsWith(".md")) continue; if (excluded.has(path.resolve(filePath)) || entry.name.startsWith(".") || entry.name === "Daily" || entry.name === "Sessions") continue; const content = await readFile(filePath, "utf8"); const relative = relativePath(vault, filePath); if (relative.startsWith("Core/Daily/") || relative.startsWith("Core/Sessions/")) continue; const lines = content.split(/\r?\n/); const parents: ParsedTaskLine[] = []; lines.forEach((sourceLine, index) => { const parsed = parseTaskLine(sourceLine, index + 1); if (!parsed) return; while (parents.length && parsed.indent <= (parents[parents.length - 1]?.indent ?? -1)) parents.pop(); const task: Task = { id: parsed.blockId ?? randomUUID(), path: relative, line: parsed.line, text: parsed.text, done: parsed.done, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), parentId: undefined, blockId: parsed.blockId, carried: parsed.carried, indent: parsed.indent }; if (parents.length) task.parentId = parents[parents.length - 1]?.blockId; tasks.push(task); if (!parsed.done) parents.push(parsed); }); } } await walk(root); return tasks; }
export async function createTask(vault: string, relativePathValue: string, text: string): Promise<Task> { const filePath = resolveInside(vault, relativePathValue); await mkdir(path.dirname(filePath), { recursive: true }); const existing = await readFile(filePath, "utf8").catch(() => ""); const blockId = randomUUID().replace(/-/g, "").slice(0, 6).toLowerCase(); const line = `- [ ] ${text.trim()} ^${blockId}\n`; const final = existing.endsWith("\n") ? `${existing}${line}` : `${existing}\n${line}`; await writeFile(filePath, final, "utf8"); const tasks = await listTasks(vault, path.dirname(filePath)); return tasks.find((item) => item.blockId === blockId) ?? { id: blockId, path: relativePath(vault, filePath), line: final.split(/\r?\n/).length, text: text.trim(), done: false, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), parentId: undefined, blockId, carried: undefined, indent: 0 }; }
function findTaskIndex(lines: string[], update: TaskUpdate): number {
  if (update.line !== undefined && update.line > 0) return update.line - 1;
  if (!update.blockId) return -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (parseTaskLine(lines[index] ?? "", index + 1)?.blockId === update.blockId) return index;
  }
  return -1;
}

export function renderTaskLine(parsed: ParsedTaskLine, done?: boolean): string {
  const box = (done ?? parsed.done) ? "[x]" : parsed.deferred && done === undefined ? "[>]" : "[ ]";
  const carried = parsed.carried === undefined ? "" : ` %%carried:${parsed.carried}%%`;
  const blockId = parsed.blockId ? ` ^${parsed.blockId}` : "";
  return `${" ".repeat(parsed.indent)}${parsed.marker} ${box} ${parsed.text}${carried}${blockId}`;
}

export async function updateTask(vault: string, update: TaskUpdate): Promise<Task | undefined> {
  const filePath = resolveInside(vault, update.path);
  const lines = (await readFile(filePath, "utf8")).split(/\r?\n/);
  const targetIndex = findTaskIndex(lines, update);
  if (targetIndex < 0) return undefined;
  const parsed = parseTaskLine(lines[targetIndex] ?? "", targetIndex + 1);
  if (!parsed) return undefined;
  lines[targetIndex] = renderTaskLine(parsed, update.done);
  await writeFile(filePath, lines.join("\n"), "utf8");
  const updated = (await listTasks(vault, path.dirname(filePath))).find((item) => item.line === targetIndex + 1);
  return updated ? { ...updated, done: update.done ?? updated.done } : undefined;
}
export async function removeTask(vault: string, update: TaskUpdate): Promise<boolean> {
  const filePath = resolveInside(vault, update.path);
  const lines = (await readFile(filePath, "utf8")).split(/\r?\n/);
  const index = findTaskIndex(lines, update);
  if (index < 0 || !parseTaskLine(lines[index] ?? "", index + 1)) return false;
  lines.splice(index, 1);
  await writeFile(filePath, lines.join("\n"), "utf8");
  return true;
}
export async function createDailyNote(vault: string, date = new Date().toISOString().slice(0, 10)): Promise<string> { if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid daily note date"); const daily = path.join(vault, "Core", "Daily", `${date}.md`); await mkdir(path.dirname(daily), { recursive: true }); await writeIfMissing(daily, `# ${date}\n\n## Plan\n\n## Notes\n`); return relativePath(vault, daily); }
export async function commitTask(vault: string, update: TaskUpdate, date = new Date().toISOString().slice(0, 10)): Promise<string> { const task = (await listTasks(vault, path.dirname(resolveInside(vault, update.path)))).find((item) => item.line === update.line || item.blockId === update.blockId); if (!task) throw new Error("Task not found"); const dailyPath = await createDailyNote(vault, date); const dailyFile = resolveInside(vault, dailyPath); const lines = (await readFile(dailyFile, "utf8")).split(/\r?\n/); const marker = `- [ ] ${task.text}${task.blockId ? ` ^${task.blockId}` : ""}${task.carried !== undefined ? ` %%carried:${task.carried}%%` : ""}`; const planIndex = lines.indexOf("## Plan"); const insertion = planIndex === -1 ? lines.length : planIndex + 1; lines.splice(insertion, 0, marker); await writeFile(dailyFile, lines.join("\n"), "utf8"); return dailyPath; }
export async function searchNotes(vault: string, query: string): Promise<Note[]> { const needle = query.trim().toLowerCase(); if (!needle) return []; const files = await listMarkdownFiles(vault, vault); const results: Note[] = []; for (const file of files) { if (file === ".realm.md" || file === "Core/Presets.md") continue; const note = await readNote(vault, file).catch(() => undefined); if (note && (note.title.toLowerCase().includes(needle) || note.content.toLowerCase().includes(needle) || note.path.toLowerCase().includes(needle))) results.push(note); } return results; }
export async function getBacklinks(vault: string, sourcePath: string): Promise<string[]> { const source = path.resolve(vault, sourcePath); const links: string[] = []; const files = await listMarkdownFiles(vault, vault); for (const file of files) { const filePath = path.resolve(vault, file); if (filePath === source) continue; const content = await readFile(filePath, "utf8").catch(() => ""); if (content.includes(`[[${path.basename(sourcePath)}]]`) || content.includes(`[[${sourcePath}]]`)) links.push(file); } return links; }
