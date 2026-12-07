// Realtime sync check: two independent clients subscribe to the same room channel and
// must receive the identical `round_started` payload (same question, same start/end time).
// usage: node --env-file=.env.local scripts/test-realtime-sync.mjs <room-id> [seconds]
import { createClient } from '@supabase/supabase-js'
import ws from 'ws'

const [roomId, secs = '90'] = process.argv.slice(2)
if (!roomId) { console.error('room id required'); process.exit(2) }
const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_ANON_KEY

const got = {}
const clients = ['phone-A', 'phone-B'].map((name) => {
  const sb = createClient(url, key, { auth: { persistSession: false }, realtime: { transport: ws } })
  const ch = sb.channel(`room:${roomId}`)
  ch.on('broadcast', { event: 'round_started' }, ({ payload }) => {
    got[name] = { at: Date.now(), payload }
    console.log(`${name} received round ${payload.round.number}: ${payload.round.question.content}`)
    if (Object.keys(got).length === 2) finish()
  })
  ch.subscribe((status) => console.log(`${name} channel ${status}`))
  return sb
})

function finish() {
  const [a, b] = [got['phone-A'], got['phone-B']]
  const same = JSON.stringify(a.payload.round) === JSON.stringify(b.payload.round)
  console.log(JSON.stringify({
    identical_round_payload: same,
    question_id: a.payload.round.question.id,
    starts_at: a.payload.round.starts_at,
    ends_at: a.payload.round.ends_at,
    arrival_gap_ms: Math.abs(a.at - b.at),
    lead_before_start_ms: new Date(a.payload.round.starts_at).getTime() - a.at,
  }))
  clients.forEach((c) => c.removeAllChannels())
  process.exit(same ? 0 : 1)
}
setTimeout(() => { console.log('TIMEOUT', Object.keys(got)); process.exit(3) }, Number(secs) * 1000)
