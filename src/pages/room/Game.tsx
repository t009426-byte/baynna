import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import confetti from 'canvas-confetti'
import { Avatar, Button, Chip, ConfirmSheet, Toolbar } from '../../components/ui'
import { CircularTimer } from '../../components/CircularTimer'
import { SafetyMenu } from '../../components/SafetySheets'
import { useToast } from '../../components/Toast'
import { useI18n, useErr } from '../../i18n'
import { useServerNow, type RoomHook } from '../../hooks/useRoom'
import { api } from '../../lib/api'
import { ms } from '../../lib/clock'
import { buzz, play } from '../../lib/fx'
import { answerProblem } from '../../lib/validate'
import { CATEGORY_EMOJI, QLEVEL_NUM, type AnswerState, type Category, type PlayerState, type RoomState, type RoundState } from '../../lib/types'

const REACTIONS = ['😂', '🔥', '😍', '😮', '👏', '💀', '🫶', '🙈']
const CAT_ACCENT: Record<Category, string> = {
  truth: 'from-violet-500/40 to-fuchsia-500/10',
  dare: 'from-orange-500/40 to-pink-500/10',
  meet: 'from-pink-500/40 to-rose-500/10',
  fun: 'from-amber-400/40 to-yellow-500/10',
  mind: 'from-cyan-400/40 to-blue-500/10',
  confess: 'from-rose-500/40 to-purple-500/10',
}

export function fireConfetti(big = false) {
  const colors = ['#ff3ea5', '#38d9ff', '#a855f7', '#b6ff5c', '#ffffff']
  confetti({ particleCount: big ? 160 : 70, spread: big ? 100 : 70, startVelocity: big ? 55 : 40, origin: { y: 0.65 }, colors, scalar: big ? 1.1 : 0.9 })
  if (big) setTimeout(() => confetti({ particleCount: 120, angle: 60, spread: 70, origin: { x: 0, y: 0.7 }, colors }), 250)
  if (big) setTimeout(() => confetti({ particleCount: 120, angle: 120, spread: 70, origin: { x: 1, y: 0.7 }, colors }), 400)
}

/** mirrors the server's scoring rule — fastest *accepted* answer */
function provisionalWinner(r: RoundState): string | null {
  const kind = r.question?.kind
  const valid = r.answers.filter((a) => !a.skipped && (kind === 'action' ? a.confirmed === true : a.auto_valid && !a.disputed))
  valid.sort((a, b) => (a.response_ms ?? 1e9) - (b.response_ms ?? 1e9))
  return valid[0]?.user_id ?? null
}

export default function Game({ room, state }: { room: RoomHook; state: RoomState }) {
  const { t } = useI18n()
  const errMsg = useErr()
  const toast = useToast()
  const now = useServerNow(100)
  const [leaveOpen, setLeaveOpen] = useState(false)

  const me = state.players.find((p) => p.user_id === state.me)!
  const opp = state.players.find((p) => p.user_id !== state.me)!
  // the round in play (a scored round means we're between rounds, waiting for next_round_at)
  const r = state.round && state.round.status !== 'scored' ? state.round : null
  const myAns = r?.answers.find((a) => a.user_id === me.user_id)
  const oppAns = r?.answers.find((a) => a.user_id === opp.user_id)
  const nextNum = r ? r.number : state.room.current_round + 1
  const tiebreak = r ? r.is_tiebreaker : state.room.next_is_tiebreaker
  // countdown target: the round's start if it exists, else when the server will start it (+ its 600 ms delivery buffer)
  const target = r ? ms(r.starts_at) : state.room.next_round_at ? ms(state.room.next_round_at) + 600 : null

  const phase: 'countdown' | 'answer' | 'reveal' | 'exhausted' =
    state.room.out_of_questions && !r ? 'exhausted'
      : !r || now < ms(r.starts_at) || !r.question ? 'countdown'
      : r.status === 'answering' ? 'answer' : 'reveal'

  // ── point effects when a round gets scored ──
  const lastScored = state.history[state.history.length - 1]
  const seenRound = useRef(lastScored?.number ?? 0)
  useEffect(() => {
    if (!lastScored || lastScored.number <= seenRound.current) return
    seenRound.current = lastScored.number
    if (lastScored.winner_id === me.user_id) { play('point'); buzz([40, 60, 40]); fireConfetti() }
    else if (lastScored.winner_id) { play('lose'); buzz(80) }
  }, [lastScored, me.user_id])

  // reveal sound
  const revealed = useRef<string | null>(null)
  useEffect(() => {
    if (r && phase === 'reveal' && revealed.current !== r.id) { revealed.current = r.id; play('reveal'); buzz(25) }
  }, [phase, r])

  const oppOnline = room.online.size === 0 || room.online.has(opp.user_id)
  const oppTyping = (room.typing[opp.user_id] ?? 0) > Date.now()
  const oppStatus = !oppOnline ? 'offline' : oppAns ? 'finished' : phase === 'answer' && oppTyping ? 'typing' : phase === 'answer' ? 'thinking' : null

  const leave = async () => {
    setLeaveOpen(false)
    try { await room.act(() => api.leaveRoom(state.room.id)) } catch (e) { toast(errMsg(e), 'error') }
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-xl flex-col px-4 pb-6 safe-top">
      <header className="flex items-center justify-between py-3">
        <Button size="sm" variant="ghost" onClick={() => setLeaveOpen(true)}>✕ {t('leave')}</Button>
        <div className="glass rounded-full px-3.5 py-1.5 text-sm font-semibold">
          {tiebreak ? <span className="shimmer">{t('tiebreaker')}</span> : t('round', { n: Math.min(nextNum, state.room.rounds_total), total: state.room.rounds_total })}
        </div>
        <Toolbar extra={<SafetyMenu opp={opp} roomId={state.room.id} onBlocked={leave} />} />
      </header>

      {/* scoreboard */}
      <div className="glass relative mb-4 flex items-center justify-between rounded-[24px] px-4 py-3">
        <ScoreSide p={me} label={t('you')} status={myAns && phase === 'answer' ? 'finished' : null} highlight={lastScored?.winner_id === me.user_id} />
        <div className="flex flex-col items-center">
          <div className="font-display text-xs tracking-widest text-white/40">VS</div>
          <HistoryDots history={state.history} meId={me.user_id} total={state.room.rounds_total} />
        </div>
        <ScoreSide p={opp} status={oppStatus} highlight={lastScored?.winner_id === opp.user_id} />
      </div>

      {!oppOnline && (
        <div className="mb-3 rounded-2xl bg-amber-400/10 px-3 py-2 text-center text-xs text-amber-200 ring-1 ring-amber-300/30">
          📡 {t('oppOffline', { name: opp.name })}
        </div>
      )}

      <div className="relative flex flex-1 flex-col">
        <AnimatePresence mode="wait">
          {phase === 'countdown' && <Countdown key={`c${nextNum}`} target={target} number={nextNum} tiebreak={tiebreak} state={state} now={now} />}
          {phase === 'exhausted' && <Exhausted key="exhausted" room={room} state={state} />}
          {r && phase === 'answer' && (
            <AnswerPhase key={`a${r.id}`} room={room} round={r} now={now} myAns={myAns} opp={opp} oppAns={oppAns} />
          )}
          {r && phase === 'reveal' && (
            <RevealPhase key={`r${r.id}`} room={room} state={state} round={r} now={now} me={me} opp={opp} myAns={myAns} oppAns={oppAns} />
          )}
        </AnimatePresence>
        <FloatingReactions items={room.reactions} meId={me.user_id} />
      </div>

      <ConfirmSheet open={leaveOpen} title={t('leaveConfirmTitle')} body={t('leaveConfirmPlaying')} confirmText={t('leaveAnyway')} cancelText={t('stay')} danger onConfirm={leave} onClose={() => setLeaveOpen(false)} />
    </div>
  )
}

function ScoreSide({ p, label, status, highlight }: { p: PlayerState; label?: string; status: string | null; highlight?: boolean }) {
  const { t } = useI18n()
  const statusText: Record<string, string> = { thinking: t('thinking'), typing: t('typing'), finished: t('finished'), offline: t('offline') }
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar emoji={p.avatar} color={p.color} size={46} ring={highlight} dim={status === 'offline'} />
      <div className="min-w-0">
        <div className="truncate text-sm font-semibold">{p.name}{label && <span className="ms-1 text-[10px] text-white/40">({label})</span>}</div>
        <div className="flex items-center gap-2">
          <motion.span key={p.score} initial={{ scale: 1.8, color: '#ff3ea5' }} animate={{ scale: 1, color: '#ffffff' }} transition={{ type: 'spring', damping: 10 }}
            className="font-display text-2xl font-bold tabular-nums">{p.score}</motion.span>
          {status && (
            <span className={`flex items-center gap-1 text-[11px] ${status === 'finished' ? 'text-emerald-300' : status === 'offline' ? 'text-amber-300' : 'text-white/55'}`}>
              {status === 'typing' && <TypingDots />}
              {statusText[status]}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

function TypingDots() {
  return (
    <span className="inline-flex gap-0.5">
      {[0, 1, 2].map((i) => (
        <motion.span key={i} className="h-1 w-1 rounded-full bg-neon-blue" animate={{ y: [0, -3, 0] }} transition={{ repeat: Infinity, duration: 0.8, delay: i * 0.12 }} />
      ))}
    </span>
  )
}

function HistoryDots({ history, meId, total }: { history: RoomState['history']; meId: string; total: number }) {
  return (
    <div className="mt-1 flex max-w-24 flex-wrap justify-center gap-1">
      {Array.from({ length: Math.max(total, history.length) }).map((_, i) => {
        const h = history[i]
        const cls = !h ? 'bg-white/10' : h.winner_id === meId ? 'bg-neon-pink shadow-[0_0_6px_#ff3ea5]' : h.winner_id ? 'bg-neon-blue shadow-[0_0_6px_#38d9ff]' : 'bg-white/35'
        return <span key={i} className={`h-1.5 w-1.5 rounded-full ${cls}`} />
      })}
    </div>
  )
}

// ───────────── 3-2-1 / last round result ─────────────
function Countdown({ target, number, tiebreak, state, now }: { target: number | null; number: number; tiebreak: boolean; state: RoomState; now: number }) {
  const { t } = useI18n()
  const left = target == null ? 3000 : target - now
  const n = Math.max(1, Math.ceil(left / 1000))
  const prev = state.history.find((h) => h.number === number - 1)
  const showPrev = prev && left > 3000
  const lastN = useRef(0)
  useEffect(() => {
    if (showPrev || left <= 0) return
    if (n !== lastN.current && n <= 3) { lastN.current = n; play('tick'); buzz(15) }
  }, [n, showPrev, left])
  useEffect(() => () => { play('go') }, [])

  const winner = prev && state.players.find((p) => p.user_id === prev.winner_id)
  const penalized = (prev?.penalized ?? []).map((id) => state.players.find((p) => p.user_id === id)).filter((p): p is PlayerState => !!p)
  return (
    <motion.div className="flex flex-1 flex-col items-center justify-center py-10" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, scale: 1.1 }}>
      {showPrev ? (
        <motion.div initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', damping: 12 }} className="text-center">
          {winner ? (
            <>
              <Avatar emoji={winner.avatar} color={winner.color} size={96} ring pulse />
              <div className="mt-5 text-3xl font-bold text-gradient">
                {winner.user_id === state.me ? t('pointForYou') : t('pointFor', { name: winner.name })}
              </div>
            </>
          ) : (
            <>
              <div className="text-7xl">🤷</div>
              <div className="mt-4 text-2xl font-bold text-white/80">{t('noPoint')}</div>
            </>
          )}
          {penalized.map((p) => (
            <div key={p.user_id} className="mt-3 text-lg font-semibold text-rose-300">
              {p.user_id === state.me ? t('youLostPoint') : t('lostPoint', { name: p.name })}
            </div>
          ))}
        </motion.div>
      ) : (
        <>
          <div className="mb-6 text-lg text-white/60">{tiebreak ? t('tiebreaker') : t('getReady')}</div>
          <AnimatePresence mode="popLayout">
            <motion.div
              key={n}
              initial={{ scale: 2.4, opacity: 0, rotate: -8 }}
              animate={{ scale: 1, opacity: 1, rotate: 0 }}
              exit={{ scale: 0.4, opacity: 0 }}
              transition={{ type: 'spring', damping: 11, stiffness: 180 }}
              className="font-display text-[9rem] font-bold leading-none text-gradient drop-shadow-[0_0_40px_rgba(255,62,165,.6)]"
            >
              {n}
            </motion.div>
          </AnimatePresence>
        </>
      )}
    </motion.div>
  )
}

// ───────────── question card ─────────────
function QuestionCard({ round, compact }: { round: RoundState; compact?: boolean }) {
  const { t, tx } = useI18n()
  const q = round.question!
  return (
    <motion.div
      layout
      initial={{ rotateX: -70, opacity: 0, y: 30 }}
      animate={{ rotateX: 0, opacity: 1, y: 0 }}
      transition={{ type: 'spring', damping: 16, stiffness: 140 }}
      className={`glass-strong relative overflow-hidden rounded-[28px] ${compact ? 'p-4' : 'p-6'}`}
      style={{ transformPerspective: 900 }}
    >
      <div className={`pointer-events-none absolute inset-0 bg-gradient-to-br ${CAT_ACCENT[q.category]} opacity-70`} />
      <div className="relative flex items-center gap-2 text-xs">
        <span className="rounded-full bg-black/25 px-2.5 py-1 font-semibold">{CATEGORY_EMOJI[q.category]} {tx(`cat_${q.category}`)}</span>
        <span className="rounded-full bg-black/25 px-2.5 py-1 text-white/75">{['🌙', '🌶️', '🔥'][QLEVEL_NUM[q.level] - 1]} {tx(`lvl_${QLEVEL_NUM[q.level]}`)}</span>
        {q.kind === 'quiz' && <span className="rounded-full bg-black/25 px-2.5 py-1 text-white/75">🎯</span>}
      </div>
      {/* the bank is written in Gulf Arabic — always rendered right-to-left */}
      <p dir="rtl" lang="ar" className={`relative font-bold leading-relaxed text-start ${compact ? 'mt-3 text-lg' : 'mt-5 text-2xl sm:text-[1.7rem]'}`}>
        {q.content}
      </p>
      {!compact && (
        <p className="relative mt-3 text-xs text-white/55">
          {q.kind === 'action' ? `✋ ${t('dareHint')}` : q.kind === 'quiz' ? `🎯 ${t('quizHint')}` : `💡 ${t('privacyNote')}`}
        </p>
      )}
    </motion.div>
  )
}

// ───────────── answering ─────────────
function AnswerPhase({ room, round, now, myAns, opp, oppAns }: {
  room: RoomHook; round: RoundState; now: number; myAns?: AnswerState; opp: PlayerState; oppAns?: AnswerState
}) {
  const { t, tx } = useI18n()
  const errMsg = useErr()
  const toast = useToast()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const remaining = ms(round.ends_at) - now
  const timeUp = remaining <= -800
  const kind = round.question!.kind

  useEffect(() => { inputRef.current?.focus({ preventScroll: true }) }, [])
  const warned = useRef(false)
  useEffect(() => {
    if (!myAns && remaining < 5000 && remaining > 0 && !warned.current) { warned.current = true; play('warn'); buzz([20, 40, 20]) }
  }, [remaining, myAns])

  const submit = async (skip = false) => {
    if (busy) return
    if (!skip && kind !== 'action') {
      const p = kind === 'quiz' ? (text.trim() ? null : 'empty') : answerProblem(text)
      if (p) { setHint(tx(`err_invalid_${p}`)); play('warn'); buzz(60); return }
    }
    setBusy(true)
    setHint(null)
    try {
      await room.act(() => api.submitAnswer(round.id, kind === 'action' && !skip ? text.trim() || '✅' : text, skip))
      room.sendTyping(false)
      play('send'); buzz(25)
    } catch (e) {
      const m = errMsg(e)
      setHint(m)
      toast(m, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <motion.div className="flex flex-1 flex-col gap-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, y: -20 }}>
      <div className="flex items-start gap-3">
        <div className="flex-1"><QuestionCard round={round} /></div>
      </div>
      <div className="flex justify-center"><CircularTimer remaining={remaining} total={ms(round.ends_at) - ms(round.starts_at)} /></div>

      {myAns ? (
        <motion.div initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="glass rounded-[24px] p-5 text-center">
          <div className="text-3xl">{myAns.skipped ? '⏭️' : '🔒'}</div>
          <div className="mt-2 font-bold text-emerald-300">{myAns.skipped ? t('skipped') : t('sent')}</div>
          {!myAns.skipped && myAns.content && <p className="mt-2 break-words text-sm text-white/60">“{myAns.content}”</p>}
          {!oppAns && <p className="mt-3 text-sm text-white/50">{t('waitingOpp', { name: opp.name })}</p>}
        </motion.div>
      ) : (
        <div className="glass rounded-[24px] p-3">
          {kind === 'action' ? (
            <>
              <input
                value={text}
                maxLength={140}
                onChange={(e) => { setText(e.target.value); room.sendTyping(true) }}
                placeholder={t('dareNote')}
                className="mb-3 w-full rounded-2xl bg-white/5 px-4 py-3 outline-none placeholder:text-white/35 focus:ring-2 focus:ring-neon-pink/50"
              />
              <Button variant="neon" size="lg" className="w-full" disabled={busy || timeUp} onClick={() => submit(false)} silent>
                ✋ {t('doneDare')}
              </Button>
            </>
          ) : (
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                value={text}
                rows={2}
                maxLength={280}
                disabled={timeUp}
                onChange={(e) => { setText(e.target.value); setHint(null); room.sendTyping(e.target.value.length > 0) }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit(false) } }}
                placeholder={t('typeAnswer')}
                className="min-h-14 flex-1 resize-none rounded-2xl bg-white/5 px-4 py-3 text-base outline-none placeholder:text-white/35 focus:ring-2 focus:ring-neon-pink/50"
              />
              <Button variant="neon" className="h-14 w-14 shrink-0 !px-0 text-xl" aria-label={t('send')} disabled={busy || timeUp || !text.trim()} onClick={() => submit(false)} silent>
                <span className="rtl:-scale-x-100">➤</span>
              </Button>
            </div>
          )}
          <AnimatePresence>
            {hint && (
              <motion.p initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="px-2 pt-2 text-sm text-rose-300">
                {hint}
              </motion.p>
            )}
          </AnimatePresence>
          <div className="mt-2 flex items-center justify-between px-1">
            <span className="text-[11px] text-white/35">{kind !== 'action' && `${text.length}/280`}</span>
            <Button size="sm" variant="ghost" disabled={busy || timeUp} onClick={() => submit(true)}>⏭️ {t('skip')} <span className="text-rose-300">−1</span></Button>
          </div>
        </div>
      )}
    </motion.div>
  )
}

// ───────────── reveal ─────────────
function RevealPhase({ room, state, round, now, me, opp, myAns, oppAns }: {
  room: RoomHook; state: RoomState; round: RoundState; now: number; me: PlayerState; opp: PlayerState; myAns?: AnswerState; oppAns?: AnswerState
}) {
  const { t } = useI18n()
  const errMsg = useErr()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const q = round.question!
  const winner = useMemo(() => provisionalWinner(round), [round])
  const total = q.kind === 'action' ? 20000 : 12000
  const left = round.reveal_ends_at ? Math.max(0, ms(round.reveal_ends_at) - now) : 0
  const iAcked = me.next_round_ack >= round.number
  const mustConfirm = q.kind === 'action' && oppAns && !oppAns.skipped && oppAns.confirmed === null

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await room.act(fn) } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }

  return (
    <motion.div className="flex flex-1 flex-col gap-3" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
      <div className="flex items-center justify-between">
        <h3 className="font-bold">🎭 {t('reveal')}</h3>
        <div className="h-1.5 w-28 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full bg-gradient-to-r from-neon-pink to-neon-blue transition-[width] duration-100" style={{ width: `${(left / total) * 100}%` }} />
        </div>
      </div>
      <QuestionCard round={round} compact />
      {q.kind === 'quiz' && q.accepted?.[0] && (
        <div className="rounded-2xl bg-emerald-400/10 px-4 py-2 text-center text-sm text-emerald-200 ring-1 ring-emerald-300/30">
          🎯 {t('correctAnswer', { a: q.accepted[0] })}
        </div>
      )}

      <div className="grid gap-3">
        <AnswerCard p={me} a={myAns} kind={q.kind} isWinner={winner === me.user_id} mine />
        <AnswerCard p={opp} a={oppAns} kind={q.kind} isWinner={winner === opp.user_id}>
          {/* objections for free answers */}
          {q.kind === 'text' && oppAns && !oppAns.skipped && oppAns.auto_valid && !oppAns.disputed && me.disputes_left > 0 && round.status === 'reveal' && (
            <Button size="sm" variant="danger" disabled={busy} onClick={() => run(() => api.dispute(round.id))}>
              ✋ {t('dispute')} <span className="text-[10px] opacity-70">({me.disputes_left})</span>
            </Button>
          )}
          {/* dares: the other player confirms completion */}
          {mustConfirm && round.status === 'reveal' && (
            <div className="flex gap-2">
              <Button size="sm" variant="neon" disabled={busy} onClick={() => run(() => api.confirmDare(round.id, true))}>✅ {t('confirmDone')}</Button>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => run(() => api.confirmDare(round.id, false))}>❌ {t('rejectDone')}</Button>
            </div>
          )}
        </AnswerCard>
      </div>

      {/* emoji reactions */}
      <div className="glass flex items-center justify-between gap-1 rounded-2xl p-1.5">
        {REACTIONS.map((e) => (
          <motion.button key={e} whileTap={{ scale: 1.5 }} onClick={() => { room.sendReaction(e); play('pop') }} className="flex-1 rounded-xl py-1.5 text-2xl hover:bg-white/10">
            {e}
          </motion.button>
        ))}
      </div>

      <div className="mt-auto">
        <Button variant={iAcked ? 'glass' : 'neon'} size="lg" className="w-full" disabled={busy || iAcked || !!mustConfirm}
          onClick={() => run(() => api.pressNext(round.id))}>
          {mustConfirm ? t('err_confirm_first') : iAcked ? t('waitingNext') : `${t('next')} ${state.room.current_round >= state.room.rounds_total && !round.is_tiebreaker ? '🏁' : '→'}`}
        </Button>
      </div>
    </motion.div>
  )
}

// ───────────── out of fresh questions ─────────────
function Exhausted({ room, state }: { room: RoomHook; state: RoomState }) {
  const { t, tx } = useI18n()
  const errMsg = useErr()
  const toast = useToast()
  const [sel, setSel] = useState<Category[]>([])
  const [busy, setBusy] = useState(false)
  const avail = (state.room.remaining ?? []).filter((x) => x.remaining > 0)

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await room.act(fn) } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <motion.div className="flex flex-1 flex-col justify-center gap-4 py-6" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
      <div className="text-center">
        <div className="text-6xl">🧩</div>
        <h2 className="mt-3 text-2xl font-bold">{t('exhaustedTitle')}</h2>
        <p className="mx-auto mt-2 max-w-sm text-sm text-white/60">{t('exhaustedBody')}</p>
      </div>
      {avail.length > 0 ? (
        <div className="glass rounded-[24px] p-4">
          <h3 className="mb-3 text-sm font-semibold text-white/80">{t('exhaustedPick')}</h3>
          <div className="grid grid-cols-2 gap-2">
            {avail.map((c) => (
              <Chip key={c.category} active={sel.includes(c.category)}
                onClick={() => setSel((xs) => xs.includes(c.category) ? xs.filter((x) => x !== c.category) : [...xs, c.category])}>
                <div className="font-semibold">{CATEGORY_EMOJI[c.category]} {tx(`cat_${c.category}`)}</div>
                <div className="mt-0.5 text-[11px] text-white/50">{t('freshLeft', { n: c.remaining })}</div>
              </Chip>
            ))}
          </div>
          <Button variant="neon" size="lg" className="mt-4 w-full" disabled={busy || sel.length === 0}
            onClick={() => run(() => api.resolveExhausted(state.room.id, 'change', sel))}>
            🔀 {t('changeCategory')}
          </Button>
        </div>
      ) : (
        <p className="text-center text-sm text-amber-200">{t('exhaustedNone')}</p>
      )}
      <Button size="lg" className="w-full" disabled={busy} onClick={() => run(() => api.resolveExhausted(state.room.id, 'end'))}>
        🏁 {t('endMatch')}
      </Button>
    </motion.div>
  )
}

function AnswerCard({ p, a, kind, isWinner, mine, children }: {
  p: PlayerState; a?: AnswerState; kind: string; isWinner: boolean; mine?: boolean; children?: React.ReactNode
}) {
  const { t } = useI18n()
  const secs = a?.response_ms != null ? (a.response_ms / 1000).toFixed(1) : null
  let tag: { text: string; cls: string } | null = null
  if (a && !a.skipped) {
    if (kind === 'quiz') tag = a.auto_valid ? { text: t('correct'), cls: 'text-emerald-300 bg-emerald-400/10' } : { text: t('wrongAns'), cls: 'text-rose-300 bg-rose-400/10' }
    else if (kind === 'action') tag = a.confirmed === true ? { text: t('confirmed'), cls: 'text-emerald-300 bg-emerald-400/10' } : a.confirmed === false ? { text: t('rejected'), cls: 'text-rose-300 bg-rose-400/10' } : { text: mine ? t('awaitingConfirm') : `${p.name} ${t('claimedDone')}`, cls: 'text-amber-200 bg-amber-300/10' }
    else if (a.disputed) tag = { text: t('disputed'), cls: 'text-rose-300 bg-rose-400/10' }
  }
  return (
    <motion.div
      initial={{ rotateY: 90, opacity: 0 }}
      animate={{ rotateY: 0, opacity: 1 }}
      transition={{ type: 'spring', damping: 15, delay: mine ? 0 : 0.15 }}
      className={`glass relative rounded-[24px] p-4 ${isWinner ? 'ring-2 ring-neon-pink shadow-[0_0_40px_-10px_rgba(255,62,165,.8)]' : ''}`}
      style={{ transformPerspective: 900 }}
    >
      {isWinner && (
        <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ delay: 0.5, type: 'spring' }}
          className="absolute -top-2.5 end-4 rounded-full bg-gradient-to-r from-neon-pink to-neon-violet px-2.5 py-0.5 text-[11px] font-bold shadow-lg">
          ⚡ {t('fastest')}
        </motion.span>
      )}
      <div className="flex items-center gap-3">
        <Avatar emoji={p.avatar} color={p.color} size={36} />
        <div className="flex-1 truncate text-sm font-semibold">{p.name}{mine && <span className="ms-1 text-[10px] text-white/40">({t('you')})</span>}</div>
        {secs && !a?.skipped && <span className="font-display text-sm tabular-nums text-neon-blue">{t('secs', { n: secs })}</span>}
      </div>
      <p className={`mt-3 break-words text-lg leading-relaxed ${!a || a.skipped ? 'text-white/40 italic' : ''}`}>
        {!a ? t('noAnswer') : a.skipped ? `⏭️ ${t('skipped')}` : a.content || '✅'}
      </p>
      {(tag || children || !a || a.skipped) && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          {tag ? <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${tag.cls}`}>{tag.text}</span>
            : !a || a.skipped ? <span className="rounded-full bg-rose-400/10 px-2.5 py-1 text-xs font-semibold text-rose-300">{t('penaltyBadge')}</span>
            : <span />}
          {children}
        </div>
      )}
    </motion.div>
  )
}

function FloatingReactions({ items, meId }: { items: { id: number; user_id: string; emoji: string }[]; meId: string }) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <AnimatePresence>
        {items.map((r) => (
          <motion.div
            key={r.id}
            initial={{ y: 0, opacity: 0, scale: 0.4 }}
            animate={{ y: -320, opacity: [0, 1, 1, 0], scale: [0.4, 1.5, 1.3, 1], x: (r.id % 60) - 30 }}
            transition={{ duration: 2.4, ease: 'easeOut' }}
            className={`absolute bottom-24 text-5xl ${r.user_id === meId ? 'start-[18%]' : 'end-[18%]'}`}
          >
            {r.emoji}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
