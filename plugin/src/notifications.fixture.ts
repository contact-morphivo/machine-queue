import type { OrcaWorkerApi } from 'orca/worker'
import { mockOrca } from './worker.fixture.ts'

export function desktop() {
  const instance = mockOrca()
  const messages: { title: string; body: string }[] = []
  const logs: string[] = []
  const capabilities = ['notifications:show', 'storage:own']
  const options = { stored: null as unknown, enabled: true, reject: '', delivered: true }
  const ready = Promise.withResolvers<void>()
  const api = {
    ...instance.api,
    grantedCapabilities: capabilities,
    log: (note: string) => logs.push(note),
    settings: { ...instance.api.settings, get: async () => ({ humanNotifications: options.enabled }) },
    host: { async call(name: string, data: { value: unknown; title: string; body: string }) {
      if (name === options.reject) throw Error('unavailable')
      if (name === 'storage.get') return { value: options.stored }
      if (name === 'storage.set') { options.stored = data.value; return { ok: true } }
      if (name === 'notifications.show') {
        messages.push({ title: data.title, body: data.body })
        ready.resolve()
        return { delivered: options.delivered }
      }
      if (name === 'statusBar.update') return { ok: true }
      throw Error(name)
    } }
  } as unknown as OrcaWorkerApi
  return { ...instance, api, messages, logs, capabilities, options, ready: ready.promise }
}
