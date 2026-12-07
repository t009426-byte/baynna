import { useCallback, useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { Avatar, Button, Logo, Sheet, Spinner, Toolbar } from '../components/ui'
import { ProfileSheet } from '../components/ProfileSheet'
import { useToast } from '../components/Toast'
import { useI18n, useErr } from '../i18n'
import { useSession } from '../hooks/session'
import { api } from '../lib/api'
import { CATEGORIES, CATEGORY_EMOJI, type Category, type Level, type MatchResult } from '../lib/types'

export const DEFAULT_SETTINGS = { categories: ['truth', 'meet', 'fun', 'mind'] as Category[], rounds: 10, level: 1 as Level }
export function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem('cm-settings') || 'null')
    if (s && Array.isArray(s.categories) && s.categories.length) return s as typeof DEFAULT_SETTINGS
  } catch { /* ignore */ }
  return DEFAULT_SETTINGS
}

const fade = (i: number) => ({ initial: { opacity: 0, y: 18 }, animate: { opacity: 1, y: 0 }, transition: { delay: 0.05 * i, type: 'spring' as const, damping: 22 } })

export default function Home() {
  const { t, tx, lang } = useI18n()
  const errMsg = useErr()
  const toast = useToast()
  const nav = useNavigate()
  const { profile } = useSession()
  const [history, setHistory] = useState<MatchResult[] | null>(null)
  const [profileOpen, setProfileOpen] = useState(false)
  const [joinOpen, setJoinOpen] = useState(false)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [pending, setPending] = useState<null | (() => void)>(null)
  const [installEvt, setInstallEvt] = useState<Event & { prompt?: () => void } | null>(null)

  useEffect(() => {
    if (profile) api.myHistory().then(setHistory).catch(() => setHistory([]))
  }, [profile])

  useEffect(() => {
    const h = (e: Event) => { e.preventDefault(); setInstallEvt(e as Event & { prompt?: () => void }) }
    window.addEventListener('beforeinstallprompt', h)
    return () => window.removeEventListener('beforeinstallprompt', h)
  }, [])

  const requireProfile = (fn: () => void) => {
    if (profile) fn()
    else { setPending(() => fn); setProfileOpen(true) }
  }

  const createRoom = useCallback(async (invite: boolean) => {
    setBusy(invite ? 'invite' : 'start')
    try {
      const s = loadSettings()
      const c = await api.createRoom(s.categories, s.rounds, s.level)
      nav(`/r/${c}${invite ? '?invite=1' : ''}`)
    } catch (e) {
      toast(errMsg(e), 'error')
    } finally {
      setBusy(null)
    }
  }, [nav, toast, errMsg])

  const joinByCode = () => {
    const c = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
    if (c.length < 4) return
    setJoinOpen(false)
    nav(`/r/${c}`)
  }

  const lastRoom = (() => {
    try {
      const r = JSON.parse(localStorage.getItem('cm-last-room') || 'null') as { code: string; at: number } | null
      return r && Date.now() - r.at < 3 * 3600_000 ? r.code : null
    } catch { return null }
  })()

  return (
    <div className="mx-auto min-h-dvh w-full max-w-5xl px-4 pb-10 safe-top">
      <header className="flex items-center justify-between py-3">
        <Logo />
        <Toolbar />
      </header>

      <div className="mt-4 grid gap-5 md:grid-cols-[1.1fr_.9fr]">
        <section className="flex flex-col gap-5">
          {/* hero / profile */}
          <motion.div {...fade(0)} className="glass relative overflow-hidden rounded-[28px] p-5">
            <div className="pointer-events-none absolute -end-16 -top-16 h-48 w-48 rounded-full bg-neon-pink/25 blur-3xl" />
            {profile ? (
              <div className="relative flex items-center gap-4">
                <Avatar emoji={profile.avatar} color={profile.color} size={64} ring />
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-white/55">{t('tagline')}</div>
                  <div className="truncate text-2xl font-bold">{t('hello', { name: profile.display_name })}</div>
                </div>
                <Button size="sm" variant="ghost" onClick={() => setProfileOpen(true)} aria-label={t('editProfile')}>✏️</Button>
              </div>
            ) : (
              <div className="relative">
                <Logo size="lg" />
                <p className="mt-4 text-lg text-white/80">{t('tagline')}</p>
                <Button variant="neon" size="lg" className="mt-5 w-full" onClick={() => setProfileOpen(true)}>{t('letsGo')} ✨</Button>
              </div>
            )}
            {profile && (
              <div className="relative mt-5 grid grid-cols-3 gap-2">
                {[
                  { v: profile.wins, l: t('wins'), c: 'text-neon-pink' },
                  { v: profile.total_points, l: t('points'), c: 'text-neon-blue' },
                  { v: profile.matches_played, l: t('matches'), c: 'text-neon-violet' },
                ].map((s) => (
                  <div key={s.l} className="rounded-2xl bg-white/[.04] p-3 text-center ring-1 ring-white/5">
                    <div className={`font-display text-2xl font-bold tabular-nums ${s.c}`}>{s.v}</div>
                    <div className="text-xs text-white/55">{s.l}</div>
                  </div>
                ))}
              </div>
            )}
          </motion.div>

          {/* CTAs */}
          <motion.button
            {...fade(1)}
            whileTap={{ scale: 0.98 }}
            disabled={!!busy}
            onClick={() => requireProfile(() => createRoom(false))}
            className="btn-neon group relative flex items-center gap-4 overflow-hidden rounded-[28px] p-5 text-start"
          >
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_20%_0%,rgba(255,255,255,.35),transparent_50%)]" />
            <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-white/20 text-3xl">⚡</div>
            <div className="relative flex-1">
              <div className="text-xl font-bold">{t('startChallenge')}</div>
              <div className="text-sm text-white/80">{t('startSub')}</div>
            </div>
            <div className="relative text-2xl transition-transform group-hover:-translate-x-1 rtl:rotate-180">{busy === 'start' ? <Spinner /> : '›'}</div>
          </motion.button>

          <div className="grid grid-cols-2 gap-3">
            <motion.button {...fade(2)} whileTap={{ scale: 0.97 }} disabled={!!busy}
              onClick={() => requireProfile(() => createRoom(true))}
              className="glass glow-pink flex flex-col items-start gap-2 rounded-[24px] p-4 text-start">
              <span className="text-2xl">{busy === 'invite' ? <Spinner /> : '💌'}</span>
              <span className="font-bold">{t('invite')}</span>
              <span className="text-xs text-white/55">{t('inviteSub')}</span>
            </motion.button>
            <motion.button {...fade(3)} whileTap={{ scale: 0.97 }}
              onClick={() => requireProfile(() => setJoinOpen(true))}
              className="glass glow-blue flex flex-col items-start gap-2 rounded-[24px] p-4 text-start">
              <span className="text-2xl">🔑</span>
              <span className="font-bold">{t('joinCode')}</span>
              <span className="text-xs text-white/55">{t('joinCodeSub')}</span>
            </motion.button>
          </div>

          {lastRoom && profile && (
            <motion.button {...fade(4)} onClick={() => nav(`/r/${lastRoom}`)} className="glass flex items-center justify-between rounded-2xl px-4 py-3 text-sm">
              <span>↩︎ {t('resume')}</span>
              <span className="font-display tracking-widest text-neon-blue">{lastRoom}</span>
            </motion.button>
          )}

          {/* how to play */}
          <motion.div {...fade(5)} className="glass rounded-[28px] p-5">
            <h3 className="mb-4 font-bold">{t('howTo')}</h3>
            <ol className="grid gap-3">
              {(['how1', 'how2', 'how3', 'how4'] as const).map((k, i) => (
                <li key={k} className="flex gap-3">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-neon-pink to-neon-blue font-display text-sm font-bold">{i + 1}</span>
                  <span className="text-sm leading-7 text-white/75">{t(k)}</span>
                </li>
              ))}
            </ol>
            <div className="mt-5 flex flex-wrap gap-2">
              {CATEGORIES.map((c) => (
                <span key={c} className="rounded-full bg-white/[.06] px-3 py-1.5 text-xs text-white/75 ring-1 ring-white/10">
                  {CATEGORY_EMOJI[c]} {tx(`cat_${c}`)}
                </span>
              ))}
              <span className="rounded-full bg-white/[.06] px-3 py-1.5 text-xs text-white/75 ring-1 ring-white/10">⚡ {t('random')}</span>
            </div>
          </motion.div>
        </section>

        {/* history */}
        <motion.section {...fade(3)} className="glass h-fit rounded-[28px] p-5">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="font-bold">{t('history')}</h3>
            {installEvt && (
              <Button size="sm" onClick={() => { installEvt.prompt?.(); setInstallEvt(null) }}>📲 {t('installApp')}</Button>
            )}
          </div>
          {!profile ? (
            <p className="text-sm text-white/50">{t('noHistory')}</p>
          ) : history === null ? (
            <div className="flex justify-center py-6"><Spinner /></div>
          ) : history.length === 0 ? (
            <p className="py-4 text-center text-sm text-white/50">{t('noHistory')}</p>
          ) : (
            <ul className="grid gap-2.5">
              {history.map((m) => (
                <li key={m.id} className="flex items-center gap-3 rounded-2xl bg-white/[.04] p-3 ring-1 ring-white/5">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-xl">{m.opponent_avatar}</div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{t('vs')} {m.opponent_name}</div>
                    <div className="text-xs text-white/45">
                      {new Date(m.created_at).toLocaleDateString(lang === 'ar' ? 'ar' : 'en', { day: 'numeric', month: 'short' })}
                      {m.badges.length > 0 && <span className="ms-2">{m.badges.map((b) => tx(`badge_${b}`).split(' ')[0]).join(' ')}</span>}
                    </div>
                  </div>
                  <div className="text-end">
                    <div className="font-display text-lg font-bold tabular-nums">{m.my_score}<span className="text-white/35"> : </span>{m.opp_score}</div>
                    <div className={`text-[11px] font-semibold ${m.outcome === 'win' ? 'text-emerald-300' : m.outcome === 'loss' ? 'text-rose-300' : 'text-amber-200'}`}>
                      {t(m.outcome)}{m.forfeit ? ` · ${t('forfeitTag')}` : ''}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </motion.section>
      </div>

      <ProfileSheet
        key={profile?.id ?? 'new'}
        open={profileOpen}
        onClose={() => { setProfileOpen(false); setPending(null) }}
        onSaved={() => { const p = pending; setPending(null); if (p) setTimeout(p, 50) }}
      />

      <Sheet open={joinOpen} onClose={() => setJoinOpen(false)} title={t('enterCode')}>
        <input
          autoFocus
          inputMode="text"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          value={code}
          maxLength={8}
          onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
          onKeyDown={(e) => e.key === 'Enter' && joinByCode()}
          placeholder="ABC123"
          dir="ltr"
          className="glass mb-4 w-full rounded-2xl px-4 py-4 text-center font-display text-3xl tracking-[0.4em] uppercase outline-none placeholder:text-white/20 focus:ring-2 focus:ring-neon-blue/60"
        />
        <div className="grid grid-cols-2 gap-3">
          <Button onClick={() => setJoinOpen(false)}>{t('cancel')}</Button>
          <Button variant="neon" disabled={code.length < 4} onClick={joinByCode}>{t('join')}</Button>
        </div>
      </Sheet>
    </div>
  )
}
