export type Environment = "development" | "production";

export interface ServiceConfig {
  environment: Environment;
  vault: string;
  portPreferences: number[];
  trashRetentionDays?: number;
}

export interface ServiceInfo {
  port: number;
  token: string;
  vault: string;
  environment: Environment;
  pid?: number;
  startedAt?: string;
}

export interface ServiceStatus {
  ok: boolean;
  port: number;
  vault: string;
  environment: Environment;
  uptimeSeconds: number;
  gitState: string;
  indexCount: number;
}

export interface GitStatus {
  repo: boolean;
  nestedIn: string | undefined;
  dirty: number;
  ahead: number;
  behind: number;
  conflicted: string[];
  remote: string | undefined;
  halted: boolean;
  lastCommitAt: string | undefined;
  consent: "unasked" | "granted" | "declined";
}

export interface ProtocolEnvelope<P = unknown> {
  v: 1;
  id: string;
  kind: "command" | "response" | "event" | "error";
  type: string;
  payload: P;
}

export interface ProtocolError {
  code: string;
  message: string;
  details?: unknown;
}

export interface VaultLayout {
  root: string;
  core: string;
  cacheDirectory: string;
  databasePath: string;
}

export interface Realm {
  path: string;
  name: string;
  config: Record<string, unknown>;
}

export interface Note {
  path: string;
  id: string | undefined;
  title: string;
  content: string;
  realm: string;
  updated_at: string;
}

export interface Task {
  id: string;
  path: string;
  line: number;
  text: string;
  done: boolean;
  created_at: string;
  updated_at: string;
  parentId: string | undefined;
  blockId: string | undefined;
  carried: number | undefined;
  indent: number;
}

export interface Project {
  path: string;
  name: string;
  index_path: string;
  task_count: number;
}

export interface ServiceState {
  vault: string;
  realms: Realm[];
  notes: Note[];
  tasks: Task[];
  projects: Project[];
  status: ServiceStatus;
}

export interface TrashEntry {
  id: string;
  originalPath: string;
  deletedAt: string;
  kind: "note" | "folder" | "inbox-block";
  noteId: string | undefined;
  contentPath: string;
}

export * from "./dates.js";
