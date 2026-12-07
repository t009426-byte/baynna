import { useState } from 'react'
import { motion } from 'framer-motion'
import { Avatar, Button, Sheet } from './ui'
import { useI18n, useErr } from '../i18n'
import { useSession } from '../hooks/session'
import { useToast } from './Toast'
import { api } from '../lib/api'
import { AVATARS, COLORS, type ColorKey } from '../lib/types'

export function ProfileSheet({ open, onClose, onSaved, forced }: { open: boolean; onClose: () => void; onSaved?: () => void; forced?: boolean }) {
  const { t, lang } = useI18n()
  const errMsg = useErr()
  const toast = useToast()
  const { profile, setProfile } = useSession()
  const [name, setName] = useState(profile?.display_name ?? '')
  const [avatar, setAvatar] = useState(profile?.avatar ?? AVATARS[Math.floor(Math.random() * 8)])
  const [color, setColor] = useState<ColorKey>(profile?.color ?? 'violet')
  const [busy, setBusy] = useState(false)

  const save = async () => {
    if (!name.trim()) return toast(t('err_invalid_name'), 'error')
    setBusy(true)
    try {
      const p = await api.saveProfile(name.trim(), avatar, color, lang)
      setProfile(p)
      onSaved?.()
      onClose()
    } catch (e) {
      toast(errMsg(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open={open} onClose={forced ? () => {} : onClose}>
      <div className="mb-5 flex flex-col items-center text-center">
        <motion.div key={avatar + color} initial={{ scale: 0.7, rotate: -10 }} animate={{ scale: 1, rotate: 0 }}>
          <Avatar emoji={avatar} color={color} size={88} ring />
        </motion.div>
        <h2 className="mt-4 text-xl font-bold">{t('profileTitle')}</h2>
        <p className="mt-1 text-sm text-white/60">{t('profileSub')}</p>
      </div>
      <input
        autoFocus
        value={name}
        maxLength={20}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && save()}
        placeholder={t('namePh')}
        className="glass mb-5 h-13 w-full rounded-2xl px-4 py-3.5 text-lg outline-none placeholder:text-white/35 focus:ring-2 focus:ring-neon-pink/60"
      />
      <div className="mb-2 text-xs font-medium text-white/55">{t('pickAvatar')}</div>
      <div className="mb-5 grid grid-cols-8 gap-2">
        {AVATARS.map((a) => (
          <button
            key={a}
            onClick={() => setAvatar(a)}
            className={`flex aspect-square items-center justify-center rounded-xl text-2xl transition ${a === avatar ? 'bg-white/15 ring-2 ring-neon-pink' : 'bg-white/5 hover:bg-white/10'}`}
          >
            {a}
          </button>
        ))}
      </div>
      <div className="mb-2 text-xs font-medium text-white/55">{t('pickColor')}</div>
      <div className="mb-6 flex gap-3">
        {(Object.keys(COLORS) as ColorKey[]).map((c) => (
          <button
            key={c}
            aria-label={c}
            onClick={() => setColor(c)}
            className={`h-9 w-9 rounded-full transition ${c === color ? 'scale-110 ring-2 ring-white ring-offset-2 ring-offset-night' : 'opacity-70'}`}
            style={{ background: `linear-gradient(135deg, ${COLORS[c].from}, ${COLORS[c].to})` }}
          />
        ))}
      </div>
      <Button variant="neon" size="lg" className="w-full" disabled={busy || !name.trim()} onClick={save}>
        {forced ? t('letsGo') : t('save')} ✨
      </Button>
    </Sheet>
  )
}
