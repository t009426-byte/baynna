import { motion } from 'framer-motion'

/** Animated ring timer. `remaining`/`total` in ms, driven by the server clock. */
export function CircularTimer({ remaining, total, size = 76 }: { remaining: number; total: number; size?: number }) {
  const r = (size - 10) / 2
  const C = 2 * Math.PI * r
  const frac = Math.max(0, Math.min(1, remaining / total))
  const secs = Math.ceil(Math.max(0, remaining) / 1000)
  const danger = remaining <= 5000
  const warn = remaining <= 10000
  const stroke = danger ? '#fb7185' : warn ? '#fbbf24' : 'url(#timer-grad)'
  return (
    <motion.div
      className="relative"
      style={{ width: size, height: size }}
      animate={danger && remaining > 0 ? { scale: [1, 1.07, 1] } : { scale: 1 }}
      transition={danger ? { repeat: Infinity, duration: 1 } : {}}
    >
      <svg width={size} height={size} className="-rotate-90">
        <defs>
          <linearGradient id="timer-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ff3ea5" />
            <stop offset="1" stopColor="#38d9ff" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} stroke="rgba(255,255,255,.1)" strokeWidth={7} fill="rgba(11,6,24,.55)" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={stroke}
          strokeWidth={7}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={C}
          strokeDashoffset={C * (1 - frac)}
          style={{ transition: 'stroke-dashoffset 120ms linear', filter: `drop-shadow(0 0 6px ${danger ? '#fb7185' : '#ff3ea5'})` }}
        />
      </svg>
      <div className={`absolute inset-0 flex items-center justify-center font-display text-2xl font-bold tabular-nums ${danger ? 'text-rose-300' : 'text-white'}`}>
        {secs}
      </div>
    </motion.div>
  )
}
