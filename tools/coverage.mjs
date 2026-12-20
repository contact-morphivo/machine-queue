// Consume the built-in Node test event stream instead of parsing a localized text report.
export default async function* coverage(events) {
  const counts = { unit: 0, component: 0, integration: 0 }
  let files = []
  for await (const event of events) {
    const { type, data } = event
    if (type === 'test:coverage') files = data.summary.files
    if (type === 'test:fail') console.error(data.name, data.details.error)
    if (type !== 'test:pass') continue
    const level = data.file?.match(/\.(unit|component|integration)\.test\./)?.[1]
    if (level && data.details.type !== 'suite') counts[level]++
  }
  yield JSON.stringify({ counts, files })
}
