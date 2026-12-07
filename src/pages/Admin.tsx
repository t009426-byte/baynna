// لوحة إدارة بنك الأسئلة — كل عملية تمر عبر RPC يتحقق من جدول public.admins في السيرفر
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Chip, ConfirmSheet, Logo, Sheet, Spinner } from '../components/ui'
import { useToast } from '../components/Toast'
import { api, GameError, type AdminDraft, type AdminFilter, type AdminStats, type DuplicatePair, type ImportResult, type SimilarMatch } from '../lib/api'
import { copyText } from '../lib/share'
import { rowsFromFile, toCsv } from '../lib/importFile'
import { CATEGORIES, CATEGORY_EMOJI, QLEVELS, type AdminQuestion, type Category, type Kind, type QLevel } from '../lib/types'

const CAT_AR: Record<Category, string> = { truth: 'صراحة', dare: 'جرأة', meet: 'تعارف', confess: 'اعترافات', fun: 'ضحك', mind: 'سرعة بديهة' }
const LVL_AR: Record<QLevel, string> = { light: 'خفيف', medium: 'متوسط', bold: 'جريء' }
const TYPE_AR: Record<Kind, string> = { text: 'إجابة مكتوبة', action: 'تحدي فعلي', quiz: 'لغز بإجابة' }
const ERR_AR: Record<string, string> = {
  not_admin: 'ما عندك صلاحية مشرف', duplicate: 'السؤال موجود مسبقاً بنفس الصياغة', similar: 'فيه أسئلة مشابهة جداً',
  invalid_content: 'نص السؤال لازم يكون بين 3 و300 حرف', invalid_category: 'فئة غير صحيحة', invalid_level: 'مستوى غير صحيح',
  invalid_type: 'نوع غير صحيح', quiz_needs_answers: 'اللغز يحتاج إجابة صحيحة وحدة على الأقل', invalid_time: 'الوقت لازم بين 5 و120 ثانية',
  question_in_use: 'السؤال انلعب قبل — عطّله بدل الحذف عشان يبقى سجل المباريات سليم', not_found: 'السؤال غير موجود',
  too_many_rows: 'الحد 2000 سؤال في الدفعة', invalid_import: 'صيغة الملف غير صحيحة',
}
const errText = (e: unknown) => (e instanceof GameError ? ERR_AR[e.code] ?? e.code : e instanceof Error ? e.message : 'خطأ غير متوقع')

type Tab = 'questions' | 'stats' | 'import' | 'dupes'

export default function Admin() {
  const [who, setWho] = useState<{ user_id: string; is_admin: boolean } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('questions')
  const load = useCallback(() => { api.admin.whoami().then(setWho).catch((e) => setErr(errText(e))) }, [])
  useEffect(load, [load])

  return (
    <div dir="rtl" lang="ar" className="mx-auto min-h-dvh w-full max-w-6xl px-4 pb-16 safe-top">
      <header className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div className="flex items-center gap-3">
          <Logo size="sm" />
          <span className="rounded-full bg-neon-pink/15 px-3 py-1 text-xs font-semibold text-neon-pink ring-1 ring-neon-pink/40">لوحة الأسئلة</span>
        </div>
        <Link to="/" className="text-sm text-white/60 hover:text-white">↩ رجوع للعبة</Link>
      </header>

      {err && <p className="glass rounded-2xl p-4 text-rose-200">{err}</p>}
      {!who && !err && <div className="flex justify-center py-20"><Spinner className="h-8 w-8" /></div>}
      {who && !who.is_admin && <NotAdmin uid={who.user_id} onRetry={load} />}
      {who?.is_admin && (
        <>
          <nav className="mb-5 flex flex-wrap gap-2">
            {([['questions', '📚 الأسئلة'], ['stats', '📊 الإحصائيات'], ['import', '⬆️ استيراد'], ['dupes', '🧬 التكرار']] as [Tab, string][]).map(([k, label]) => (
              <Chip key={k} active={tab === k} onClick={() => setTab(k)}>{label}</Chip>
            ))}
          </nav>
          {tab === 'questions' && <QuestionsTab />}
          {tab === 'stats' && <StatsTab />}
          {tab === 'import' && <ImportTab />}
          {tab === 'dupes' && <DupesTab />}
        </>
      )}
    </div>
  )
}

function NotAdmin({ uid, onRetry }: { uid: string; onRetry: () => void }) {
  const toast = useToast()
  const sql = `insert into public.admins (user_id) values ('${uid}');`
  return (
    <div className="glass mx-auto max-w-xl rounded-[28px] p-6">
      <h2 className="text-xl font-bold">🔐 هالصفحة للمشرفين</h2>
      <p className="mt-2 text-sm text-white/65">
        عشان تصير مشرف، شغّل هالأمر مرة وحدة في Supabase → SQL Editor (من نفس الجهاز والمتصفح اللي تستخدمه الحين):
      </p>
      <pre dir="ltr" className="mt-4 overflow-x-auto rounded-2xl bg-black/40 p-4 text-xs text-neon-blue">{sql}</pre>
      <div className="mt-4 flex gap-2">
        <Button size="sm" onClick={async () => { await copyText(sql); toast('انسخ ✅', 'success') }}>📋 نسخ الأمر</Button>
        <Button size="sm" variant="neon" onClick={onRetry}>🔄 تحقق مرة ثانية</Button>
      </div>
    </div>
  )
}

// ═════════════ الأسئلة: بحث + فلترة + صفحات + تعديل ═════════════
const EMPTY: AdminDraft = { content: '', category: 'truth', level: 'light', answer_type: 'text', time_limit: null, accepted_answers: null, is_active: true }

function QuestionsTab() {
  const toast = useToast()
  const [f, setF] = useState<AdminFilter>({ search: '', category: '', level: '', type: '', active: null, sort: 'newest', page: 1, pageSize: 50 })
  const [search, setSearch] = useState('')
  const [data, setData] = useState<{ total: number; rows: AdminQuestion[] } | null>(null)
  const [loading, setLoading] = useState(false)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [edit, setEdit] = useState<AdminDraft | null>(null)
  const [del, setDel] = useState<AdminQuestion | null>(null)
  const reqId = useRef(0)

  const load = useCallback(async () => {
    const id = ++reqId.current
    setLoading(true)
    try {
      const res = await api.admin.list(f)
      if (id === reqId.current) setData(res)
    } catch (e) { toast(errText(e), 'error') } finally { if (id === reqId.current) setLoading(false) }
  }, [f, toast])
  useEffect(() => { void load() }, [load])
  // debounced server-side search (normalised: أ/ا, ة/ه … match each other)
  useEffect(() => {
    const t = setTimeout(() => setF((x) => (x.search === search ? x : { ...x, search, page: 1 })), 300)
    return () => clearTimeout(t)
  }, [search])

  const pages = data ? Math.max(1, Math.ceil(data.total / (f.pageSize ?? 50))) : 1
  const set = (patch: Partial<AdminFilter>) => setF((x) => ({ ...x, ...patch, page: patch.page ?? 1 }))

  const toggleActive = async (ids: string[], active: boolean) => {
    try {
      const n = await api.admin.setActive(ids, active)
      toast(`${active ? 'تفعيل' : 'تعطيل'} ${n} سؤال`, 'success')
      setSel(new Set()); void load()
    } catch (e) { toast(errText(e), 'error') }
  }
  const remove = async (q: AdminQuestion) => {
    setDel(null)
    try {
      const r = await api.admin.remove(q.id)
      if (!r.ok) toast(ERR_AR[r.error ?? ''] ?? r.error ?? 'تعذر الحذف', 'error')
      else { toast('انحذف 🗑️', 'success'); void load() }
    } catch (e) { toast(errText(e), 'error') }
  }
  const exportCsv = async () => {
    try {
      const all: AdminQuestion[] = []
      for (let page = 1; ; page++) {
        const res = await api.admin.list({ ...f, page, pageSize: 200 })
        all.push(...res.rows)
        if (all.length >= res.total || res.rows.length === 0) break
      }
      const csv = toCsv(all as unknown as Record<string, unknown>[], ['content', 'category', 'level', 'answer_type', 'time_limit', 'accepted_answers', 'is_active', 'times_used', 'times_skipped'])
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
      a.download = `questions-${new Date().toISOString().slice(0, 10)}.csv`
      a.click()
    } catch (e) { toast(errText(e), 'error') }
  }

  return (
    <section>
      <div className="glass mb-4 grid gap-2 rounded-[24px] p-3 sm:grid-cols-2 lg:grid-cols-6">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="🔎 ابحث في نص السؤال…"
          className="rounded-xl bg-white/5 px-3 py-2.5 outline-none ring-1 ring-white/10 focus:ring-neon-pink/50 lg:col-span-2" />
        <Select value={f.category ?? ''} onChange={(v) => set({ category: v as Category | '' })}
          options={[['', 'كل الفئات'], ...CATEGORIES.map((c) => [c, `${CATEGORY_EMOJI[c]} ${CAT_AR[c]}`] as [string, string])]} />
        <Select value={f.level ?? ''} onChange={(v) => set({ level: v as QLevel | '' })}
          options={[['', 'كل المستويات'], ...QLEVELS.map((l) => [l, LVL_AR[l]] as [string, string])]} />
        <Select value={f.active == null ? '' : String(f.active)} onChange={(v) => set({ active: v === '' ? null : v === 'true' })}
          options={[['', 'الكل'], ['true', '✅ مفعّل'], ['false', '⛔ معطّل']]} />
        <Select value={f.sort ?? 'newest'} onChange={(v) => set({ sort: v as AdminFilter['sort'] })}
          options={[['newest', 'الأحدث'], ['oldest', 'الأقدم'], ['most_used', 'الأكثر استخداماً'], ['most_skipped', 'الأكثر تخطياً'], ['content', 'أبجدي']]} />
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm text-white/60">
          {data ? <>النتائج: <b className="text-white">{data.total.toLocaleString('ar')}</b></> : '…'} {loading && <Spinner className="ms-2 h-4 w-4 align-middle" />}
        </div>
        <div className="flex flex-wrap gap-2">
          {sel.size > 0 && (
            <>
              <Button size="sm" onClick={() => toggleActive([...sel], true)}>✅ تفعيل ({sel.size})</Button>
              <Button size="sm" variant="danger" onClick={() => toggleActive([...sel], false)}>⛔ تعطيل ({sel.size})</Button>
            </>
          )}
          <Button size="sm" onClick={exportCsv}>⬇️ تصدير CSV</Button>
          <Button size="sm" variant="neon" onClick={() => setEdit({ ...EMPTY })}>＋ سؤال جديد</Button>
        </div>
      </div>

      <div className="glass overflow-hidden rounded-[24px]">
        <div className="hidden grid-cols-[2rem_1fr_7rem_5rem_6rem_5rem_9rem] gap-3 border-b border-white/10 px-4 py-2 text-xs text-white/45 md:grid">
          <input type="checkbox" aria-label="تحديد الكل" checked={!!data?.rows.length && data.rows.every((q) => sel.has(q.id))}
            onChange={(e) => setSel(e.target.checked ? new Set(data?.rows.map((q) => q.id)) : new Set())} />
          <span>السؤال</span><span>الفئة</span><span>المستوى</span><span>النوع</span><span>استخدام/تخطي</span><span />
        </div>
        {data?.rows.map((q) => (
          <div key={q.id} className={`grid grid-cols-[2rem_1fr] items-start gap-3 border-b border-white/5 px-4 py-3 md:grid-cols-[2rem_1fr_7rem_5rem_6rem_5rem_9rem] md:items-center ${q.is_active ? '' : 'opacity-50'}`}>
            <input type="checkbox" className="mt-1 md:mt-0" checked={sel.has(q.id)} aria-label="تحديد"
              onChange={(e) => setSel((s) => { const n = new Set(s); if (e.target.checked) n.add(q.id); else n.delete(q.id); return n })} />
            <div className="min-w-0">
              <p className="break-words leading-relaxed">{q.content}</p>
              {q.accepted_answers?.length ? <p className="mt-1 text-xs text-emerald-300/80">🎯 {q.accepted_answers.join(' · ')}</p> : null}
              <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-white/55 md:hidden">
                <span>{CATEGORY_EMOJI[q.category]} {CAT_AR[q.category]}</span>·<span>{LVL_AR[q.level]}</span>·<span>{TYPE_AR[q.answer_type]}</span>·
                <span>▶ {q.times_used} / ⏭ {q.times_skipped}</span>
              </div>
            </div>
            <span className="hidden text-sm md:block">{CATEGORY_EMOJI[q.category]} {CAT_AR[q.category]}</span>
            <span className="hidden text-sm md:block">{LVL_AR[q.level]}</span>
            <span className="hidden text-xs text-white/70 md:block">{TYPE_AR[q.answer_type]} · {q.time_limit}ث</span>
            <span className="hidden font-display text-sm tabular-nums md:block">▶ {q.times_used} · ⏭ {q.times_skipped}</span>
            <div className="col-span-2 flex justify-end gap-1.5 md:col-span-1">
              <Button size="sm" variant="ghost" onClick={() => toggleActive([q.id], !q.is_active)}>{q.is_active ? '⛔' : '✅'}</Button>
              <Button size="sm" variant="ghost" onClick={() => setEdit({ ...q })}>✏️</Button>
              <Button size="sm" variant="ghost" onClick={() => setDel(q)}>🗑️</Button>
            </div>
          </div>
        ))}
        {data && data.rows.length === 0 && <p className="p-8 text-center text-white/50">ما فيه نتائج</p>}
      </div>

      <div className="mt-4 flex items-center justify-center gap-3">
        <Button size="sm" disabled={(f.page ?? 1) <= 1} onClick={() => set({ page: (f.page ?? 1) - 1 })}>→ السابق</Button>
        <span className="text-sm text-white/60">صفحة {f.page} من {pages}</span>
        <Button size="sm" disabled={(f.page ?? 1) >= pages} onClick={() => set({ page: (f.page ?? 1) + 1 })}>التالي ←</Button>
      </div>

      <Editor draft={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void load() }} />
      <ConfirmSheet open={!!del} title="حذف السؤال نهائياً؟" body={del ? `«${del.content}» — الأسئلة اللي انلعبت ما تنحذف، تقدر تعطلها بدالها.` : ''}
        confirmText="احذف" cancelText="إلغاء" danger onConfirm={() => del && remove(del)} onClose={() => setDel(null)} />
    </section>
  )
}

function Select({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}
      className="rounded-xl bg-white/5 px-3 py-2.5 outline-none ring-1 ring-white/10 focus:ring-neon-pink/50 [&>option]:bg-night">
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  )
}

function Editor({ draft, onClose, onSaved }: { draft: AdminDraft | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const [d, setD] = useState<AdminDraft>(EMPTY)
  const [answers, setAnswers] = useState('')
  const [busy, setBusy] = useState(false)
  const [similar, setSimilar] = useState<SimilarMatch[] | null>(null)
  const [dupe, setDupe] = useState<SimilarMatch | null>(null)
  useEffect(() => {
    if (draft) { setD(draft); setAnswers((draft.accepted_answers ?? []).join(' | ')); setSimilar(null); setDupe(null) }
  }, [draft])

  const save = async (force = false) => {
    setBusy(true)
    try {
      const accepted = answers.split(/[|،,]/).map((x) => x.trim()).filter(Boolean)
      const r = await api.admin.upsert({ ...d, accepted_answers: d.answer_type === 'quiz' ? accepted : null }, force)
      if (r.ok) { toast(d.id ? 'انحفظ التعديل ✅' : 'انضاف السؤال ✅', 'success'); onSaved(); return }
      if (r.error === 'similar') { setSimilar(r.matches ?? []); setDupe(null); return }
      if (r.error === 'duplicate') { setDupe(r.matches?.[0] ?? null); setSimilar(null); return }
      toast(ERR_AR[r.error ?? ''] ?? r.error ?? 'تعذر الحفظ', 'error')
    } catch (e) { toast(errText(e), 'error') } finally { setBusy(false) }
  }

  return (
    <Sheet open={!!draft} onClose={onClose} title={d.id ? '✏️ تعديل سؤال' : '＋ سؤال جديد'}>
      <div dir="rtl" className="grid gap-3">
        <textarea value={d.content} onChange={(e) => { setD({ ...d, content: e.target.value }); setSimilar(null); setDupe(null) }} rows={3} maxLength={300}
          placeholder="اكتب السؤال باللهجة الخليجية…" className="rounded-2xl bg-white/5 px-4 py-3 outline-none ring-1 ring-white/10 focus:ring-neon-pink/50" />
        <div className="grid grid-cols-2 gap-2">
          <Select value={d.category} onChange={(v) => setD({ ...d, category: v as Category })} options={CATEGORIES.map((c) => [c, `${CATEGORY_EMOJI[c]} ${CAT_AR[c]}`])} />
          <Select value={d.level} onChange={(v) => setD({ ...d, level: v as QLevel })} options={QLEVELS.map((l) => [l, LVL_AR[l]])} />
          <Select value={d.answer_type} onChange={(v) => setD({ ...d, answer_type: v as Kind, time_limit: null })} options={(['text', 'action', 'quiz'] as Kind[]).map((k) => [k, TYPE_AR[k]])} />
          <label className="flex items-center gap-2 rounded-xl bg-white/5 px-3 ring-1 ring-white/10">
            <span className="text-xs text-white/55">الوقت</span>
            <input type="number" min={5} max={120} value={d.time_limit ?? (d.answer_type === 'action' ? 30 : d.answer_type === 'quiz' ? 15 : 20)}
              onChange={(e) => setD({ ...d, time_limit: Number(e.target.value) })} className="w-full bg-transparent py-2.5 outline-none" />
            <span className="text-xs text-white/55">ث</span>
          </label>
        </div>
        {d.answer_type === 'quiz' && (
          <input value={answers} onChange={(e) => setAnswers(e.target.value)} placeholder="الإجابات المقبولة، افصل بينها بـ |  (مثال: مشط | المشط)"
            className="rounded-xl bg-white/5 px-3 py-2.5 outline-none ring-1 ring-emerald-300/30 focus:ring-emerald-300/60" />
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={d.is_active} onChange={(e) => setD({ ...d, is_active: e.target.checked })} /> مفعّل في اللعبة
        </label>

        {dupe && (
          <div className="rounded-2xl bg-rose-500/10 p-3 text-sm text-rose-200 ring-1 ring-rose-400/30">
            ⛔ نفس السؤال موجود: «{dupe.content}»
          </div>
        )}
        {similar && (
          <div className="rounded-2xl bg-amber-400/10 p-3 text-sm text-amber-100 ring-1 ring-amber-300/30">
            <p className="mb-2 font-semibold">⚠️ فيه أسئلة قريبة جداً من هالسؤال:</p>
            <ul className="grid gap-1">
              {similar.map((m) => <li key={m.id}>• «{m.content}» <span className="text-amber-300/70">({Math.round(m.similarity * 100)}%)</span></li>)}
            </ul>
            <Button size="sm" className="mt-3" disabled={busy} onClick={() => save(true)}>احفظه رغم التشابه</Button>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Button onClick={onClose}>إلغاء</Button>
          <Button variant="neon" disabled={busy || d.content.trim().length < 3} onClick={() => save(false)}>{busy ? <Spinner className="h-4 w-4" /> : '💾 حفظ'}</Button>
        </div>
      </div>
    </Sheet>
  )
}

// ═════════════ الإحصائيات ═════════════
function StatsTab() {
  const toast = useToast()
  const [s, setS] = useState<AdminStats | null>(null)
  const load = useCallback(() => { api.admin.stats().then(setS).catch((e) => toast(errText(e), 'error')) }, [toast])
  useEffect(load, [load])
  const grid = useMemo(() => {
    const m = new Map<string, { total: number; active: number }>()
    s?.by_category.forEach((x) => m.set(`${x.category}/${x.level}`, x))
    return m
  }, [s])
  if (!s) return <div className="flex justify-center py-16"><Spinner className="h-8 w-8" /></div>

  return (
    <section className="grid gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[['📚', 'كل الأسئلة', s.total], ['✅', 'المفعّلة', s.active], ['🎮', 'مباريات لعبت', s.games], ['🔁', 'جولات لعبت', s.rounds]].map(([e, l, n]) => (
          <div key={l as string} className="glass rounded-[24px] p-4">
            <div className="text-2xl">{e}</div>
            <div className="mt-1 font-display text-3xl font-bold tabular-nums">{Number(n).toLocaleString('ar')}</div>
            <div className="text-xs text-white/55">{l}</div>
          </div>
        ))}
      </div>

      <div className="glass overflow-x-auto rounded-[24px] p-4">
        <h3 className="mb-3 font-bold">التوزيع حسب الفئة والمستوى <span className="text-xs font-normal text-white/50">(مفعّل / الكل)</span></h3>
        <table className="w-full min-w-[28rem] text-sm">
          <thead><tr className="text-white/50"><th className="py-1 text-start">الفئة</th>{QLEVELS.map((l) => <th key={l}>{LVL_AR[l]}</th>)}<th>المجموع</th></tr></thead>
          <tbody>
            {CATEGORIES.map((c) => {
              const cells = QLEVELS.map((l) => grid.get(`${c}/${l}`) ?? { total: 0, active: 0 })
              return (
                <tr key={c} className="border-t border-white/5">
                  <td className="py-2">{CATEGORY_EMOJI[c]} {CAT_AR[c]}</td>
                  {cells.map((x, i) => <td key={i} className="text-center tabular-nums">{x.active} / {x.total}</td>)}
                  <td className="text-center font-bold tabular-nums">{cells.reduce((a, x) => a + x.total, 0)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="glass rounded-[24px] p-4">
          <h3 className="mb-3 font-bold">🔥 الأكثر استخداماً</h3>
          {s.most_used.length === 0 && <p className="text-sm text-white/50">ما انلعب شي للحين</p>}
          <ol className="grid gap-2 text-sm">
            {s.most_used.map((q) => (
              <li key={q.id} className="flex justify-between gap-3"><span>{CATEGORY_EMOJI[q.category]} {q.content}</span><b className="shrink-0 tabular-nums">▶ {q.times_used}</b></li>
            ))}
          </ol>
        </div>
        <div className="glass rounded-[24px] p-4">
          <h3 className="mb-3 font-bold">⏭️ الأكثر تخطياً <span className="text-xs font-normal text-white/50">(مرشح للمراجعة)</span></h3>
          {s.most_skipped.length === 0 && <p className="text-sm text-white/50">محد تخطى أي سؤال للحين</p>}
          <ol className="grid gap-2 text-sm">
            {s.most_skipped.map((q) => (
              <li key={q.id} className={`flex items-center justify-between gap-3 ${q.is_active ? '' : 'opacity-50'}`}>
                <span>{CATEGORY_EMOJI[q.category]} {q.content}</span>
                <span className="flex shrink-0 items-center gap-2">
                  <b className="tabular-nums text-amber-200">⏭ {q.times_skipped} <span className="text-[10px] text-white/50">({Math.round(q.skip_rate * 100)}%)</span></b>
                  {q.is_active && (
                    <Button size="sm" variant="ghost" onClick={async () => { await api.admin.setActive([q.id], false); toast('تعطل ⛔', 'success'); load() }}>⛔</Button>
                  )}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  )
}

// ═════════════ الاستيراد الجماعي ═════════════
function ImportTab() {
  const toast = useToast()
  const [rows, setRows] = useState<unknown[] | null>(null)
  const [fileName, setFileName] = useState('')
  const [skipSimilar, setSkipSimilar] = useState(true)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [result, setResult] = useState<ImportResult | null>(null)

  const onFile = async (file: File) => {
    setResult(null)
    try {
      const parsed = rowsFromFile(file.name, await file.text())
      setRows(parsed); setFileName(file.name)
    } catch (e) { setRows(null); toast(errText(e), 'error') }
  }
  const run = async () => {
    if (!rows) return
    setBusy(true); setProgress(0)
    const total: ImportResult = { received: 0, inserted: 0, duplicates: [], similar: [], invalid: [] }
    try {
      for (let i = 0; i < rows.length; i += 500) {
        const r = await api.admin.importRows(rows.slice(i, i + 500), skipSimilar)
        const shift = <T extends { row: number }>(xs: T[]) => xs.map((x) => ({ ...x, row: x.row + i }))
        total.received += r.received; total.inserted += r.inserted
        total.duplicates.push(...shift(r.duplicates)); total.similar.push(...shift(r.similar)); total.invalid.push(...shift(r.invalid))
        setProgress(Math.min(rows.length, i + 500))
      }
      setResult(total)
      toast(`انضاف ${total.inserted} سؤال ✅`, 'success')
    } catch (e) { toast(errText(e), 'error') } finally { setBusy(false) }
  }
  const sample = 'content,category,level,answer_type,time_limit,accepted_answers\n"شنو أكثر شي يضحكك؟",fun,light,text,20,\n"شي يطير بلا جناح؟",mind,medium,quiz,15,الدخان|الريحة'

  return (
    <section className="grid gap-4 lg:grid-cols-2">
      <div className="glass rounded-[24px] p-5">
        <h3 className="font-bold">⬆️ استيراد من CSV أو JSON</h3>
        <p className="mt-2 text-sm text-white/60">الأعمدة: <code dir="ltr">content, category, level, answer_type, time_limit, accepted_answers, is_active</code>. الفئة والمستوى تقبل بالعربي (صراحة، جريء…) أو بالإنجليزي. الإجابات المقبولة للألغاز تفصلها بـ <code>|</code>.</p>
        <pre dir="ltr" className="mt-3 overflow-x-auto rounded-xl bg-black/40 p-3 text-[11px] text-white/70">{sample}</pre>
        <label className="mt-4 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-white/15 p-6 text-center hover:border-neon-pink/50">
          <span className="text-3xl">📄</span>
          <span className="text-sm">{fileName ? `${fileName} — ${rows?.length ?? 0} صف` : 'اختر ملف .csv أو .json'}</span>
          <input type="file" accept=".csv,.json,text/csv,application/json" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
        </label>
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={skipSimilar} onChange={(e) => setSkipSimilar(e.target.checked)} />
          تخطَّ الأسئلة المشابهة جداً للموجودة (تشابه ≥ 75%)
        </label>
        <Button variant="neon" size="lg" className="mt-4 w-full" disabled={!rows?.length || busy} onClick={run}>
          {busy ? `جاري الاستيراد… ${progress}/${rows?.length}` : `استورد ${rows?.length ?? 0} سؤال`}
        </Button>
        <p className="mt-2 text-center text-xs text-white/45">يتم الاستيراد على دفعات (500 لكل دفعة) — يتحمل آلاف الأسئلة.</p>
      </div>

      <div className="glass rounded-[24px] p-5">
        <h3 className="font-bold">📋 النتيجة</h3>
        {!result && <p className="mt-3 text-sm text-white/50">بتظهر هنا بعد الاستيراد.</p>}
        {result && (
          <div className="mt-3 grid gap-3 text-sm">
            <div className="grid grid-cols-4 gap-2 text-center">
              {[['المستلم', result.received, ''], ['انضاف', result.inserted, 'text-emerald-300'], ['مكرر', result.duplicates.length, 'text-amber-200'], ['مرفوض', result.invalid.length + result.similar.length, 'text-rose-300']].map(([l, n, c]) => (
                <div key={l as string} className="rounded-xl bg-white/5 p-2"><div className={`font-display text-xl font-bold ${c}`}>{n}</div><div className="text-[11px] text-white/50">{l}</div></div>
              ))}
            </div>
            <ResultList title="مكرر (نفس الصياغة)" items={result.duplicates.map((x) => `صف ${x.row}: «${x.content}» = «${x.existing}»`)} />
            <ResultList title="مشابه جداً" items={result.similar.map((x) => `صف ${x.row}: «${x.content}» ≈ «${x.existing}» (${Math.round(x.similarity * 100)}%)`)} />
            <ResultList title="غير صالح" items={result.invalid.map((x) => `صف ${x.row}: ${ERR_AR[x.reason] ?? x.reason} — «${x.content}»`)} />
          </div>
        )}
      </div>
    </section>
  )
}

function ResultList({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null
  return (
    <details className="rounded-xl bg-white/5 p-3">
      <summary className="cursor-pointer font-semibold">{title} ({items.length})</summary>
      <ul className="mt-2 grid max-h-60 gap-1 overflow-y-auto text-xs text-white/70">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </details>
  )
}

// ═════════════ كشف التكرار ═════════════
function DupesTab() {
  const toast = useToast()
  const [threshold, setThreshold] = useState(0.5)
  const [pairs, setPairs] = useState<DuplicatePair[] | null>(null)
  const [busy, setBusy] = useState(false)
  const scan = useCallback(async () => {
    setBusy(true)
    try { setPairs(await api.admin.duplicates(threshold, 300)) } catch (e) { toast(errText(e), 'error') } finally { setBusy(false) }
  }, [threshold, toast])
  useEffect(() => { void scan() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const deactivate = async (id: string) => {
    try { await api.admin.setActive([id], false); toast('تعطل ⛔', 'success'); void scan() } catch (e) { toast(errText(e), 'error') }
  }

  return (
    <section>
      <div className="glass mb-4 flex flex-wrap items-center gap-4 rounded-[24px] p-4">
        <div className="flex-1">
          <h3 className="font-bold">🧬 كشف الأسئلة المتشابهة</h3>
          <p className="text-xs text-white/55">المقارنة على النص بعد توحيد الهمزات والتاء المربوطة وحذف التشكيل والرموز. التطابق التام ممنوع أصلاً في قاعدة البيانات.</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          نسبة التشابه ≥ <b className="w-10 tabular-nums">{Math.round(threshold * 100)}%</b>
          <input type="range" min={0.3} max={0.95} step={0.05} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} />
        </label>
        <Button variant="neon" disabled={busy} onClick={scan}>{busy ? <Spinner className="h-4 w-4" /> : 'افحص'}</Button>
      </div>
      {pairs && pairs.length === 0 && <p className="glass rounded-2xl p-6 text-center text-emerald-200">✨ ما فيه أسئلة متشابهة بهالنسبة</p>}
      <div className="grid gap-3">
        {pairs?.map((p) => (
          <div key={`${p.a_id}${p.b_id}`} className="glass rounded-[20px] p-4">
            <div className="mb-2 text-xs text-amber-200">تشابه {Math.round(p.similarity * 100)}%</div>
            <div className="grid gap-2 md:grid-cols-2">
              {([['a', p.a_id, p.a_content, p.a_category, p.a_active, p.a_used], ['b', p.b_id, p.b_content, p.b_category, p.b_active, p.b_used]] as const).map(([k, id, content, cat, active, used]) => (
                <div key={k} className={`flex items-start justify-between gap-2 rounded-xl bg-white/5 p-3 text-sm ${active ? '' : 'opacity-50'}`}>
                  <span>{CATEGORY_EMOJI[cat]} {content} <span className="text-[11px] text-white/45">▶ {used}</span></span>
                  {active && <Button size="sm" variant="ghost" onClick={() => deactivate(id)}>⛔</Button>}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
