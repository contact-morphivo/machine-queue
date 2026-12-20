export function find<T extends Element = HTMLElement>(root: ParentNode, selector: string) {
  const match = root.querySelector<T>(selector)
  if (!match) throw new Error('Missing panel element ' + selector)
  return match
}

// Avoid invalidating text selection, scroll and focused controls on an unchanged poll.
export function write(node: Element, value: string | number) {
  if (node.textContent !== String(value)) node.textContent = String(value)
}

export function button(root: HTMLElement, label: string, press: () => void) {
  const node = root.ownerDocument.createElement('button')
  node.type = 'button'
  node.textContent = label
  node.onclick = press
  root.append(node)
  return node
}

export function reveal(node: HTMLElement) {
  node.closest('details')?.setAttribute('open', '')
  node.focus({ preventScroll: true })
  node.scrollIntoView({ block: 'center', inline: 'nearest' })
}

export function reconcile<T>(root: HTMLElement, items: T[], key: (item: T) => string,
    create: (item: T) => HTMLElement, render: (node: HTMLElement, item: T) => void) {
  const old = new Map(Array.from(root.children, child => [(child as HTMLElement).dataset.key, child as HTMLElement]))
  items.forEach((item, index) => {
    const id = key(item)
    const node = old.get(id) ?? create(item)
    old.delete(id)
    node.dataset.key = id
    if (node !== root.children[index]) root.insertBefore(node, root.children[index] ?? null)
    render(node, item)
  })
  for (const removed of old.values()) removed.remove()
}
