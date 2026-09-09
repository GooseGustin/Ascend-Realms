import { db } from '../db'
import { FrontmatterService } from './FrontmatterService'
import { VaultService } from './VaultService'
import type { FileEntry } from './VaultService'

export interface NoteMetadata {
  path: string
  title: string
  tags: string[]
  wordCount: number
  modifiedAt: string
  bodyExcerpt: string
}

export interface SearchResult {
  filePath: string
  title: string
  snippet?: string
  matchedIn: 'title' | 'tag' | 'body'
}

export class MetadataIndexer {
  static fromContent(content: string, path: string, modifiedAt: string): NoteMetadata {
    const { frontmatter, body } = FrontmatterService.parse(content)
    const name = path.split('/').pop()?.replace(/\.md$/, '') ?? path
    const title = (frontmatter.title as string | undefined) ?? name
    const tags = (frontmatter.tags as string[] | undefined) ?? []
    const wordCount = body.trim() ? body.trim().split(/\s+/).length : 0
    const bodyExcerpt = body.slice(0, 500)
    return { path, title, tags, wordCount, modifiedAt, bodyExcerpt }
  }

  static async indexAll(
    dirHandle: FileSystemDirectoryHandle,
    userId: string,
    vaultId: string,
  ): Promise<{ results: NoteMetadata[]; conflictPaths: Set<string> }> {
    const files: FileEntry[] = await VaultService.listMarkdownFiles(dirHandle)
    const results: NoteMetadata[] = []
    const conflictPaths = new Set<string>()

    for (const f of files) {
      try {
        const diskModifiedAt = await VaultService.fileModifiedAt(f.handle)
        const existing = await db.noteMetadata.get(`${userId}:${f.path}`)

        // External modification: disk newer than last Ascend sync by >2s
        if (
          existing &&
          new Date(diskModifiedAt).getTime() - new Date(existing.updatedAt).getTime() > 2000
        ) {
          conflictPaths.add(f.path)
        }

        const content = await (await f.handle.getFile()).text()
        const meta = MetadataIndexer.fromContent(content, f.path, diskModifiedAt)
        results.push(meta)

        await db.noteMetadata.put({
          id: `${userId}:${f.path}`,
          userId,
          vaultId,
          filePath: f.path,
          title: meta.title,
          tags: meta.tags,
          backlinks: [],
          bodyExcerpt: meta.bodyExcerpt,
          updatedAt: diskModifiedAt,
        })
      } catch {
        // Skip unreadable files
      }
    }

    return { results, conflictPaths }
  }

  // Single-file index update — call after every Ascend editor save so `updatedAt`
  // stays in sync with disk, preventing false conflict detection on next indexAll.
  static async indexFile(
    dirHandle: FileSystemDirectoryHandle,
    userId: string,
    vaultId: string,
    path: string,
  ): Promise<void> {
    try {
      const handle = await VaultService.getFileHandle(dirHandle, path)
      const diskModifiedAt = await VaultService.fileModifiedAt(handle)
      const content = await (await handle.getFile()).text()
      const meta = MetadataIndexer.fromContent(content, path, diskModifiedAt)
      await db.noteMetadata.put({
        id: `${userId}:${path}`,
        userId,
        vaultId,
        filePath: path,
        title: meta.title,
        tags: meta.tags,
        backlinks: [],
        bodyExcerpt: meta.bodyExcerpt,
        updatedAt: diskModifiedAt,
      })
    } catch {
      // Ignore unreadable files
    }
  }

  static async getIndexed(userId: string): Promise<NoteMetadata[]> {
    const rows = await db.noteMetadata.where('userId').equals(userId).toArray()
    return rows.map(r => ({
      path: r.filePath,
      title: r.title,
      tags: r.tags,
      wordCount: 0,
      modifiedAt: r.updatedAt,
      bodyExcerpt: r.bodyExcerpt ?? '',
    }))
  }

  static async search(userId: string, query: string): Promise<SearchResult[]> {
    const q = query.toLowerCase().trim()
    if (!q) return []

    const rows = await db.noteMetadata.where('userId').equals(userId).toArray()
    const results: SearchResult[] = []

    for (const row of rows) {
      const titleMatch = row.title.toLowerCase().includes(q)
      const tagMatch = row.tags.some(t => t.toLowerCase().includes(q))
      const excerpt = row.bodyExcerpt ?? ''
      const bodyMatch = excerpt.toLowerCase().includes(q)

      if (!titleMatch && !tagMatch && !bodyMatch) continue

      const matchedIn: SearchResult['matchedIn'] = titleMatch ? 'title' : tagMatch ? 'tag' : 'body'

      let snippet: string | undefined
      if (bodyMatch) {
        const idx = excerpt.toLowerCase().indexOf(q)
        const start = Math.max(0, idx - 40)
        const end = Math.min(excerpt.length, idx + q.length + 60)
        snippet = (start > 0 ? '…' : '') + excerpt.slice(start, end) + (end < excerpt.length ? '…' : '')
      }

      results.push({ filePath: row.filePath, title: row.title, snippet, matchedIn })
    }

    const rank = (r: SearchResult) => r.matchedIn === 'title' ? 3 : r.matchedIn === 'tag' ? 2 : 1
    return results.sort((a, b) => rank(b) - rank(a))
  }
}
