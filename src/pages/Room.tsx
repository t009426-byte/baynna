import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Button, Logo, Spinner } from '../components/ui'
import { ProfileSheet } from '../components/ProfileSheet'
import { useI18n } from '../i18n'
import { useSession } from '../hooks/session'
import { useRoom } from '../hooks/useRoom'
import { api, GameError } from '../lib/api'
import Lobby from './room/Lobby'
import Game from './room/Game'
import Results from './room/Results'

export default function RoomPage() {
  const { code = '' } = useParams()
  return <RoomInner key={code} code={code} />
}

function RoomInner({ code }: { code: string }) {
  const { t, tx } = useI18n()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const { status, profile, uid } = useSession()
  const [roomId, setRoomId] = useState<string | null>(null)
  const [joinErr, setJoinErr] = useState<string | null>(null)
  const room = useRoom(roomId, uid)

  // join (or re-enter) the room as soon as we have a profile
  useEffect(() => {
    if (status !== 'ready' || !profile || roomId) return
    let alive = true
    api.joinRoom(code)
      .then((r) => {
        if (!alive) return
        setRoomId(r.roomId)
        localStorage.setItem('cm-last-room', JSON.stringify({ code: r.code, at: Date.now() }))
      })
      .catch((e) => alive && setJoinErr(e instanceof GameError ? e.code : 'unknown'))
    return () => { alive = false }
  }, [status, profile, code, roomId])

  // both accepted a rematch → move to the new room together
  const rematch = room.state?.room.rematch_code
  useEffect(() => {
    if (rematch) nav(`/r/${rematch}`, { replace: true })
  }, [rematch, nav])

  const s = room.state
  const err = joinErr ?? room.error ?? (s?.room.status === 'abandoned' ? 'room_closed' : null)

  if (err) {
    if (err === 'room_closed' || err === 'not_member') localStorage.removeItem('cm-last-room')
    return (
      <Centered>
        <div className="text-6xl">🚪</div>
        <p className="mt-4 text-lg font-semibold">{tx(`err_${err}`) === `err_${err}` ? t('err_unknown') : tx(`err_${err}`)}</p>
        <Button variant="neon" className="mt-6" onClick={() => nav('/')}>{t('home')}</Button>
      </Centered>
    )
  }

  if (status === 'ready' && !profile) {
    return (
      <Centered>
        <Logo size="lg" />
        <p className="mt-6 text-white/70">{t('inviteText', { code })}</p>
        <ProfileSheet open forced onClose={() => {}} />
      </Centered>
    )
  }

  if (!s) {
    return (
      <Centered>
        <Spinner className="h-10 w-10" />
        <p className="mt-4 text-white/60">{t('loading')}</p>
      </Centered>
    )
  }

  return (
    <>
      <ConnBanner conn={room.conn} />
      <AnimatePresence mode="wait">
        <motion.div
          key={s.room.status}
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          transition={{ duration: 0.25 }}
        >
          {s.room.status === 'lobby' && <Lobby room={room} state={s} autoInvite={params.get('invite') === '1'} />}
          {s.room.status === 'playing' && <Game room={room} state={s} />}
          {s.room.status === 'finished' && <Results room={room} state={s} />}
        </motion.div>
      </AnimatePresence>
    </>
  )
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh flex-col items-center justify-center p-6 text-center">{children}</div>
}

function ConnBanner({ conn }: { conn: string }) {
  const { t } = useI18n()
  const [shownBack, setShownBack] = useState(false)
  const [prev, setPrev] = useState(conn)
  useEffect(() => {
    if (prev !== 'online' && conn === 'online') {
      setShownBack(true)
      const id = setTimeout(() => setShownBack(false), 1800)
      setPrev(conn)
      return () => clearTimeout(id)
    }
    setPrev(conn)
  }, [conn]) // eslint-disable-line react-hooks/exhaustive-deps
  const show = conn !== 'online' || shownBack
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          initial={{ y: -40, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -40, opacity: 0 }}
          className={`fixed inset-x-0 top-0 z-[70] mx-auto mt-2 w-fit rounded-full px-4 py-1.5 text-xs font-semibold shadow-lg ${
            conn === 'online' ? 'bg-emerald-500/90 text-white' : 'bg-amber-400/95 text-black'
          }`}
        >
          {conn === 'online' ? t('backOnline') : conn === 'offline' ? `📡 ${t('err_offline')}` : `🔄 ${t('reconnecting')}`}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
