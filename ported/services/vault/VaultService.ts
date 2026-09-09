import { db } from '../db'
import type { DBVaultConfig } from '../db/schema'

export interface FileEntry {
  name: string
  path: string
  handle: FileSystemFileHandle
}

export class VaultService {
  static async requestVault(userId: string): Promise<DBVaultConfig> {
    const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' })
    const now = new Date().toISOString()
    const config: DBVaultConfig = {
      id: 'default',
      userId,
      name: dirHandle.name,
      handle: dirHandle,
      createdAt: now,
      updatedAt: now,
    }
    await db.vaultConfigs.put(config)
    return config
  }

  static async getVaultConfig(userId: string): Promise<DBVaultConfig | null> {
    const config = await db.vaultConfigs
      .where('userId').equals(userId)
      .first()
    return config ?? null
  }

  static async checkPermission(handle: FileSystemDirectoryHandle): Promise<boolean> {
    const state = await handle.queryPermission({ mode: 'readwrite' })
    if (state === 'granted') return true
    const requested = await handle.requestPermission({ mode: 'readwrite' })
    return requested === 'granted'
  }

  static async listMarkdownFiles(
    dirHandle: FileSystemDirectoryHandle,
    prefix = '',
  ): Promise<FileEntry[]> {
    const entries: FileEntry[] = []
    for await (const [name, handle] of dirHandle.entries()) {
      if (handle.kind === 'directory' && !name.startsWith('.')) {
        const subEntries = await VaultService.listMarkdownFiles(
          handle as FileSystemDirectoryHandle,
          prefix ? `${prefix}/${name}` : name,
        )
        entries.push(...subEntries)
      } else if (handle.kind === 'file' && name.endsWith('.md')) {
        entries.push({
          name,
          path: prefix ? `${prefix}/${name}` : name,
          handle: handle as FileSystemFileHandle,
        })
      }
    }
    return entries
  }

  static async readFile(
    dirHandle: FileSystemDirectoryHandle,
    path: string,
  ): Promise<string> {
    const fileHandle = await VaultService.getFileHandle(dirHandle, path)
    const file = await fileHandle.getFile()
    // return file.text()
    const raw = await file.text()
    return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  }

  static async writeFile(
    dirHandle: FileSystemDirectoryHandle,
    path: string,
    content: string,
  ): Promise<void> {
    const fileHandle = await VaultService.getFileHandle(dirHandle, path, true)
    const writable = await fileHandle.createWritable()
    await writable.write(content)
    await writable.close()
  }

  static async getFileHandle(
    dirHandle: FileSystemDirectoryHandle,
    path: string,
    create = false,
  ): Promise<FileSystemFileHandle> {
    const parts = path.split('/')
    let current: FileSystemDirectoryHandle = dirHandle
    for (let i = 0; i < parts.length - 1; i++) {
      current = await current.getDirectoryHandle(parts[i], { create })
    }
    return current.getFileHandle(parts[parts.length - 1], { create })
  }

  static async fileModifiedAt(handle: FileSystemFileHandle): Promise<string> {
    const file = await handle.getFile()
    return new Date(file.lastModified).toISOString()
  }

  static async listDirPaths(
    dirHandle: FileSystemDirectoryHandle,
    prefix = '',
  ): Promise<string[]> {
    const dirs: string[] = []
    for await (const [name, handle] of dirHandle.entries()) {
      if (handle.kind === 'directory' && !name.startsWith('.')) {
        const dirPath = prefix ? `${prefix}/${name}` : name
        dirs.push(dirPath)
        const sub = await VaultService.listDirPaths(handle as FileSystemDirectoryHandle, dirPath)
        dirs.push(...sub)
      }
    }
    return dirs
  }

  static async getDirHandle(
    root: FileSystemDirectoryHandle,
    path: string,
    create = false,
  ): Promise<FileSystemDirectoryHandle> {
    const parts = path.split('/').filter(Boolean)
    let current = root
    for (const part of parts) {
      current = await current.getDirectoryHandle(part, { create })
    }
    return current
  }

  static async createDir(
    root: FileSystemDirectoryHandle,
    path: string,
  ): Promise<void> {
    await VaultService.getDirHandle(root, path, true)
  }

  static async deleteEntry(
    root: FileSystemDirectoryHandle,
    path: string,
  ): Promise<void> {
    const parts = path.split('/')
    const name = parts[parts.length - 1]
    const parentPath = parts.slice(0, -1).join('/')
    const parent = parentPath ? await VaultService.getDirHandle(root, parentPath) : root
    await parent.removeEntry(name, { recursive: true })
  }

  static async moveFile(
    root: FileSystemDirectoryHandle,
    srcPath: string,
    destPath: string,
  ): Promise<void> {
    const content = await VaultService.readFile(root, srcPath)
    await VaultService.writeFile(root, destPath, content)
    await VaultService.deleteEntry(root, srcPath)
  }

  /**
   * Move a folder (with all its .md contents) to a new parent directory.
   * destParentPath = '' means vault root.
   * e.g. moveFolder(root, 'Projects', 'Archive') → 'Archive/Projects/...'
   */
  static async moveFolder(
    root: FileSystemDirectoryHandle,
    srcPath: string,
    destParentPath: string,
  ): Promise<void> {
    const folderName = srcPath.split('/').pop()!
    const destFolderPath = destParentPath ? `${destParentPath}/${folderName}` : folderName

    // Copy every markdown file at its relative sub-path
    const allFiles = await VaultService.listMarkdownFiles(root)
    const srcPrefix = `${srcPath}/`
    const filesInSrc = allFiles.filter(f => f.path.startsWith(srcPrefix))

    for (const file of filesInSrc) {
      const relPath = file.path.slice(srcPrefix.length)
      const content = await VaultService.readFile(root, file.path)
      await VaultService.writeFile(root, `${destFolderPath}/${relPath}`, content)
    }

    // Remove the original folder (recursive covers empty sub-dirs too)
    await VaultService.deleteEntry(root, srcPath)
  }
}
