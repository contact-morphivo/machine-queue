// Seconds, limits and provider wire values have one owner.
export const second = 1_000
export const minute = 60 * second
export const hour = 60 * minute
export const defaultWaitWarning = { enabled: true, minutes: 20 } as const
export const poll = {
  panel: 5 * second,
  background: minute / 2,
  alertAfter: 3,
  inventory: minute / 2,
  serviceRetry: 15 * second
}
// The provider can spend 15 seconds inspecting a busy host. A paired edit
// includes a full preflight read and exactly one POST, plus the CLI round trip.
const service = 17 * second
const transit = 3 * second
export const timeout = {
  cli: 5.5 * second, http: service, post: service,
  remoteRead: service + transit, remoteWrite: 2 * service + transit, forecast: second,
  panel: minute
}
// The largest CLI output or HTTP body held in memory; the service relays at most half of it from its peer.
const payloadBytes = 8 * 1024 ** 2
export const limits = {
  maxIntervalMinutes: 1_440,
  maxRamGb: 999_999,
  maxPriority: 999_999_999, maxPort: 65_535, worktrees: 10_000, cliBytes: payloadBytes, httpBytes: payloadBytes,
  forecast: 64,
  /** A challenge reply is one short JSON object. Anything larger is not the provider. */
  challengeBytes: 256, nonceBytes: 16
}
export const httpStatus = { changed: 204, invalid: 400, forbidden: 403, conflict: 409, unavailable: 503 }
export const loopback = '127.0.0.1'
export const ipv4 = 4
export const history = { minimum: 3, keep: 9, recent: 50, classes: 64, maxGap: 2 * poll.background / second,
  tolerancePercent: 20 }
export const stageLimit = 120
export const notificationLimit = 512
/** Desktop notifications shown per poll. The rest are summed up in one more. */
export const noticeBurst = 3
export const percent = 100
export const precision = 10
export const hoursPerDay = 24
