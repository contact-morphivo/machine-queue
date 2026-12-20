import { t } from '../messages.ts'
import type { WorkspaceSearch } from '../protocol.ts'
import { find, write } from './dom.ts'

// Keep a user-selectable name even when the embedded panel denies clipboard access.
export function workspaceLookup(doc: Document) {
  const dialog = find<HTMLDialogElement>(doc, '#workspaceLookup')
  const field = find<HTMLInputElement>(dialog, '#workspaceName')
  const copy = find<HTMLButtonElement>(dialog, '#copyWorkspace')
  let version = 0
  function select() {
    field.focus({ preventScroll: true })
    field.select()
  }
  function close() {
    if (dialog.open) dialog.close()
  }
  find(dialog, '#closeLookup').onclick = close
  field.onclick = select
  copy.onclick = async () => {
    const request = ++version
    try {
      await doc.defaultView!.navigator.clipboard.writeText(field.value)
      if (request === version) write(copy, t('copiedName'))
    } catch {
      if (request !== version || !dialog.open) return
      select()
      write(copy, t('copyKeys'))
    }
  }
  function show({ name, host }: WorkspaceSearch) {
    version++
    write(copy, t('copyName'))
    write(find(dialog, '#workspaceHost'), host)
    field.value = name
    dialog.showModal()
    select()
  }
  return { show, close }
}
