// Parses an uploaded question file (CSV or JSON) into plain row objects for admin_import_questions.
// CSV: header row required — content,category,level,answer_type,time_limit,accepted_answers,is_active
//      quoted fields ("…", "" for a quote) and CRLF are supported; accepted answers separated by |
// JSON: an array of objects with the same keys (accepted_answers may be an array or a "a|b" string)

export interface ImportRow {
  content: string
  category: string
  level: string
  answer_type?: string
  time_limit?: string | number
  accepted_answers?: string | string[]
  is_active?: string | boolean
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  const s = text.replace(/^﻿/, '')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++ } else inQuotes = false
      } else field += c
    } else if (c === '"') inQuotes = true
    else if (c === ',' || c === '\t') { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++
      row.push(field); field = ''
      if (row.some((f) => f.trim() !== '')) rows.push(row)
      row = []
    } else field += c
  }
  row.push(field)
  if (row.some((f) => f.trim() !== '')) rows.push(row)
  return rows
}

const ALIASES: Record<string, keyof ImportRow> = {
  content: 'content', question: 'content', text: 'content', 'السؤال': 'content', 'النص': 'content',
  category: 'category', 'الفئة': 'category', 'الفئه': 'category',
  level: 'level', 'المستوى': 'level',
  answer_type: 'answer_type', type: 'answer_type', 'النوع': 'answer_type',
  time_limit: 'time_limit', time: 'time_limit', 'الوقت': 'time_limit',
  accepted_answers: 'accepted_answers', answers: 'accepted_answers', 'الإجابات': 'accepted_answers', 'الاجابات': 'accepted_answers',
  is_active: 'is_active', active: 'is_active', 'مفعل': 'is_active',
}

export function rowsFromFile(name: string, text: string): ImportRow[] {
  const trimmed = text.trim()
  if (name.toLowerCase().endsWith('.json') || trimmed.startsWith('[')) {
    const data = JSON.parse(trimmed)
    if (!Array.isArray(data)) throw new Error('JSON must be an array of questions')
    return data as ImportRow[]
  }
  const table = parseCsv(text)
  if (table.length < 2) throw new Error('CSV needs a header row and at least one question')
  const header = table[0].map((h) => ALIASES[h.trim().toLowerCase()] ?? null)
  if (!header.includes('content')) throw new Error('CSV header must contain a "content" column')
  return table.slice(1).map((cells) => {
    const o: Record<string, string> = {}
    header.forEach((key, i) => { if (key) o[key] = (cells[i] ?? '').trim() })
    if (o.is_active === '') delete o.is_active
    if (o.time_limit === '') delete o.time_limit
    return o as unknown as ImportRow
  })
}

export function toCsv(rows: Record<string, unknown>[], cols: string[]): string {
  const esc = (v: unknown) => {
    const s = Array.isArray(v) ? v.join('|') : v == null ? '' : String(v)
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n')
}
