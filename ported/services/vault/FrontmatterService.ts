export interface Frontmatter {
  title?: string
  created?: string
  tags?: string[]
  [key: string]: unknown
}

export interface ParsedNote {
  frontmatter: Frontmatter
  body: string
}

const FM_DELIM = '---'

export class FrontmatterService {
  static parse(content: string): ParsedNote {
    // const lines = content.split('\n')

    // Normalise \r\n and bare \r to \n before any splitting
    const normalised = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const lines = normalised.split('\n')
    
    if (lines[0].trim() !== FM_DELIM) {
      return { frontmatter: {}, body: content }
    }

    const closeIdx = lines.findIndex((l, i) => i > 0 && l.trim() === FM_DELIM)
    if (closeIdx === -1) {
      return { frontmatter: {}, body: content }
    }

    const fmLines = lines.slice(1, closeIdx)
    const body = lines.slice(closeIdx + 1).join('\n').replace(/^\n/, '')
    const frontmatter: Frontmatter = {}

    for (const line of fmLines) {
      const colonIdx = line.indexOf(':')
      if (colonIdx === -1) continue
      const key = line.slice(0, colonIdx).trim()
      const raw = line.slice(colonIdx + 1).trim()

      if (key === 'tags') {
        // Inline array: [tag1, tag2] or comma-separated
        const inner = raw.replace(/^\[/, '').replace(/\]$/, '')
        frontmatter.tags = inner
          ? inner.split(',').map(t => t.trim().replace(/^"|"$/g, '').replace(/^'|'$/g, ''))
          : []
      } else {
        frontmatter[key] = raw.replace(/^"|"$/g, '')
      }
    }

    return { frontmatter, body }
  }

  static stringify(frontmatter: Frontmatter): string {
    const lines: string[] = [FM_DELIM]
    for (const [key, val] of Object.entries(frontmatter)) {
      if (val === undefined || val === null) continue
      if (key === 'tags' && Array.isArray(val)) {
        lines.push(`tags: [${(val as string[]).join(', ')}]`)
      } else {
        lines.push(`${key}: ${String(val)}`)
      }
    }
    lines.push(FM_DELIM)
    return lines.join('\n')
  }

  static inject(content: string, newTags: string[]): string {
    if (newTags.length === 0) return content
    const { frontmatter, body } = FrontmatterService.parse(content)
    const existing = frontmatter.tags ?? []
    const merged = Array.from(new Set([...existing, ...newTags]))
    frontmatter.tags = merged
    const fm = FrontmatterService.stringify(frontmatter)
    return body ? `${fm}\n\n${body}` : fm
  }

  static ensureDefaults(content: string, defaults: { title?: string; created?: string }): string {
    const { frontmatter, body } = FrontmatterService.parse(content)
    let changed = false

    if (defaults.title && !frontmatter.title) {
      frontmatter.title = defaults.title
      changed = true
    }
    if (defaults.created && !frontmatter.created) {
      frontmatter.created = defaults.created
      changed = true
    }

    if (!changed && Object.keys(frontmatter).length > 0) return content
    if (!changed && Object.keys(frontmatter).length === 0 && !defaults.title && !defaults.created) return content

    const fm = FrontmatterService.stringify(frontmatter)
    return body ? `${fm}\n\n${body}` : fm
  }
}
