import { useCallback, useEffect, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import { api, GameError } from '../lib/api'
import { ms, serverNow, syncClock } from '../lib/clock'
import type { NextQuestionResult, RoomState } from '../lib/types'

export type Conn = 'online' | 'reconnecting' | 'offline'
export interface FloatingReaction { id: number; user_id: string; emoji: string }

/**
 * Keeps a room's state in sync with the server.
 * - The server is the single source of truth: every change bumps rooms.version,
 *   Realtime (postgres_changes) pings us and we re-read get_room_state().
 * - New rounds: at rooms.next_round_at both phones call get_next_question();
 *   the server picks + records ONE round under a row lock and broadcasts it
 *   (`round_started`) with the same question and the same start/end instants.
 * - Deadlines (question release, answer timeout, reveal end) are scheduled on
 *   the server-synchronised clock; at each deadline we call tick() and the
 *   server decides — clients can't skip or stretch time.
 * - Reconnection: channel re-subscribe, browser online/visibility events and a
 *   heartbeat all trigger a fresh read, so a dropped player resumes instantly.
 */
export function useRoom(roomId: string | null, uid: string | null) {
  const [state, setState] = useState<RoomState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [conn, setConn] = useState<Conn>(navigator.onLine ? 'online' : 'offline')
  const [online, setOnline] = useState<Set<string>>(new Set())
  const [typing, setTyping] = useState<Record<string, number>>({})
  const [reactions, setReactions] = useState<FloatingReaction[]>([])

  const stateRef = useRef<RoomState | null>(null)
  const inflight = useRef(false)
  const again = useRef(false)
  const chRef = useRef<RealtimeChannel | null>(null)
  const lastTypingSent = useRef(0)

  const refresh = useCallback(async () => {
    if (!roomId) return
    if (inflight.current) { again.current = true; return }
    inflight.current = true
    try {
      do {
        again.current = false
        const s = await api.getRoomState(roomId)
        stateRef.current = s
        setState(s)
        setError(null)
      } while (again.current)
    } catch (e) {
      const code = e instanceof GameError ? e.code : 'unknown'
      if (code === 'not_member') setError('not_member')
      else if (code === 'offline') setConn('offline')
    } finally {
      inflight.current = false
    }
  }, [roomId])

  const poke = useCallback(() => {
    void chRef.current?.send({ type: 'broadcast', event: 'poke', payload: {} })
  }, [])

  /** adopt a round that the server just started (broadcast or RPC result) without waiting for a re-read */
  const adoptRound = useCallback((res: Pick<NextQuestionResult, 'round'>) => {
    const s = stateRef.current
    const r = res.round
    if (!s || !r || s.room.status !== 'playing') return
    if (r.number < s.room.current_round || (s.round?.id === r.id)) return
    const next: RoomState = {
      ...s,
      room: { ...s.room, current_round: r.number, next_round_at: null, next_is_tiebreaker: false },
      round: { ...r, answers: [] },
    }
    stateRef.current = next
    setState(next)
  }, [])

  const nextQuestion = useCallback(async () => {
    if (!roomId) return
    try {
      const res = await api.getNextQuestion(roomId)
      if (res.round) adoptRound(res)
    } catch { /* heartbeat retries */ }
    await refresh()
  }, [roomId, adoptRound, refresh])

  const tick = useCallback(async () => {
    if (!roomId) return
    try { await api.tick(roomId) } catch { /* next heartbeat retries */ }
    await refresh()
  }, [roomId, refresh])

  /** run a mutation, then sync both screens */
  const act = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    const res = await fn()
    poke()
    await refresh()
    return res
  }, [poke, refresh])

  // ── realtime channel: db changes + presence + typing + reactions ──
  useEffect(() => {
    if (!roomId || !uid) return
    const ch = supabase.channel(`room:${roomId}`, {
      config: { presence: { key: uid }, broadcast: { self: false } },
    })
    ch.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rooms', filter: `id=eq.${roomId}` }, () => void refresh())
      .on('broadcast', { event: 'poke' }, () => void refresh())
      // the server's own broadcast: identical question + timestamps for both players
      .on('broadcast', { event: 'round_started' }, ({ payload }) => { adoptRound(payload as NextQuestionResult); void refresh() })
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        setTyping((t) => ({ ...t, [payload.user_id]: payload.typing ? Date.now() + 3500 : 0 }))
      })
      .on('broadcast', { event: 'react' }, ({ payload }) => {
        const r = { id: Date.now() + Math.random(), user_id: payload.user_id, emoji: String(payload.emoji).slice(0, 4) }
        setReactions((xs) => [...xs.slice(-12), r])
        setTimeout(() => setReactions((xs) => xs.filter((x) => x.id !== r.id)), 2600)
      })
      .on('presence', { event: 'sync' }, () => setOnline(new Set(Object.keys(ch.presenceState()))))
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          setConn('online')
          await ch.track({ at: Date.now() })
          void syncClock()
          void refresh()
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setConn(navigator.onLine ? 'reconnecting' : 'offline')
        }
      })
    chRef.current = ch
    void refresh()
    return () => {
      chRef.current = null
      void supabase.removeChannel(ch)
    }
  }, [roomId, uid, refresh, adoptRound])

  // ── network & visibility recovery ──
  useEffect(() => {
    const on = () => { setConn('reconnecting'); void syncClock(true); void refresh() }
    const off = () => setConn('offline')
    const vis = () => { if (document.visibilityState === 'visible') { void syncClock(); void refresh() } }
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    document.addEventListener('visibilitychange', vis)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
      document.removeEventListener('visibilitychange', vis)
    }
  }, [refresh])

  // when a fresh read succeeds while flagged as reconnecting → we're back
  useEffect(() => {
    if (state && conn === 'reconnecting' && navigator.onLine && chRef.current?.state === 'joined') setConn('online')
  }, [state, conn])

  // ── deadline scheduler (server clock) ──
  const round = state?.round
  const playing = state?.room.status === 'playing'
  const nextAt = state?.room.next_round_at
  const exhausted = state?.room.out_of_questions
  useEffect(() => {
    if (!playing) return
    const timers: number[] = []
    const at = (t: number, fn: () => void) => timers.push(window.setTimeout(fn, Math.max(0, t - serverNow())))
    // between rounds: ask for the next question exactly when the server allows it
    if ((!round || round.status === 'scored') && nextAt && !exhausted) at(ms(nextAt) + 30, () => void nextQuestion())
    if (!round) return () => timers.forEach(clearTimeout)
    if (!round.question) at(ms(round.starts_at) + 40, () => void refresh())
    if (round.status === 'answering') at(ms(round.ends_at) + 1150, () => void tick())
    if (round.status === 'reveal' && round.reveal_ends_at) at(ms(round.reveal_ends_at) + 120, () => void tick())
    return () => timers.forEach(clearTimeout)
  }, [playing, round?.id, round?.status, round?.reveal_ends_at, !!round?.question, nextAt, exhausted, refresh, tick, nextQuestion]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── heartbeat: catches missed events, crashed opponents, sleeping tabs ──
  useEffect(() => {
    if (!state || state.room.status === 'finished' || state.room.status === 'abandoned') return
    const id = window.setInterval(() => {
      const s = stateRef.current
      const r = s?.round
      if (s?.room.status === 'playing' && (!r || r.status === 'scored') && s.room.next_round_at && !s.room.out_of_questions
          && serverNow() > ms(s.room.next_round_at) + 1500) return void nextQuestion()
      if (s?.room.status === 'playing' && r) {
        const now = serverNow()
        const overdue =
          (r.status === 'answering' && now > ms(r.ends_at) + 2500) ||
          (r.status === 'reveal' && !!r.reveal_ends_at && now > ms(r.reveal_ends_at) + 1500)
        if (overdue) return void tick()
        if (!r.question && now > ms(r.starts_at) + 600) return void refresh()
      }
      if (chRef.current?.state !== 'joined') void refresh()
    }, 2000)
    const slow = window.setInterval(() => void refresh(), 12000)
    return () => { clearInterval(id); clearInterval(slow) }
  }, [state?.room.status, tick, refresh, nextQuestion]) // eslint-disable-line react-hooks/exhaustive-deps

  const sendTyping = useCallback((isTyping: boolean) => {
    if (!uid) return
    const now = Date.now()
    if (isTyping && now - lastTypingSent.current < 1200) return
    lastTypingSent.current = isTyping ? now : 0
    void chRef.current?.send({ type: 'broadcast', event: 'typing', payload: { user_id: uid, typing: isTyping } })
  }, [uid])

  const sendReaction = useCallback((emoji: string) => {
    if (!uid) return
    const r = { id: Date.now() + Math.random(), user_id: uid, emoji }
    setReactions((xs) => [...xs.slice(-12), r])
    setTimeout(() => setReactions((xs) => xs.filter((x) => x.id !== r.id)), 2600)
    void chRef.current?.send({ type: 'broadcast', event: 'react', payload: { user_id: uid, emoji } })
  }, [uid])

  return { state, error, conn, online, typing, reactions, refresh, act, tick, nextQuestion, sendTyping, sendReaction }
}

export type RoomHook = ReturnType<typeof useRoom>

/** re-render on an interval, returning the server-synchronised time */
export function useServerNow(intervalMs = 100, active = true) {
  const [now, setNow] = useState(serverNow)
  useEffect(() => {
    if (!active) return
    const id = window.setInterval(() => setNow(serverNow()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs, active])
  return now
}
