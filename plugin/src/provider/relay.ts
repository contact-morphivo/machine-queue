import { httpStatus, second } from '../constants.ts'
import { lang, t } from '../messages.ts'

/** The relay's peer at `address`, or the reason to show when the relay reaches another machine. */
export type Peer = { address: string; refusal: string }

const verified = (response: Response, { address }: Peer) => (response.headers.get('x-queue-peer-addresses') ?? '')
  .split(',').some(known => known.trim().toLowerCase() === address.toLowerCase())

function failure(response: Response) {
  const since = Number(response.headers.get('x-queue-offline-since'))
  if (response.status !== httpStatus.unavailable || !Number.isSafeInteger(since) || since <= 0) {
    return `HTTP ${response.status}`
  }
  return t('silentSince', new Date(since * second).toLocaleString(lang(),
    { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }))
}

/** Why a reply cannot be believed or used, or an empty text for a good one. */
export function refused(response: Response, peer?: Peer) {
  if (peer && !verified(response, peer)) return peer.refusal
  return response.ok ? '' : failure(response)
}
