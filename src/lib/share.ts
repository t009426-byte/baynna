import { COLORS, type ColorKey } from './types'

export const roomLink = (code: string) => `${location.origin}/r/${code}`

export async function shareInvite(code: string, text: string): Promise<'shared' | 'copied' | 'cancelled'> {
  const url = roomLink(code)
  if (navigator.share) {
    try {
      await navigator.share({ title: 'بينّا | Baynna', text, url })
      return 'shared'
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled'
    }
  }
  await copyText(`${text}\n${url}`)
  return 'copied'
}

export function whatsappLink(code: string, text: string) {
  return `https://wa.me/?text=${encodeURIComponent(`${text}\n${roomLink(code)}`)}`
}

export async function copyText(s: string) {
  try {
    await navigator.clipboard.writeText(s)
  } catch {
    const ta = document.createElement('textarea')
    ta.value = s
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
  }
}

// ── Result card (image) — contains scores & badges only, never anyone's answers ──
export interface CardData {
  title: string
  subtitle: string
  me: { name: string; avatar: string; score: number; color: ColorKey }
  opp: { name: string; avatar: string; score: number; color: ColorKey }
  badges: string[]
  footer: string
  rtl: boolean
}

export async function renderResultCard(d: CardData): Promise<Blob> {
  const W = 1080, H = 1350
  const c = document.createElement('canvas')
  c.width = W; c.height = H
  const g = c.getContext('2d')!
  await document.fonts?.ready

  const bg = g.createLinearGradient(0, 0, W, H)
  bg.addColorStop(0, '#1a0b3a'); bg.addColorStop(0.55, '#0b0618'); bg.addColorStop(1, '#07040f')
  g.fillStyle = bg; g.fillRect(0, 0, W, H)
  const blob = (x: number, y: number, r: number, col: string) => {
    const rg = g.createRadialGradient(x, y, 0, x, y, r)
    rg.addColorStop(0, col); rg.addColorStop(1, 'transparent')
    g.fillStyle = rg; g.fillRect(0, 0, W, H)
  }
  blob(160, 200, 520, 'rgba(255,62,165,.35)')
  blob(950, 1100, 560, 'rgba(56,217,255,.28)')
  blob(900, 300, 380, 'rgba(168,85,247,.30)')

  // glass panel
  g.save()
  roundRect(g, 70, 250, W - 140, 820, 56)
  g.fillStyle = 'rgba(255,255,255,.06)'; g.fill()
  g.strokeStyle = 'rgba(255,255,255,.16)'; g.lineWidth = 2; g.stroke()
  g.restore()

  g.textAlign = 'center'; g.direction = d.rtl ? 'rtl' : 'ltr'
  g.fillStyle = '#fff'
  g.font = '700 62px "Readex Pro", sans-serif'
  g.fillText('بينّا | Baynna', W / 2, 150)

  const grad = g.createLinearGradient(200, 0, 880, 0)
  grad.addColorStop(0, '#ff3ea5'); grad.addColorStop(0.5, '#a855f7'); grad.addColorStop(1, '#38d9ff')
  g.fillStyle = grad
  g.font = '700 84px "Readex Pro", sans-serif'
  g.fillText(d.title, W / 2, 370)
  g.fillStyle = 'rgba(255,255,255,.7)'
  g.font = '400 38px "Readex Pro", sans-serif'
  g.fillText(d.subtitle, W / 2, 440)

  const left = d.rtl ? d.opp : d.me
  const right = d.rtl ? d.me : d.opp
  const player = (p: CardData['me'], x: number) => {
    const col = COLORS[p.color] ?? COLORS.violet
    g.save()
    g.beginPath(); g.arc(x, 620, 120, 0, Math.PI * 2)
    const pg = g.createLinearGradient(x - 120, 500, x + 120, 740)
    pg.addColorStop(0, col.from); pg.addColorStop(1, col.to)
    g.fillStyle = pg; g.shadowColor = col.solid; g.shadowBlur = 60; g.fill()
    g.restore()
    g.font = '120px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'
    g.textBaseline = 'middle'; g.fillStyle = '#fff'
    g.fillText(p.avatar, x, 628)
    g.textBaseline = 'alphabetic'
    g.font = '600 44px "Readex Pro", sans-serif'
    g.fillText(p.name.slice(0, 14), x, 800)
    g.font = '700 120px "Space Grotesk","Readex Pro", sans-serif'
    g.fillText(String(p.score), x, 940)
  }
  player(left, 300)
  player(right, W - 300)
  g.fillStyle = 'rgba(255,255,255,.45)'
  g.font = '700 64px "Space Grotesk", sans-serif'
  g.fillText('VS', W / 2, 640)

  // badges
  g.font = '500 36px "Readex Pro","Apple Color Emoji",sans-serif'
  g.fillStyle = '#fff'
  const line = d.badges.slice(0, 3).join('   ·   ')
  if (line) g.fillText(line, W / 2, 1020)

  g.fillStyle = 'rgba(255,255,255,.75)'
  g.font = '500 40px "Readex Pro", sans-serif'
  g.fillText(d.footer, W / 2, 1190)
  g.fillStyle = 'rgba(255,255,255,.4)'
  g.font = '400 30px "Readex Pro", sans-serif'
  g.fillText(location.host, W / 2, 1250)

  return await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/png'))
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath()
  g.moveTo(x + r, y)
  g.arcTo(x + w, y, x + w, y + h, r)
  g.arcTo(x + w, y + h, x, y + h, r)
  g.arcTo(x, y + h, x, y, r)
  g.arcTo(x, y, x + w, y, r)
  g.closePath()
}

export async function shareImage(blob: Blob, text: string): Promise<'shared' | 'downloaded'> {
  const file = new File([blob], 'baynna-result.png', { type: 'image/png' })
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text })
      return 'shared'
    } catch { /* fall through to download */ }
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'baynna-result.png'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  return 'downloaded'
}
