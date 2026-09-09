import React, { useEffect, useRef } from 'react'
import {
  EditorView,
  Decoration,
  DecorationSet,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
  keymap,
} from '@codemirror/view'
import { EditorState, Extension, Facet, Range, StateEffect } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { syntaxHighlighting, HighlightStyle, LanguageDescription } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { json } from '@codemirror/lang-json'
import { rust } from '@codemirror/lang-rust'
import { cpp } from '@codemirror/lang-cpp'
import { java } from '@codemirror/lang-java'
import type { SyntaxNodeRef, SyntaxNode } from '@lezer/common'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { search, searchKeymap } from '@codemirror/search'
import { markdownTables, TableTheme } from 'codemirror-markdown-tables'
// import katex from 'katex'
// import 'katex/dist/katex.min.css'

// Marks a transaction as an allowed programmatic doc change in view mode.
// EditorState.readOnly.of(true) blocks ALL view.dispatch() doc changes, so we
// use a custom transactionFilter instead and annotate our own dispatches with this.
const programmaticEdit = StateEffect.define<null>()

// Tracks whether the editor is in view-only mode, for decoration purposes.
// We can't read EditorState.readOnly here because we deliberately don't set it
// (it would block the programmatic edits used for checkbox toggling / content sync).
const viewOnlyMode = Facet.define<boolean, boolean>({
  combine: values => values.length > 0 ? values[values.length - 1] : false,
})

// ─── SVG strings for copy button ─────────────────────────────────────────────

const COPY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="13" height="13" x="9" y="9" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`
const CHECK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`

// ─── Widgets ──────────────────────────────────────────────────────────────────

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string) { super() }

  toDOM(): HTMLElement {
    const wrap = document.createElement('span')
    wrap.style.display = 'block'
    const img = document.createElement('img')
    img.alt = this.alt
    img.style.cssText = 'max-width:100%;max-height:420px;display:block;margin:6px 0;border-radius:6px;'
    img.onerror = () => {
      img.style.display = 'none'
      const ph = document.createElement('span')
      ph.textContent = `🖼 ${this.alt || this.src}`
      ph.style.cssText = 'color:var(--text-muted);font-style:italic;opacity:0.6;'
      wrap.appendChild(ph)
    }
    img.src = this.src
    wrap.appendChild(img)
    return wrap
  }

  eq(other: WidgetType): boolean {
    return other instanceof ImageWidget && other.src === this.src && other.alt === this.alt
  }
}

class HrWidget extends WidgetType {
  toDOM(): HTMLElement {
    const el = document.createElement('div')
    el.setAttribute('aria-hidden', 'true')
    el.style.cssText = 'border-top:1px solid var(--border-default);margin:8px 0;opacity:0.35;'
    return el
  }
  eq(): boolean { return true }
}

class EmptyWidget extends WidgetType {
  toDOM(): HTMLElement { return document.createElement('span') }
  eq(): boolean { return true }
}

// ── Math widgets (disabled — re-enable with mathPreview in makeExtensions) ──────
// class InlineMathWidget extends WidgetType { ... }
// class BlockMathWidget extends WidgetType { ... }

class BulletWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.setAttribute('aria-hidden', 'true')
    span.textContent = '• '
    span.style.cssText = 'color:var(--text-muted);'
    return span
  }
  eq(other: WidgetType): boolean { return other instanceof BulletWidget }
}

class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean) { super() }

  toDOM(): HTMLElement {
    const box = document.createElement('span')
    box.setAttribute('aria-hidden', 'true')
    box.setAttribute('data-task', '1')
    box.style.cssText = [
      'display:inline-flex;align-items:center;justify-content:center;',
      'width:13px;height:13px;flex-shrink:0;',
      'border-radius:2px;',
      'margin-right:6px;vertical-align:middle;',
      'cursor:pointer;transition:background 0.1s,border-color 0.1s;',
      this.checked
        ? 'background:var(--accent-primary);border:1.5px solid var(--accent-primary);'
        : 'background:transparent;border:1.5px solid var(--border-default);',
    ].join('')
    if (this.checked) {
      box.innerHTML = '<svg width="9" height="9" viewBox="0 0 9 9" fill="none" style="pointer-events:none"><polyline points="1.5,4.5 3.5,6.5 7.5,2" stroke="white" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    }
    return box
  }

  eq(other: WidgetType): boolean {
    return other instanceof TaskWidget && other.checked === this.checked
  }
}

class CopyButtonWidget extends WidgetType {
  constructor(readonly code: string) { super() }

  toDOM(): HTMLElement {
    const btn = document.createElement('button')
    btn.setAttribute('aria-label', 'Copy code')
    btn.innerHTML = COPY_SVG
    btn.style.cssText = [
      'position:absolute;right:6px;top:50%;transform:translateY(-50%);',
      'display:inline-flex;align-items:center;justify-content:center;',
      'width:24px;height:24px;',
      'border:1px solid var(--border-default);',
      'border-radius:5px;',
      'background:var(--bg-base);',
      'color:var(--text-muted);',
      'cursor:pointer;',
      'opacity:0.6;',
      'transition:opacity 0.15s;',
      'padding:0;',
    ].join('')
    btn.onmouseenter = () => { btn.style.opacity = '1' }
    btn.onmouseleave = () => { btn.style.opacity = '0.6' }
    btn.onclick = (e) => {
      e.preventDefault()
      e.stopPropagation()
      navigator.clipboard.writeText(this.code).catch(() => {})
      btn.innerHTML = CHECK_SVG
      btn.style.color = 'var(--accent-success)'
      setTimeout(() => {
        btn.innerHTML = COPY_SVG
        btn.style.color = 'var(--text-muted)'
      }, 1500)
    }
    return btn
  }

  eq(other: WidgetType): boolean {
    return other instanceof CopyButtonWidget && other.code === this.code
  }

  // true = CodeMirror ignores clicks on this widget (we handle them ourselves)
  ignoreEvent(): boolean { return true }
}

class HRWidget extends WidgetType {
  toDOM(): HTMLElement {
    const hr = document.createElement('hr')
    hr.style.cssText = 'border:none;border-top:1px solid var(--border-default);margin:10px 0;display:block;'
    return hr
  }
  eq(): boolean { return true }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function cursorLine(state: EditorState) {
  return state.doc.lineAt(state.selection.main.head)
}

function onCursorLine(from: number, to: number, state: EditorState): boolean {
  const cl = cursorLine(state)
  return from <= cl.to && to >= cl.from
}

// Walk up the ancestor chain until a node with the given name is found
function findAncestor(node: SyntaxNode, name: string): SyntaxNode | null {
  let cur: SyntaxNode | null = node.parent
  while (cur) {
    if (cur.name === name) return cur
    cur = cur.parent
  }
  return null
}

// ─── Live-preview decorations ─────────────────────────────────────────────────

function buildDecorations(view: EditorView): DecorationSet {
  const { state } = view
  const isReadOnly = state.facet(viewOnlyMode)
  const decos: Range<Decoration>[] = []

  for (const { from: vFrom, to: vTo } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from: vFrom,
      to:   vTo,
      enter(node: SyntaxNodeRef) {
        // In read-only (view) mode never reveal raw syntax on the active line.
        const onCursor = !isReadOnly && onCursorLine(node.from, node.to, state)

        // ── ATX Headings ──────────────────────────────────────────────────────
        if (/^ATXHeading[1-6]$/.test(node.name)) {
          const level = node.name[10]
          const line  = state.doc.lineAt(node.from)
          decos.push(Decoration.line({ class: `cm-asc-h${level}` }).range(line.from))
          // Don't return false — let iterate() descend so bold/italic inside
          // headings are handled by their own cases below.
        }

        // ── Header mark (## prefix) ────────────────────────────────────────────
        if (node.name === 'HeaderMark') {
          decos.push(Decoration.mark({ class: 'cm-asc-hmark' }).range(node.from, node.to))
        }

        // ── Fenced code block ─────────────────────────────────────────────────
        if (node.name === 'FencedCode') {
          const startLineNum = state.doc.lineAt(node.from).number
          const endLineNum   = state.doc.lineAt(node.to).number
          const firstLine    = state.doc.line(startLineNum)

          // First line: regular code block + header (position:relative for copy btn)
          decos.push(Decoration.line({ class: 'cm-asc-codeblock' }).range(firstLine.from))
          decos.push(Decoration.line({ class: 'cm-asc-codeblock-head' }).range(firstLine.from))

          for (let ln = startLineNum + 1; ln <= endLineNum; ln++) {
            const l = state.doc.line(ln)
            decos.push(Decoration.line({ class: 'cm-asc-codeblock' }).range(l.from))
          }

          // Dim language tag
          const cur = node.node.cursor()
          if (cur.firstChild()) {
            do {
              if (cur.name === 'CodeInfo') {
                decos.push(Decoration.mark({ class: 'cm-asc-code-lang' }).range(cur.from, cur.to))
              }
            } while (cur.nextSibling())
          }

          // Extract raw code text (strip opening and closing fence lines)
          const fullText = state.doc.sliceString(node.from, node.to)
          const rawLines = fullText.split('\n')
          const codeText = rawLines.slice(1, rawLines.length - 1).join('\n')

          // Copy icon button — absolutely positioned within the first line
          decos.push(
            Decoration.widget({ widget: new CopyButtonWidget(codeText), side: 1 })
              .range(firstLine.to)
          )
          return false
        }

        // ── Horizontal rule ────────────────────────────────────────────────────
        if (node.name === 'HorizontalRule' && !onCursor) {
          decos.push(
            Decoration.replace({ widget: new HrWidget() }).range(node.from, node.to)
          )
          return false
        }

        // ── List item indentation by nesting depth ────────────────────────────
        if (node.name === 'ListItem') {
          let depth = 0
          let anc: SyntaxNode | null = node.node.parent
          while (anc) {
            if (anc.name === 'BulletList' || anc.name === 'OrderedList') depth++
            anc = anc.parent
          }
          const startLine = state.doc.lineAt(node.from).number
          const endLine = state.doc.lineAt(node.to).number
          for (let ln = startLine; ln <= endLine; ln++) {
            decos.push(Decoration.line({ class: `cm-asc-li-d${Math.min(Math.max(depth, 1), 5)}` })
              .range(state.doc.line(ln).from))
          }
        }

        // ── Unordered list bullet (*, -, +) ───────────────────────────────────
        if (node.name === 'ListMark' && !onCursor) {
          const markText = state.doc.sliceString(node.from, node.to).trim()
          if (markText !== '*' && markText !== '-' && markText !== '+') return

          // Text-based check: skip task list items ("- [ ]" or "- [x]")
          const afterMark = state.doc.sliceString(node.to, node.to + 4)
          if (/^ \[[ xX]\]/.test(afterMark)) return

          // Replace "- " / "* " with bullet glyph
          const space = state.doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0
          decos.push(
            Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to + space)
          )
        }

        // ── Task list item — replace "- [ ] " with checkbox icon ───────────────
        if (node.name === 'TaskMarker' && !onCursor) {
          const raw     = state.doc.sliceString(node.from, node.to)
          const checked = /x/i.test(raw)

          // Walk up ancestor chain to the ListItem, then find its ListMark
          let replaceFrom = node.from
          const listItem = findAncestor(node.node, 'ListItem')
          if (listItem) {
            let child: SyntaxNode | null = listItem.firstChild
            while (child) {
              if (child.name === 'ListMark') { replaceFrom = child.from; break }
              child = child.nextSibling
            }
          }

          decos.push(
            Decoration.replace({ widget: new TaskWidget(checked) })
              .range(replaceFrom, node.to + 1)
          )
          return false
        }

        // ── Image ──────────────────────────────────────────────────────────────
        if (node.name === 'Image' && !onCursor) {
          let url = '', alt = ''
          const cur = node.node.cursor()
          if (cur.firstChild()) {
            do {
              if (cur.name === 'URL')       url = state.doc.sliceString(cur.from, cur.to)
              if (cur.name === 'LinkLabel') alt = state.doc.sliceString(cur.from, cur.to)
            } while (cur.nextSibling())
          }
          if (url) {
            decos.push(
              Decoration.replace({ widget: new ImageWidget(url, alt) })
                .range(node.from, node.to)
            )
          }
          return false
        }

        // ── Horizontal rule ───────────────────────────────────────────────────
        if (node.name === 'HorizontalRule' && !onCursor) {
          decos.push(Decoration.replace({ widget: new HRWidget() }).range(node.from, node.to))
          return false
        }

        // ── Bold ──────────────────────────────────────────────────────────────
        if (node.name === 'StrongEmphasis') {
          if (!onCursor) {
            decos.push(Decoration.mark({ class: 'cm-asc-bold' }).range(node.from, node.to))
            const cur = node.node.cursor()
            if (cur.firstChild()) {
              do {
                if (cur.name === 'EmphasisMark') {
                  decos.push(Decoration.mark({ class: 'cm-asc-hide' }).range(cur.from, cur.to))
                }
              } while (cur.nextSibling())
            }
          }
          return false
        }

        // ── Italic ────────────────────────────────────────────────────────────
        if (node.name === 'Emphasis') {
          if (!onCursor) {
            decos.push(Decoration.mark({ class: 'cm-asc-italic' }).range(node.from, node.to))
            const cur = node.node.cursor()
            if (cur.firstChild()) {
              do {
                if (cur.name === 'EmphasisMark') {
                  decos.push(Decoration.mark({ class: 'cm-asc-hide' }).range(cur.from, cur.to))
                }
              } while (cur.nextSibling())
            }
          }
          return false
        }

        // ── Strikethrough ────────────────────────────────────────────────────
        if (node.name === 'Strikethrough') {
          if (!onCursor) {
            decos.push(Decoration.mark({ class: 'cm-asc-strike' }).range(node.from, node.to))
            const cur = node.node.cursor()
            if (cur.firstChild()) {
              do {
                if (cur.name === 'StrikethroughMark') {
                  decos.push(Decoration.mark({ class: 'cm-asc-hide' }).range(cur.from, cur.to))
                }
              } while (cur.nextSibling())
            }
          }
          return false
        }

        // ── Inline code ───────────────────────────────────────────────────────
        if (node.name === 'InlineCode') {
          if (!onCursor) {
            decos.push(Decoration.mark({ class: 'cm-asc-code-inline' }).range(node.from, node.to))
            const cur = node.node.cursor()
            if (cur.firstChild()) {
              do {
                if (cur.name === 'CodeMark') {
                  decos.push(Decoration.mark({ class: 'cm-asc-hide' }).range(cur.from, cur.to))
                }
              } while (cur.nextSibling())
            }
          } else {
            decos.push(Decoration.mark({ class: 'cm-asc-code-inline-raw' }).range(node.from, node.to))
          }
          return false
        }

        // ── Link — color whole span, hide [ ]( URL ) syntax ──────────────────
        if (node.name === 'Link') {
          if (!onCursor) {
            decos.push(Decoration.mark({ class: 'cm-asc-link' }).range(node.from, node.to))
            const cur = node.node.cursor()
            if (cur.firstChild()) {
              do {
                if (cur.name === 'LinkMark' || cur.name === 'URL' || cur.name === 'LinkTitle') {
                  decos.push(Decoration.mark({ class: 'cm-asc-hide' }).range(cur.from, cur.to))
                }
              } while (cur.nextSibling())
            }
          }
          return false
        }

        // ── Autolink ──────────────────────────────────────────────────────────
        if (node.name === 'Autolink') {
          if (!onCursor) {
            decos.push(Decoration.mark({ class: 'cm-asc-link' }).range(node.from, node.to))
          }
          return false
        }

        // ── Blockquote ────────────────────────────────────────────────────────
        if (node.name === 'Blockquote') {
          // Count ancestor Blockquote nodes to determine nesting depth
          let depth = 1
          let anc: SyntaxNode | null = node.node.parent
          while (anc) {
            if (anc.name === 'Blockquote') depth++
            anc = anc.parent
          }

          const startLine = state.doc.lineAt(node.from).number
          const endLine   = state.doc.lineAt(node.to).number
          for (let ln = startLine; ln <= endLine; ln++) {
            const l = state.doc.line(ln)
            decos.push(Decoration.line({ class: 'cm-asc-blockquote' }).range(l.from))
            if (depth >= 2) {
              // Depth class defined after cm-asc-blockquote in theme, so its
              // paddingLeft wins via CSS cascade (same specificity, later rule).
              decos.push(Decoration.line({ class: `cm-asc-bq-d${Math.min(depth, 5)}` }).range(l.from))
            }
          }
          // Don't return false — let QuoteMark children get their decoration
        }

        if (node.name === 'QuoteMark') {
          if (onCursor) {
            decos.push(Decoration.mark({ class: 'cm-asc-qmark' }).range(node.from, node.to))
          } else {
            // Hide "> " (include trailing space when present)
            const afterMark = state.doc.sliceString(node.to, node.to + 1)
            const end = afterMark === ' ' ? node.to + 1 : node.to
            decos.push(Decoration.replace({ widget: new EmptyWidget() }).range(node.from, end))
          }
        }

        // ── GFM Tables ────────────────────────────────────────────────────────
        if (node.name === 'TableHeader') {
          const startLine = state.doc.lineAt(node.from).number
          const endLine   = state.doc.lineAt(node.to).number
          for (let ln = startLine; ln <= endLine; ln++) {
            const l = state.doc.line(ln)
            decos.push(Decoration.line({ class: 'cm-asc-table-header' }).range(l.from))
          }
        }

        if (node.name === 'TableRow') {
          const startLine = state.doc.lineAt(node.from).number
          const endLine   = state.doc.lineAt(node.to).number
          for (let ln = startLine; ln <= endLine; ln++) {
            const l = state.doc.line(ln)
            decos.push(Decoration.line({ class: 'cm-asc-table-row' }).range(l.from))
          }
        }

        if (node.name === 'TableSeparator') {
          decos.push(Decoration.mark({ class: 'cm-asc-table-sep' }).range(node.from, node.to))
        }
      },
    })
  }

  return Decoration.set(decos, true)
}

class LivePreviewPlugin {
  decorations: DecorationSet
  constructor(view: EditorView) { this.decorations = buildDecorations(view) }
  update(u: ViewUpdate) {
    if (u.docChanged || u.viewportChanged || u.selectionSet) {
      this.decorations = buildDecorations(u.view)
    }
  }
}

const livePreview = ViewPlugin.fromClass(LivePreviewPlugin, {
  decorations: (v: LivePreviewPlugin) => v.decorations,
})

// ─── Math plugin (disabled — re-enable when performance issues are resolved) ──────
// KaTeX + mathPreview ViewPlugin code removed. Re-add from git history when ready.

// ─── Theme ────────────────────────────────────────────────────────────────────

const ascendTheme = EditorView.theme(
  {
    '&': {
      height:     '100%',
      flex:       '1',
      background: 'transparent',
      color:      'var(--text-primary)',
    },
    '.cm-scroller': {
      fontFamily:    'var(--font-sans)',
      fontSize:      '14px',
      lineHeight:    '1.7',
      padding:       '28px 48px',
      overflowY:     'auto',
      scrollbarWidth:'thin',
      scrollbarColor:'var(--border-default) transparent',
    },
    '.cm-content': {
      padding:    '0',
      caretColor: 'var(--text-primary)',
    },
    '.cm-line': { padding: '1px 0' },
    '&.cm-focused': { outline: 'none' },
    '.cm-cursor': { borderLeftColor: 'var(--text-primary)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
      background: 'color-mix(in oklch, var(--accent-primary) 22%, transparent)',
    },

    // ── Headings ──────────────────────────────────────────────────────────────
    '.cm-asc-h1': { fontSize: '1.65em', fontWeight: '700', color: 'var(--accent-primary)',  lineHeight: '1.45', paddingTop: '6px', paddingBottom: '4px' },
    '.cm-asc-h2': { fontSize: '1.35em', fontWeight: '700', color: 'var(--text-primary)',    lineHeight: '1.45', paddingTop: '4px', paddingBottom: '2px' },
    '.cm-asc-h3': { fontSize: '1.15em', fontWeight: '600', color: 'var(--text-primary)',    lineHeight: '1.4'  },
    '.cm-asc-h4': { fontSize: '1.05em', fontWeight: '600', color: 'var(--text-secondary)',  lineHeight: '1.4'  },
    '.cm-asc-h5': { fontSize: '1em',    fontWeight: '500', color: 'var(--text-secondary)'  },
    '.cm-asc-h6': { fontSize: '1em',    fontWeight: '500', color: 'var(--text-muted)'      },
    '.cm-asc-hmark': {
      color:      'var(--text-muted)',
      opacity:    '0.4',
      fontSize:   '0.65em',
      fontFamily: 'var(--font-mono)',
      marginRight:'4px',
    },

    // ── Inline formatting ──────────────────────────────────────────────────────
    '.cm-asc-bold':   { fontWeight: '700' },
    '.cm-asc-italic': { fontStyle: 'italic', color: 'var(--text-secondary)' },
    '.cm-asc-strike': { textDecoration: 'line-through', opacity: '0.5' },
    '.cm-asc-hide':   { fontSize: '0', lineHeight: '0' },

    // ── Inline code ───────────────────────────────────────────────────────────
    '.cm-asc-code-inline': {
      background:   'var(--bg-elevated)',
      borderRadius: '3px',
      padding:      '1px 5px',
      fontFamily:   'var(--font-mono)',
      fontSize:     '0.88em',
    },
    '.cm-asc-code-inline-raw': {
      color:      'var(--accent-primary)',
      fontFamily: 'var(--font-mono)',
      opacity:    '0.85',
    },

    // ── Links ─────────────────────────────────────────────────────────────────
    '.cm-asc-link': {
      color:               'var(--accent-primary)',
      textDecoration:      'underline',
      textUnderlineOffset: '2px',
      cursor:              'pointer',
    },

    // ── Fenced code block ─────────────────────────────────────────────────────
    '.cm-asc-codeblock': {
      background:  'var(--code-bg)',
      fontFamily:  'var(--font-mono)',
      fontSize:    '0.88em',
      borderLeft:  '2px solid color-mix(in oklch, var(--accent-primary) 38%, transparent)',
      paddingLeft: '12px !important',
    },
    // First line of code block: position:relative anchors the copy button
    '.cm-asc-codeblock-head': {
      position: 'relative',
    },
    '.cm-asc-code-lang': {
      color:   'var(--text-muted)',
      opacity: '0.5',
    },

    // ── List item indentation ─────────────────────────────────────────────────
    '.cm-asc-li-d1': { paddingLeft: '22px !important' },
    '.cm-asc-li-d2': { paddingLeft: '44px !important' },
    '.cm-asc-li-d3': { paddingLeft: '66px !important' },
    '.cm-asc-li-d4': { paddingLeft: '88px !important' },
    '.cm-asc-li-d5': { paddingLeft: '110px !important' },

    // ── Blockquote ────────────────────────────────────────────────────────────
    '.cm-asc-blockquote': {
      background:   'color-mix(in oklch, var(--accent-primary) 5%, transparent)',
      boxShadow:    'inset 3px 0 0 color-mix(in oklch, var(--accent-primary) 55%, transparent)',
      paddingLeft:  '24px !important',
      paddingTop:   '1px',
      paddingBottom:'1px',
      color:        'var(--text-secondary)',
      fontStyle:    'italic',
    },
    // Depth-specific padding — each level adds 24px
    '.cm-asc-bq-d2': { paddingLeft: '48px !important' },
    '.cm-asc-bq-d3': { paddingLeft: '72px !important' },
    '.cm-asc-bq-d4': { paddingLeft: '96px !important' },
    '.cm-asc-bq-d5': { paddingLeft: '120px !important' },

    '.cm-asc-qmark': {
      color:      'var(--accent-primary)',
      opacity:    '0.3',
      fontSize:   '0.8em',
      fontFamily: 'var(--font-mono)',
    },

    // ── Tables ────────────────────────────────────────────────────────────────
    '.cm-asc-table-header': {
      fontWeight:   '600',
      borderBottom: '1px solid var(--border-default)',
      paddingBottom:'2px',
    },
    '.cm-asc-table-row': {
      borderBottom: '1px solid color-mix(in oklch, var(--border-default) 45%, transparent)',
    },
    '.cm-asc-table-sep': {
      color:   'var(--text-muted)',
      opacity: '0.45',
    },


    // ── Search panel ─────────────────────────────────────────────────────────
    '.cm-search': {
      background:  'var(--bg-surface)',
      borderTop:   '1px solid var(--border-subtle)',
      padding:     '6px 10px',
      display:     'flex',
      gap:         '6px',
      flexWrap:    'wrap',
      alignItems:  'center',
      fontSize:    '12px',
      fontFamily:  'var(--font-sans)',
    },
    '.cm-search input': {
      background:   'var(--bg-elevated)',
      border:       '1px solid var(--border-default)',
      borderRadius: '4px',
      color:        'var(--text-primary)',
      padding:      '3px 8px',
      fontSize:     '12px',
      fontFamily:   'var(--font-sans)',
      outline:      'none',
    },
    '.cm-search input:focus': {
      borderColor: 'var(--accent-primary)',
    },
    '.cm-search button': {
      background:   'var(--bg-elevated)',
      border:       '1px solid var(--border-default)',
      borderRadius: '4px',
      color:        'var(--text-secondary)',
      padding:      '3px 8px',
      fontSize:     '11px',
      cursor:       'pointer',
      fontFamily:   'var(--font-sans)',
    },
    '.cm-search button:hover': {
      background:  'var(--bg-surface)',
      borderColor: 'var(--accent-primary)',
      color:       'var(--text-primary)',
    },
    '.cm-search button[name="close"]': {
      fontSize: '17px !important', lineHeight: '1 !important',
      padding: '1px 10px !important', fontWeight: '400 !important',
    },
    '.cm-search label': { color: 'var(--text-muted)', fontSize: '11px', userSelect: 'none' },
    '.cm-searchMatch': {
      background: 'color-mix(in oklch, var(--accent-gold) 35%, transparent)',
      borderRadius: '2px',
    },
    '.cm-searchMatch-selected': {
      background: 'color-mix(in oklch, var(--accent-primary) 45%, transparent)',
    },
  },
)

// ─── Table theme ─────────────────────────────────────────────────────────────

const _tblOverrides = {
  '--tbl-theme-row-background': 'var(--bg-surface)',
  '--tbl-theme-header-row-background': 'var(--bg-elevated)',
  '--tbl-theme-even-row-background': 'var(--bg-surface)',
  '--tbl-theme-odd-row-background': 'var(--bg-surface)',
  '--tbl-theme-border-color': 'var(--border-default)',
  '--tbl-theme-border-hover-color': 'var(--accent-primary)',
  '--tbl-theme-border-active-color': 'var(--accent-primary)',
  '--tbl-theme-outline-color': 'var(--accent-primary)',
  '--tbl-theme-text-color': 'var(--text-primary)',
  '--tbl-theme-menu-border-color': 'var(--border-default)',
  '--tbl-theme-menu-background': 'var(--bg-elevated)',
  '--tbl-theme-menu-hover-background': 'var(--bg-surface)',
  '--tbl-theme-menu-text-color': 'var(--text-primary)',
  '--tbl-theme-menu-hover-text-color': 'var(--text-primary)',
}

const ascendTableTheme = TableTheme.light.with(_tblOverrides)

// ─── Syntax highlight style — Dracula-inspired dark / GitHub-light ───────────
// Uses CSS vars from tokens.css so it adapts when the theme switches.
// Note: defaultHighlightStyle generates its own scoped class names (.ͼN),
// not the .tok-* classes — so theme overrides in ascendTheme don't match it.
// HighlightStyle.define() + tags is the correct hook into the lezer token system.

const codeHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.definitionKeyword, tags.moduleKeyword,
          tags.controlKeyword, tags.operatorKeyword],
    color: 'var(--code-keyword)', fontWeight: '600' },
  { tag: [tags.string, tags.docString, tags.regexp],
    color: 'var(--code-string)' },
  { tag: tags.special(tags.string),
    color: 'var(--code-string)', fontStyle: 'italic' },
  { tag: [tags.number, tags.integer, tags.float],
    color: 'var(--code-number)' },
  { tag: [tags.bool, tags.null, tags.atom],
    color: 'var(--code-number)', fontWeight: '600' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    color: 'var(--code-comment)', fontStyle: 'italic' },
  { tag: tags.operator,
    color: 'var(--code-operator)' },
  { tag: [tags.typeName, tags.namespace],
    color: 'var(--code-type)', fontStyle: 'italic' },
  { tag: tags.className,
    color: 'var(--code-type)', fontWeight: '600' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.macroName],
    color: 'var(--code-function)' },
  { tag: tags.self,
    color: 'var(--code-property)', fontStyle: 'italic' },
  { tag: tags.propertyName,
    color: 'var(--code-property)' },
  { tag: tags.variableName,
    color: 'var(--text-secondary)' },
  { tag: tags.tagName,
    color: 'var(--code-tag)', fontWeight: '600' },
  { tag: tags.attributeName,
    color: 'var(--code-attr)' },
  { tag: tags.attributeValue,
    color: 'var(--code-string)' },
  { tag: tags.escape,
    color: 'var(--code-function)' },
  { tag: tags.meta,
    color: 'var(--code-comment)' },
  { tag: tags.invalid,
    color: '#ff5555', textDecoration: 'underline wavy' },
])

// ─── Code language support (for fenced code block syntax highlighting) ────────

const CODE_LANGUAGES = [
  LanguageDescription.of({ name: 'JavaScript', alias: ['js'], load: async () => javascript() }),
  LanguageDescription.of({ name: 'TypeScript', alias: ['ts'], load: async () => javascript({ typescript: true }) }),
  LanguageDescription.of({ name: 'JSX',        alias: ['jsx'],load: async () => javascript({ jsx: true }) }),
  LanguageDescription.of({ name: 'TSX',        alias: ['tsx'],load: async () => javascript({ jsx: true, typescript: true }) }),
  LanguageDescription.of({ name: 'Python',     alias: ['py'], load: async () => python() }),
  LanguageDescription.of({ name: 'CSS',                       load: async () => css() }),
  LanguageDescription.of({ name: 'HTML',                      load: async () => html() }),
  LanguageDescription.of({ name: 'JSON',                      load: async () => json() }),
  LanguageDescription.of({ name: 'Rust',       alias: ['rs'], load: async () => rust() }),
  LanguageDescription.of({ name: 'C++',        alias: ['cpp', 'c', 'cc', 'cxx'], load: async () => cpp() }),
  LanguageDescription.of({ name: 'Java',                      load: async () => java() }),
]

// ─── Extensions ───────────────────────────────────────────────────────────────

function makeExtensions(onChange: (v: string) => void, readOnly = false): Extension[] {
  return [
    viewOnlyMode.of(readOnly),
    history(),
    search({ top: false }),
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
    markdown({ base: markdownLanguage, extensions: [GFM], codeLanguages: CODE_LANGUAGES }),
    syntaxHighlighting(codeHighlight),
    EditorView.lineWrapping,
    livePreview,
    ascendTheme,
    markdownTables({ theme: ascendTableTheme }),
    EditorView.updateListener.of((update: ViewUpdate) => {
      if (update.docChanged) onChange(update.state.doc.toString())
    }),
    // Replace "--" with em dash "—", but not at line start (let "---" become a <hr>)
    EditorView.inputHandler.of((view, _from, _to, text) => {
      if (text !== '-' || readOnly) return false
      const { main } = view.state.selection
      if (!main.empty) return false
      const before = view.state.doc.sliceString(Math.max(0, main.from - 1), main.from)
      if (before !== '-') return false
      const line = view.state.doc.lineAt(main.from)
      const lineBeforeCursor = view.state.doc.sliceString(line.from, main.from)
      // If the line so far is only dashes, don't convert — user is building "---" for <hr>
      if (/^-+$/.test(lineBeforeCursor)) return false
      view.dispatch({ changes: { from: main.from - 1, to: main.from, insert: '—' } })
      return true
    }),
    ...(readOnly ? [
      // EditorState.readOnly.of(true) blocks ALL view.dispatch() doc changes, even
      // programmatic ones (checkboxes, content sync). Instead use a custom filter
      // that blocks only unannotated changes, keeping keyboard focus for Ctrl+F.
      EditorState.transactionFilter.of(tr => {
        if (!tr.docChanged) return tr
        if (tr.effects.some(e => e.is(programmaticEdit))) return tr
        return []  // drop user-driven doc changes
      }),
      EditorView.domEventHandlers({
        // Block text-mutating keys; allow navigation + Ctrl/Cmd combos (Ctrl+F etc.)
        keydown(e) {
          if (e.ctrlKey || e.metaKey || e.altKey) return false
          if (e.key.length === 1 || ['Backspace', 'Delete', 'Enter', 'Tab'].includes(e.key)) {
            e.preventDefault()
            return true
          }
          return false
        },
        paste(e) { e.preventDefault(); return true },
        drop(e)  { e.preventDefault(); return true },
        click(event, view) {
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
          if (pos == null) return false

          // ── Checkbox toggle ───────────────────────────────────────────────
          if ((event.target as Element).closest('[data-task]')) {
            const line = view.state.doc.lineAt(pos)
            let tm: SyntaxNode | null = null
            syntaxTree(view.state).iterate({
              from: line.from,
              to:   line.to,
              enter(n) { if (n.name === 'TaskMarker') { tm = n.node; return false } },
            })
            if (tm) {
              const taskMarker = tm as SyntaxNode
              const raw = view.state.doc.sliceString(taskMarker.from, taskMarker.to)
              view.dispatch({
                changes: { from: taskMarker.from, to: taskMarker.to, insert: /x/i.test(raw) ? '[ ]' : '[x]' },
                effects: programmaticEdit.of(null),
              })
              return true
            }
            return false
          }

          // ── Link / Autolink ───────────────────────────────────────────────
          let node: SyntaxNode | null = syntaxTree(view.state).resolve(pos, -1)
          while (node && node.name !== 'Link' && node.name !== 'Autolink') {
            node = node.parent
          }
          if (!node) return false
          let url: string | null = null
          if (node.name === 'Autolink') {
            url = view.state.doc.sliceString(node.from + 1, node.to - 1)
          } else {
            const cur = node.cursor()
            if (cur.firstChild()) {
              do {
                if (cur.name === 'URL') url = view.state.doc.sliceString(cur.from, cur.to)
              } while (cur.nextSibling())
            }
          }
          if (url) { window.open(url, '_blank', 'noopener,noreferrer'); return true }
          return false
        },
      }),
    ] : []),
  ]
}

// ─── React component ──────────────────────────────────────────────────────────

interface Props {
  content:      string
  onChange:     (value: string) => void
  readOnly?:    boolean
  scrollTarget?: number
}

export function NoteEditor({ content, onChange, readOnly, scrollTarget }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef      = useRef<EditorView | null>(null)
  const onChangeRef  = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    if (!containerRef.current) return
    const view = new EditorView({
      state:  EditorState.create({
        doc:        content,
        extensions: makeExtensions(v => onChangeRef.current(v), readOnly ?? false),
      }),
      parent: containerRef.current,
    })
    viewRef.current = view
    return () => { view.destroy(); viewRef.current = null }
  }, [readOnly]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const cur = view.state.doc.toString()
    if (cur === content) return
    view.dispatch({ changes: { from: 0, to: cur.length, insert: content }, effects: programmaticEdit.of(null) })
  }, [content])

  useEffect(() => {
    if (scrollTarget == null) return
    const view = viewRef.current
    if (!view) return
    const pos = Math.min(scrollTarget, view.state.doc.length)
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 24 }),
    })
  }, [scrollTarget])

  return (
    <div
      ref={containerRef}
      style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
    />
  )
}
