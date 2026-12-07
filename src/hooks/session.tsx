import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { supabase } from '../lib/supabase'
import { api } from '../lib/api'
import { syncClock } from '../lib/clock'
import type { Profile } from '../lib/types'

interface Session {
  status: 'loading' | 'ready' | 'error'
  error: string | null
  uid: string | null
  profile: Profile | null
  setProfile: (p: Profile) => void
  refreshProfile: () => Promise<void>
  retry: () => void
}

const Ctx = createContext<Session | null>(null)

/** Guest-first auth: Supabase anonymous sign-in — no email, no password, nothing to install. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Session['status']>('loading')
  const [error, setError] = useState<string | null>(null)
  const [uid, setUid] = useState<string | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)

  const init = useCallback(async () => {
    setStatus('loading')
    setError(null)
    try {
      let { data: { session } } = await supabase.auth.getSession()
      if (!session) {
        const { data, error: err } = await supabase.auth.signInAnonymously()
        if (err) {
          setError(/anonymous/i.test(err.message) || err.code === 'anonymous_provider_disabled' ? 'anon_disabled' : navigator.onLine ? 'unknown' : 'offline')
          setStatus('error')
          return
        }
        session = data.session
      }
      const id = session!.user.id
      setUid(id)
      try {
        setProfile(await api.myProfile(id))
      } catch {
        // stale session (e.g. user removed) → start fresh
        await supabase.auth.signOut()
        const { data, error: err } = await supabase.auth.signInAnonymously()
        if (err || !data.user) throw err
        setUid(data.user.id)
        setProfile(null)
      }
      setStatus('ready')
      void syncClock(true)
    } catch {
      setError(navigator.onLine ? 'unknown' : 'offline')
      setStatus('error')
    }
  }, [])

  useEffect(() => { void init() }, [init])

  const refreshProfile = useCallback(async () => {
    if (uid) setProfile(await api.myProfile(uid))
  }, [uid])

  return (
    <Ctx.Provider value={{ status, error, uid, profile, setProfile, refreshProfile, retry: init }}>
      {children}
    </Ctx.Provider>
  )
}

export function useSession() {
  const c = useContext(Ctx)
  if (!c) throw new Error('SessionProvider missing')
  return c
}
