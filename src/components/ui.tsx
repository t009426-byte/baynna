import { AnimatePresence, motion, type HTMLMotionProps } from 'framer-motion'
import { useEffect, useState, type ReactNode } from 'react'
import { COLORS, type ColorKey } from '../lib/types'
import { play } from '../lib/fx'
import { useI18n } from '../i18n'
import { fxSettings } from '../lib/fx'

// ── Background: deep black→purple with drifting neon blobs ──
export function Background() {
  return (
    <div aria-hidden className="grain pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-ink">
      <div className="absolute inset-0 bg-[radial-gradient(120%_80%_at_50%_-10%,#2a1060_0%,#12082b_45%,#07040f_80%)]" />
      <div className="blob absolute -top-24 -start-24 h-80 w-80 rounded-full bg-neon-pink/30" />
      <div className="blob absolute top-1/3 -end-28 h-96 w-96 rounded-full bg-neon-violet/25 [animation-delay:-5s]" />
      <div className="blob absolute -bottom-32 start-1/4 h-96 w-96 rounded-full bg-neon-blue/20 [animation-delay:-9s]" />
      <div className="absolute inset-0 opacity-[0.07] [background-image:linear-gradient(rgba(255,255,255,.6)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,.6)_1px,transparent_1px)] [background-size:44px_44px] [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_75%)]" />
    </div>
  )
}

export function Logo({ size = 'md' }: { size?: 'sm' | 'md' | 'lg' }) {
  const { lang } = useI18n()
  // Large: the full artwork already carries the name «بينّا», so no text is repeated.
  if (size === 'lg') {
    return (
      <div className="inline-flex flex-col items-center gap-2">
        <img
          src="/logo-512.webp" width={144} height={144} alt="بينّا | Baynna"
          className="h-36 w-36 rounded-[32px] shadow-[0_0_40px_rgba(255,62,165,.35),0_0_80px_rgba(0,220,255,.15)] ring-1 ring-white/10"
        />
        <span className="font-display text-[11px] uppercase tracking-[0.35em] text-white/45">Baynna</span>
      </div>
    )
  }
  const px = size === 'md' ? 'h-10 w-10 rounded-xl' : 'h-8 w-8 rounded-lg'
  return (
    <div className="flex items-center gap-2.5">
      <img src="/logo-160.webp" width={40} height={40} alt="" className={`${px} shadow-[0_0_18px_rgba(255,62,165,.45)] ring-1 ring-white/10`} />
      <div className="leading-none">
        <div className={`font-bold ${size === 'md' ? 'text-xl' : 'text-lg'}`}>
          <span className="text-gradient">{lang === 'ar' ? 'بينّا' : 'Baynna'}</span>
        </div>
        {size !== 'sm' && (
          <div className={`mt-1 text-white/45 ${lang === 'ar' ? 'font-display text-[10px] uppercase tracking-[0.3em]' : 'text-xs'}`}>
            {lang === 'ar' ? 'Baynna' : 'بينّا'}
          </div>
        )}
      </div>
    </div>
  )
}

type BtnProps = HTMLMotionProps<'button'> & { variant?: 'neon' | 'glass' | 'ghost' | 'danger'; size?: 'sm' | 'md' | 'lg'; silent?: boolean }
export function Button({ variant = 'glass', size = 'md', className = '', silent, onClick, children, ...rest }: BtnProps) {
  const base = 'relative inline-flex select-none items-center justify-center gap-2 rounded-2xl font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-blue/70'
  const sizes = { sm: 'h-9 px-3 text-sm', md: 'h-12 px-5 text-[15px]', lg: 'h-14 px-6 text-base' }
  const variants = {
    neon: 'btn-neon text-white',
    glass: 'glass text-white hover:bg-white/10',
    ghost: 'text-white/75 hover:text-white hover:bg-white/5',
    danger: 'bg-rose-500/15 text-rose-200 ring-1 ring-rose-400/40 hover:bg-rose-500/25',
  }
  return (
    <motion.button
      whileTap={{ scale: 0.96 }}
      whileHover={{ y: -1 }}
      className={`${base} ${sizes[size]} ${variants[variant]} ${className}`}
      onClick={(e) => { if (!silent) play('tap'); onClick?.(e) }}
      {...rest}
    >
      {children}
    </motion.button>
  )
}

export function Avatar({ emoji, color, size = 56, ring, pulse, dim }: { emoji: string; color: ColorKey; size?: number; ring?: boolean; pulse?: boolean; dim?: boolean }) {
  const c = COLORS[color] ?? COLORS.violet
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      {pulse && <span className="absolute inset-0 animate-ping rounded-full opacity-40" style={{ background: c.solid }} />}
      <div
        className={`relative flex h-full w-full items-center justify-center rounded-full ${dim ? 'opacity-40 grayscale' : ''}`}
        style={{
          background: `linear-gradient(135deg, ${c.from}, ${c.to})`,
          boxShadow: ring ? `0 0 0 2px #0b0618, 0 0 0 4px ${c.solid}, 0 0 28px ${c.solid}90` : `0 8px 24px -8px ${c.solid}aa`,
          fontSize: size * 0.52,
        }}
      >
        <span className="leading-none drop-shadow">{emoji}</span>
      </div>
    </div>
  )
}

export function Chip({ active, onClick, children, className = '' }: { active?: boolean; onClick?: () => void; children: ReactNode; className?: string }) {
  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.95 }}
      onClick={() => { play('tap'); onClick?.() }}
      className={`rounded-2xl px-3 py-2.5 text-start text-sm transition-all ${
        active ? 'bg-gradient-to-br from-neon-pink/25 to-neon-blue/15 text-white ring-1 ring-neon-pink/60 shadow-[0_0_24px_-6px_rgba(255,62,165,.6)]' : 'glass text-white/70 hover:text-white'
      } ${className}`}
    >
      {children}
    </motion.button>
  )
}

/** Bottom sheet on mobile, centered dialog on desktop */
export function Sheet({ open, onClose, children, title }: { open: boolean; onClose: () => void; children: ReactNode; title?: ReactNode }) {
  useEffect(() => {
    if (!open) return
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [open, onClose])
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
          <motion.div
            role="dialog"
            aria-modal
            initial={{ y: 60, opacity: 0, scale: 0.98 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 50, opacity: 0 }}
            transition={{ type: 'spring', damping: 26, stiffness: 320 }}
            className="glass-strong relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-[28px] bg-night/80 p-5 safe-bottom sm:rounded-[28px]"
          >
            <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-white/20 sm:hidden" />
            {title && <h2 className="mb-4 text-lg font-bold">{title}</h2>}
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

export function ConfirmSheet({ open, title, body, confirmText, cancelText, danger, onConfirm, onClose }: {
  open: boolean; title: string; body?: string; confirmText: string; cancelText: string; danger?: boolean; onConfirm: () => void; onClose: () => void
}) {
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      {body && <p className="mb-5 text-white/70">{body}</p>}
      <div className="grid grid-cols-2 gap-3">
        <Button onClick={onClose}>{cancelText}</Button>
        <Button variant={danger ? 'danger' : 'neon'} onClick={onConfirm}>{confirmText}</Button>
      </div>
    </Sheet>
  )
}

export function Spinner({ className = 'h-6 w-6' }: { className?: string }) {
  return <span className={`inline-block animate-spin rounded-full border-2 border-white/20 border-t-neon-pink ${className}`} />
}

export function IconBtn({ label, onClick, children, active }: { label: string; onClick: () => void; children: ReactNode; active?: boolean }) {
  return (
    <motion.button
      whileTap={{ scale: 0.9 }}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`glass flex h-10 min-w-10 items-center justify-center rounded-xl px-2.5 text-sm ${active === false ? 'text-white/40' : 'text-white/90'}`}
    >
      {children}
    </motion.button>
  )
}

/** language + sound + haptics toggles */
export function Toolbar({ extra }: { extra?: ReactNode }) {
  const { t, lang, setLang } = useI18n()
  const [sound, setSound] = useState(fxSettings.sound)
  const [vib, setVib] = useState(fxSettings.haptics)
  return (
    <div className="flex items-center gap-2">
      {extra}
      <IconBtn label={t('sound')} active={sound} onClick={() => { fxSettings.sound = !sound; setSound(!sound); if (!sound) play('pop') }}>
        {sound ? '🔊' : '🔇'}
      </IconBtn>
      {'vibrate' in navigator && (
        <IconBtn label={t('haptics')} active={vib} onClick={() => { fxSettings.haptics = !vib; setVib(!vib); if (!vib) navigator.vibrate?.(30) }}>
          📳
        </IconBtn>
      )}
      <IconBtn label="language" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>
        <span className="font-semibold">{lang === 'ar' ? 'EN' : 'ع'}</span>
      </IconBtn>
    </div>
  )
}
