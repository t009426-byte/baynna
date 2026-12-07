// Server-synchronised clock: every timer in the game is computed from the
// database clock, never from the device clock (prevents tampering & drift).
import { api } from './api'

let offset = 0 // serverTime - localTime (ms)
let bestRtt = Infinity
let lastSync = 0

export function serverNow(): number {
  return Date.now() + offset
}

async function sample() {
  const t0 = performance.now()
  const localStart = Date.now()
  const iso = await api.serverNow()
  const rtt = performance.now() - t0
  const server = Date.parse(iso)
  return { rtt, off: server - (localStart + rtt / 2) }
}

export async function syncClock(force = false) {
  if (!force && Date.now() - lastSync < 30_000 && bestRtt < Infinity) return
  try {
    const results = []
    for (let i = 0; i < 4; i++) results.push(await sample())
    results.sort((a, b) => a.rtt - b.rtt)
    // the lowest-latency sample is the most accurate one
    const best = results[0]
    if (force || best.rtt <= bestRtt * 1.6 || Date.now() - lastSync > 120_000) {
      offset = best.off
      bestRtt = best.rtt
    }
    lastSync = Date.now()
  } catch {
    /* offline — keep last offset */
  }
}

export const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0)
