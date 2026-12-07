import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { Avatar, Button, Toolbar } from '../../components/ui'
import { SafetyMenu } from '../../components/SafetySheets'
import { useToast } from '../../components/Toast'
import { useI18n, useErr } from '../../i18n'
import { useSession } from '../../hooks/session'
import type { RoomHook } from '../../hooks/useRoom'
import { api } from '../../lib/api'
import { buzz, play } from '../../lib/fx'
import { renderResultCard, shareImage } from '../../lib/share'
import type { RoomState } from '../../lib/types'
import { fireConfetti } from './Game'

export default function Results({ room, state }: { room: RoomHook; state: RoomState }) {
  const { t, tx, dir } = useI18n()
  const errMsg = useErr()
  const toast = useToast()
  const nav = useNavigate()
  const { refreshProfile } = useSession()
  const [busy, setBusy] = useState(false)

  const me = state.players.find((p) => p.user_id === state.me)!
  const opp = state.players.find((p) => p.user_id !== state.me)!
  const r = state.room
  const won = !r.is_draw && r.winner_id === me.user_id
  const lost = !r.is_draw && r.winner_id === opp.user_id
  const myRes = state.results?.find((x) => x.user_id === me.user_id)
  const oppRes = state.results?.find((x) => x.user_id === opp.user_id)
  const forfeiter = r.forfeit_by ? state.players.find((p) => p.user_id === r.forfeit_by) : null
  const someoneLeft = state.players.some((p) => p.left)

  const celebrated = useRef(false)
  useEffect(() => {
    if (celebrated.current) return
    celebrated.current = true
    void refreshProfile()
    if (won) { play('win'); buzz([60, 50, 60, 50, 120]); fireConfetti(true) }
    else if (lost) play('lose')
    else play('reveal')
  }, [won, lost, refreshProfile])

  const prevOppWants = useRef(opp.wants_rematch)
  useEffect(() => {
    if (opp.wants_rematch && !prevOppWants.current) { play('join'); buzz([30, 30, 30]) }
    prevOppWants.current = opp.wants_rematch
  }, [opp.wants_rematch])

  const rematch = async () => {
    setBusy(true)
    try { await room.act(() => api.requestRematch(r.id)) } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }

  const share = async () => {
    try {
      const blob = await renderResultCard({
        title: r.is_draw ? t('itsDraw') : won ? t('youWon') : t('wonBy', { name: opp.name }),
        subtitle: t('resultSub', { a: me.score, b: opp.score, n: state.history.length }),
        me: { name: me.name, avatar: me.avatar, score: me.score, color: me.color },
        opp: { name: opp.name, avatar: opp.avatar, score: opp.score, color: opp.color },
        badges: (myRes?.badges ?? []).map((b) => tx(`badge_${b}`)),
        footer: t('cardFooter'),
        rtl: dir === 'rtl',
      })
      const res = await shareImage(blob, `${t('cardFooter')} ${location.origin}`)
      if (res === 'downloaded') toast('⬇️ PNG', 'success')
    } catch { toast(t('err_unknown'), 'error') }
  }

  return (
    <div className="mx-auto min-h-dvh w-full max-w-xl px-4 pb-10 safe-top">
      <header className="flex items-center justify-between py-3">
        <Button size="sm" variant="ghost" onClick={() => nav('/')}>🏠 {t('home')}</Button>
        <Toolbar extra={<SafetyMenu opp={opp} roomId={r.id} onBlocked={() => nav('/')} />} />
      </header>

      <motion.div initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', damping: 12 }} className="mt-4 text-center">
        <motion.div
          animate={won ? { rotate: [0, -8, 8, -4, 0], y: [0, -10, 0] } : {}}
          transition={{ duration: 1.4, repeat: won ? Infinity : 0, repeatDelay: 1.5 }}
          className="text-8xl drop-shadow-[0_0_40px_rgba(255,62,165,.5)]"
        >
          {r.is_draw ? '🤝' : won ? '🏆' : '🎖️'}
        </motion.div>
        <h1 className="mt-4 text-4xl font-bold">
          <span className={won ? 'text-gradient' : ''}>{r.is_draw ? t('itsDraw') : won ? t('youWon') : t('youLost')}</span>
        </h1>
        {forfeiter && <p className="mt-2 text-sm text-amber-200">🚪 {t('forfeitBy', { name: forfeiter.user_id === me.user_id ? t('you') : forfeiter.name })}</p>}
      </motion.div>

      <motion.div initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.2 }} className="glass neon-ring mt-6 flex items-center justify-around rounded-[28px] p-6">
        {[me, opp].map((p, i) => (
          <div key={p.user_id} className="flex flex-col items-center gap-2">
            <Avatar emoji={p.avatar} color={p.color} size={72} ring={r.winner_id === p.user_id} />
            <div className="max-w-28 truncate text-sm font-semibold">{p.name}{i === 0 && <span className="text-white/40"> ({t('you')})</span>}</div>
            <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ delay: 0.4 + i * 0.15, type: 'spring' }}
              className={`font-display text-5xl font-bold tabular-nums ${r.winner_id === p.user_id ? 'text-gradient' : 'text-white/80'}`}>
              {p.score}
            </motion.div>
          </div>
        ))}
      </motion.div>

      <section className="glass mt-4 rounded-[28px] p-5">
        <h3 className="mb-3 font-bold">🏅 {t('badgesTitle')}</h3>
        <Badges list={myRes?.badges} />
        <h3 className="mb-3 mt-5 text-sm font-semibold text-white/70">{t('oppBadges', { name: opp.name })}</h3>
        <Badges list={oppRes?.badges} small />
      </section>

      <div className="mt-5 grid gap-3">
        {!someoneLeft && (
          opp.wants_rematch && !me.wants_rematch ? (
            <motion.div animate={{ scale: [1, 1.03, 1] }} transition={{ repeat: Infinity, duration: 1.4 }}>
              <Button variant="neon" size="lg" className="w-full" disabled={busy} onClick={rematch}>🔁 {t('rematchAccept')} — {t('rematchAsked', { name: opp.name })}</Button>
            </motion.div>
          ) : (
            <Button variant={me.wants_rematch ? 'glass' : 'neon'} size="lg" className="w-full" disabled={busy || me.wants_rematch} onClick={rematch}>
              🔁 {me.wants_rematch ? t('rematchWaiting') : t('rematch')}
            </Button>
          )
        )}
        <Button size="lg" className="w-full" onClick={share}>📸 {t('shareResult')}</Button>
        <p className="text-center text-xs text-white/45">🔒 {t('shareNote')}</p>
      </div>
    </div>
  )
}

function Badges({ list, small }: { list?: string[]; small?: boolean }) {
  const { t, tx } = useI18n()
  if (!list?.length) return <p className="text-sm text-white/45">{t('noBadges')}</p>
  return (
    <div className="flex flex-wrap gap-2">
      {list.map((b, i) => (
        <motion.span
          key={b}
          initial={{ scale: 0, rotate: -20 }}
          animate={{ scale: 1, rotate: 0 }}
          transition={{ delay: 0.5 + i * 0.12, type: 'spring', damping: 10 }}
          className={`rounded-2xl bg-gradient-to-br from-neon-pink/20 to-neon-blue/15 font-semibold ring-1 ring-white/15 ${small ? 'px-2.5 py-1 text-xs' : 'px-3.5 py-2 text-sm shadow-[0_0_24px_-8px_rgba(255,62,165,.7)]'}`}
        >
          {tx(`badge_${b}`)}
        </motion.span>
      ))}
    </div>
  )
}
