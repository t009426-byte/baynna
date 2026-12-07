import { useState } from 'react'
import { Button, ConfirmSheet, Sheet } from './ui'
import { useI18n, useErr } from '../i18n'
import { useToast } from './Toast'
import { api } from '../lib/api'
import type { PlayerState } from '../lib/types'

const REASONS = ['abuse', 'inappropriate', 'spam', 'cheating', 'other'] as const

/** Opponent menu: report + block */
export function SafetyMenu({ opp, roomId, onBlocked }: { opp: PlayerState; roomId: string; onBlocked: () => void }) {
  const { t } = useI18n()
  const errMsg = useErr()
  const toast = useToast()
  const [menu, setMenu] = useState(false)
  const [report, setReport] = useState(false)
  const [block, setBlock] = useState(false)
  const [reason, setReason] = useState<(typeof REASONS)[number]>('abuse')
  const [details, setDetails] = useState('')
  const [busy, setBusy] = useState(false)

  const sendReport = async () => {
    setBusy(true)
    try {
      await api.reportUser(opp.user_id, roomId, reason, details)
      toast(t('reportSent'), 'success')
      setReport(false)
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const doBlock = async () => {
    try {
      await api.blockUser(opp.user_id)
      toast(t('blocked'), 'success')
      setBlock(false)
      onBlocked()
    } catch (e) { toast(errMsg(e), 'error') }
  }

  return (
    <>
      <button aria-label="menu" onClick={() => setMenu(true)} className="glass flex h-10 w-10 items-center justify-center rounded-xl text-lg text-white/80">⋯</button>
      <Sheet open={menu} onClose={() => setMenu(false)} title={`${opp.avatar} ${opp.name}`}>
        <p className="mb-4 text-sm text-white/55">🔒 {t('privacyNote')}</p>
        <div className="grid gap-3">
          <Button onClick={() => { setMenu(false); setReport(true) }}>🚩 {t('report')}</Button>
          <Button variant="danger" onClick={() => { setMenu(false); setBlock(true) }}>⛔ {t('block')}</Button>
        </div>
      </Sheet>
      <Sheet open={report} onClose={() => setReport(false)} title={t('reportTitle', { name: opp.name })}>
        <div className="mb-4 grid gap-2">
          {REASONS.map((r) => (
            <label key={r} className={`glass flex cursor-pointer items-center gap-3 rounded-2xl px-4 py-3 ${reason === r ? 'ring-1 ring-neon-pink/70' : ''}`}>
              <input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} className="accent-pink-500" />
              <span>{t(`reason_${r}`)}</span>
            </label>
          ))}
        </div>
        <textarea
          value={details}
          onChange={(e) => setDetails(e.target.value.slice(0, 500))}
          placeholder={t('detailsPh')}
          rows={3}
          className="glass mb-4 w-full resize-none rounded-2xl p-3 outline-none placeholder:text-white/35"
        />
        <Button variant="neon" className="w-full" disabled={busy} onClick={sendReport}>{t('submitReport')}</Button>
      </Sheet>
      <ConfirmSheet
        open={block}
        danger
        title={t('blockTitle', { name: opp.name })}
        body={t('blockBody')}
        confirmText={t('block')}
        cancelText={t('cancel')}
        onConfirm={doBlock}
        onClose={() => setBlock(false)}
      />
    </>
  )
}
