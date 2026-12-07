import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { Avatar, Button, Chip, ConfirmSheet, Sheet, Toolbar } from '../../components/ui'
import { SafetyMenu } from '../../components/SafetySheets'
import { useToast } from '../../components/Toast'
import { useI18n, useErr } from '../../i18n'
import type { RoomHook } from '../../hooks/useRoom'
import { api } from '../../lib/api'
import { buzz, play } from '../../lib/fx'
import { copyText, roomLink, shareInvite, whatsappLink } from '../../lib/share'
import { CATEGORIES, CATEGORY_EMOJI, type Category, type Level, type RoomState } from '../../lib/types'

export default function Lobby({ room, state, autoInvite }: { room: RoomHook; state: RoomState; autoInvite: boolean }) {
  const { t, tx } = useI18n()
  const errMsg = useErr()
  const toast = useToast()
  const nav = useNavigate()
  const me = state.players.find((p) => p.user_id === state.me)!
  const opp = state.players.find((p) => p.user_id !== state.me)
  const r = state.room
  const [inviteOpen, setInviteOpen] = useState(autoInvite)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  // local draft of settings → debounced update_settings
  const [cats, setCats] = useState<Category[]>(r.categories)
  const [rounds, setRounds] = useState<number>(r.rounds_total)
  const [level, setLevel] = useState<Level>(r.level)
  const dirty = useRef(false)
  useEffect(() => {
    if (dirty.current) return
    setCats(r.categories); setRounds(r.rounds_total); setLevel(r.level)
  }, [r.categories.join(), r.rounds_total, r.level]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!dirty.current) return
    const id = setTimeout(async () => {
      try {
        await room.act(() => api.updateSettings(r.id, cats, rounds, level as Level))
        localStorage.setItem('cm-settings', JSON.stringify({ categories: cats, rounds, level }))
      } catch (e) { toast(errMsg(e), 'error') } finally { dirty.current = false }
    }, 350)
    return () => clearTimeout(id)
  }, [cats, rounds, level]) // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (fn: () => void) => { dirty.current = true; fn() }
  const allOn = cats.length === CATEGORIES.length
  // questions these two players have never seen together, at the agreed level (server-computed)
  const fresh = Object.fromEntries((r.remaining ?? []).map((x) => [x.category, x.remaining])) as Partial<Record<Category, number>>
  const toggleCat = (c: Category) => edit(() => setCats((xs) => (xs.includes(c) ? (xs.length > 1 ? xs.filter((x) => x !== c) : xs) : [...xs, c])))

  // sounds when the friend arrives / approves
  const prevOpp = useRef(opp?.user_id)
  useEffect(() => {
    if (opp && !prevOpp.current) { play('join'); buzz([30, 40, 30]); setInviteOpen(false) }
    prevOpp.current = opp?.user_id
  }, [opp])

  const inviteMsg = t('inviteText', { code: r.code })
  const doShare = async () => {
    const res = await shareInvite(r.code, inviteMsg)
    if (res === 'copied') toast(t('copied'), 'success')
  }

  const toggleReady = async () => {
    setBusy(true)
    try {
      await room.act(() => api.setReady(r.id, !me.ready))
      if (!me.ready) { play('pop'); buzz(20) }
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }

  const leave = async () => {
    try { await api.leaveRoom(r.id) } catch { /* ignore */ }
    localStorage.removeItem('cm-last-room')
    nav('/')
  }

  return (
    <div className="mx-auto min-h-dvh w-full max-w-xl px-4 pb-32 safe-top">
      <header className="flex items-center justify-between py-3">
        <Button size="sm" variant="ghost" onClick={() => setLeaveOpen(true)}>
          <span className="rtl:rotate-180">←</span> {t('leave')}
        </Button>
        <Toolbar extra={opp && <SafetyMenu opp={opp} roomId={r.id} onBlocked={leave} />} />
      </header>

      {/* room code */}
      <motion.div initial={{ scale: 0.96, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="glass neon-ring relative mt-2 overflow-hidden rounded-[28px] p-5 text-center">
        <div className="text-xs font-medium tracking-wide text-white/55">{t('roomCode')}</div>
        <button
          dir="ltr"
          onClick={() => { void copyText(r.code); toast(t('copied'), 'success') }}
          className="mt-1 font-display text-5xl font-bold tracking-[0.25em] text-gradient"
        >
          {r.code}
        </button>
        <div className="mt-4 grid grid-cols-3 gap-2">
          <a href={whatsappLink(r.code, inviteMsg)} target="_blank" rel="noreferrer"
             className="flex h-11 items-center justify-center gap-1.5 rounded-2xl bg-[#25D366]/90 text-sm font-semibold text-white shadow-[0_8px_24px_-8px_#25D366]">
            💬 {t('whatsapp')}
          </a>
          <Button size="sm" className="h-11" onClick={doShare}>📤 {t('shareInvite')}</Button>
          <Button size="sm" className="h-11" onClick={() => { void copyText(roomLink(r.code)); toast(t('copied'), 'success') }}>🔗 {t('copyLink')}</Button>
        </div>
      </motion.div>

      {/* players */}
      <div className="mt-5 grid grid-cols-2 gap-3">
        <PlayerCard name={me.name} avatar={me.avatar} color={me.color} ready={me.ready} tag={t('you')} host={r.host_id === me.user_id} />
        <AnimatePresence mode="wait">
          {opp ? (
            <motion.div key="opp" initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', damping: 14 }}>
              <PlayerCard name={opp.name} avatar={opp.avatar} color={opp.color} ready={opp.ready} online={room.online.has(opp.user_id)} host={r.host_id === opp.user_id} />
            </motion.div>
          ) : (
            <motion.button key="wait" onClick={() => setInviteOpen(true)} className="glass flex h-full min-h-44 flex-col items-center justify-center gap-3 rounded-[24px] border-dashed p-4 text-center">
              <div className="relative flex h-16 w-16 items-center justify-center">
                <span className="absolute inset-0 animate-ping rounded-full bg-neon-blue/30" />
                <span className="relative flex h-16 w-16 items-center justify-center rounded-full bg-white/10 text-2xl">⏳</span>
              </div>
              <div className="text-sm font-semibold">{t('waitingFriend')}</div>
              <div className="text-xs text-white/50">{t('waitingFriendSub')}</div>
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      {/* settings */}
      <section className="glass mt-5 rounded-[28px] p-5">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-bold">{t('categories')}</h3>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {CATEGORIES.map((c) => (
            <Chip key={c} active={cats.includes(c)} onClick={() => toggleCat(c)}>
              <div className="font-semibold">{CATEGORY_EMOJI[c]} {tx(`cat_${c}`)}</div>
              <div className="mt-0.5 text-[11px] text-white/50">{tx(`catd_${c}`)}</div>
              {fresh[c] != null && (
                <div className={`mt-1 text-[10px] font-semibold ${fresh[c] ? 'text-neon-blue/80' : 'text-amber-300/80'}`}>✨ {t('freshLeft', { n: fresh[c] })}</div>
              )}
            </Chip>
          ))}
          <Chip active={allOn} onClick={() => edit(() => setCats(allOn ? ['truth', 'meet', 'fun', 'mind'] : [...CATEGORIES]))}>
            <div className="font-semibold">⚡ {t('random')}</div>
            <div className="mt-0.5 text-[11px] text-white/50">{t('randomSub')}</div>
          </Chip>
        </div>

        <h3 className="mb-3 mt-6 font-bold">{t('rounds')}</h3>
        <div className="grid grid-cols-3 gap-2">
          {[5, 10, 15].map((n) => (
            <Chip key={n} active={rounds === n} onClick={() => edit(() => setRounds(n))} className="text-center">
              <span className="font-display text-xl font-bold">{n}</span>
            </Chip>
          ))}
        </div>

        <h3 className="mb-3 mt-6 font-bold">{t('level')}</h3>
        <div className="grid grid-cols-3 gap-2">
          {([1, 2, 3] as Level[]).map((l) => (
            <Chip key={l} active={level === l} onClick={() => edit(() => setLevel(l))} className="text-center">
              <div className="font-semibold">{['🌙', '🌶️', '🔥'][l - 1]} {tx(`lvl_${l}`)}</div>
              <div className="mt-0.5 text-[10px] leading-tight text-white/50">{tx(`lvld_${l}`)}</div>
            </Chip>
          ))}
        </div>
        <p className="mt-4 text-xs text-white/50">🤝 {t('agreeNote')} · 🔒 {t('privacyNote')}</p>
      </section>

      {/* ready bar */}
      <div className="fixed inset-x-0 bottom-0 z-40 bg-gradient-to-t from-ink via-ink/90 to-transparent px-4 pt-6 safe-bottom">
        <div className="mx-auto max-w-xl">
          <p className="mb-2 text-center text-xs text-white/55">{t('bothReadyStarts')}</p>
          <Button variant={me.ready ? 'glass' : 'neon'} size="lg" className="w-full" disabled={busy || !opp} onClick={toggleReady}>
            {me.ready ? `✓ ${t('isReady')} — ${t('notReady')}` : `${t('ready')} ✅`}
          </Button>
        </div>
      </div>

      <Sheet open={inviteOpen && !opp} onClose={() => setInviteOpen(false)} title={`💌 ${t('invite')}`}>
        <p className="mb-4 text-sm text-white/65">{t('waitingFriendSub')}</p>
        <div className="mb-4 rounded-2xl bg-white/5 p-3 text-center font-display text-3xl font-bold tracking-[0.3em] text-gradient" dir="ltr">{r.code}</div>
        <div className="grid gap-3">
          <a href={whatsappLink(r.code, inviteMsg)} target="_blank" rel="noreferrer"
             className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-[#25D366] font-semibold text-white">💬 {t('whatsapp')}</a>
          <Button variant="neon" onClick={doShare}>📤 {t('shareInvite')}</Button>
          <Button onClick={() => { void copyText(roomLink(r.code)); toast(t('copied'), 'success') }}>🔗 {t('copyLink')}</Button>
        </div>
      </Sheet>

      <ConfirmSheet open={leaveOpen} title={t('leaveConfirmTitle')} body={t('leaveConfirmLobby')} confirmText={t('leaveAnyway')} cancelText={t('cancel')} danger onConfirm={leave} onClose={() => setLeaveOpen(false)} />
    </div>
  )
}

function PlayerCard({ name, avatar, color, ready, tag, host, online = true }: {
  name: string; avatar: string; color: import('../../lib/types').ColorKey; ready: boolean; tag?: string; host?: boolean; online?: boolean
}) {
  const { t } = useI18n()
  return (
    <div className={`glass relative flex min-h-44 flex-col items-center justify-center gap-2 rounded-[24px] p-4 text-center transition ${ready ? 'ring-2 ring-emerald-400/70 shadow-[0_0_30px_-8px_rgba(52,211,153,.7)]' : ''}`}>
      {host && <span className="absolute start-3 top-3 text-xs text-white/40">👑 {t('host')}</span>}
      <Avatar emoji={avatar} color={color} size={68} ring={ready} dim={!online} />
      <div className="max-w-full truncate font-bold">{name}{tag && <span className="ms-1 text-xs text-white/45">({tag})</span>}</div>
      <motion.div key={String(ready)} initial={{ scale: 0.6 }} animate={{ scale: 1 }}
        className={`rounded-full px-2.5 py-1 text-xs font-semibold ${ready ? 'bg-emerald-400/15 text-emerald-300' : 'bg-white/5 text-white/45'}`}>
        {!online ? `📡 ${t('offline')}` : ready ? t('isReady') : t('isNotReady')}
      </motion.div>
    </div>
  )
}
