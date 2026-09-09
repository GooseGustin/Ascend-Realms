import { VaultService } from './VaultService'
import { FrontmatterService } from './FrontmatterService'

const DAILY_FOLDER = 'Daily Notes'

export class DailyNoteService {
  static todayFilename(): string {
    return `${new Date().toISOString().split('T')[0]}.md`
  }

  static todayPath(): string {
    return `${DAILY_FOLDER}/${DailyNoteService.todayFilename()}`
  }

  static todayTitle(): string {
    const now = new Date()
    const date = now.toISOString().split('T')[0]
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][now.getDay()]
    return `${date} ${day}`
  }

  static todayContent(): string {
    const title = DailyNoteService.todayTitle()
    const fm = FrontmatterService.stringify({
      title,
      created: new Date().toISOString(),
      tags: ['daily'],
    })
    return `${fm}\n\n# ${title}\n\n`
  }

  static async getOrCreateToday(dirHandle: FileSystemDirectoryHandle): Promise<{
    handle: FileSystemFileHandle
    content: string
    isNew: boolean
  }> {
    // Ensure the Daily Notes folder exists
    await dirHandle.getDirectoryHandle(DAILY_FOLDER, { create: true })

    const path = DailyNoteService.todayPath()

    try {
      const handle = await VaultService.getFileHandle(dirHandle, path, false)
      const file = await handle.getFile()
      const content = await file.text()
      return { handle, content, isNew: false }
    } catch {
      const content = DailyNoteService.todayContent()
      await VaultService.writeFile(dirHandle, path, content)
      const handle = await VaultService.getFileHandle(dirHandle, path, false)
      return { handle, content, isNew: true }
    }
  }
}
