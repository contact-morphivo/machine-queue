import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import type { TestContext } from 'node:test'
import { find } from './dom.ts'
import { setLanguage } from '../messages.ts'

// The test runner accepts Node built-ins. Resolve the dev-only DOM from the parent package.
const { Window }: typeof import('happy-dom') = createRequire(import.meta.url)('happy-dom')

export function panelDOM(t: TestContext) {
  setLanguage('pl')
  const view = new Window({ settings: {
    disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true
  } })
  t.after(() => view.close())
  const doc = view.document as unknown as Document
  const html = readFileSync(new URL('./panel.html', import.meta.url), 'utf8')
  doc.write(html.replace(/<link[^>]*>|<script[^>]*><\/script>/g, ''))
  return {
    doc, get: (selector: string) => find(doc, selector),
    click: (selector: string) => find<HTMLButtonElement>(doc, selector).click()
  }
}
