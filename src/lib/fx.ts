// Optional sound effects (synthesised — no audio files) + haptics.
let ctx: AudioContext | null = null
let soundOn = localStorage.getItem('cm-sound') !== 'off'
let hapticsOn = localStorage.getItem('cm-haptics') !== 'off'

export const fxSettings = {
  get sound() { return soundOn },
  set sound(v: boolean) { soundOn = v; localStorage.setItem('cm-sound', v ? 'on' : 'off') },
  get haptics() { return hapticsOn },
  set haptics(v: boolean) { hapticsOn = v; localStorage.setItem('cm-haptics', v ? 'on' : 'off') },
}

function ac() {
  if (!ctx) {
    const C = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!C) return null
    ctx = new C()
  }
  if (ctx.state === 'suspended') void ctx.resume()
  return ctx
}

function tone(freq: number, start: number, dur: number, type: OscillatorType = 'sine', vol = 0.12, slideTo?: number) {
  const a = ac()
  if (!a) return
  const t = a.currentTime + start
  const o = a.createOscillator()
  const g = a.createGain()
  o.type = type
  o.frequency.setValueAtTime(freq, t)
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur)
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(vol, t + 0.012)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  o.connect(g).connect(a.destination)
  o.start(t)
  o.stop(t + dur + 0.02)
}

const SOUNDS = {
  tap: () => tone(660, 0, 0.06, 'triangle', 0.06),
  tick: () => tone(880, 0, 0.09, 'square', 0.05),
  go: () => { tone(523, 0, 0.12, 'triangle'); tone(784, 0.1, 0.22, 'triangle') },
  send: () => tone(420, 0, 0.16, 'sine', 0.1, 900),
  reveal: () => { tone(330, 0, 0.12, 'triangle', 0.08); tone(494, 0.08, 0.16, 'triangle', 0.08) },
  point: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.07, 0.2, 'triangle', 0.1)),
  lose: () => tone(330, 0, 0.35, 'sawtooth', 0.05, 160),
  win: () => [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.11, 0.28, 'triangle', 0.11)),
  join: () => { tone(587, 0, 0.12, 'sine'); tone(880, 0.1, 0.18, 'sine') },
  warn: () => tone(200, 0, 0.12, 'square', 0.04),
  pop: () => tone(900, 0, 0.08, 'sine', 0.08, 1400),
}
export type SoundName = keyof typeof SOUNDS

export function play(name: SoundName) {
  if (!soundOn) return
  try { SOUNDS[name]() } catch { /* ignore */ }
}

export function buzz(pattern: number | number[]) {
  if (!hapticsOn) return
  try { navigator.vibrate?.(pattern) } catch { /* unsupported */ }
}
