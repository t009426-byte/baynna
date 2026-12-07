import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { DICTS, type DictKey } from './dict'

export type Lang = 'ar' | 'en'

interface I18n {
  lang: Lang
  dir: 'rtl' | 'ltr'
  t: (key: DictKey, vars?: Record<string, string | number>) => string
  tx: (key: string, vars?: Record<string, string | number>) => string
  setLang: (l: Lang) => void
}

const Ctx = createContext<I18n | null>(null)

function initialLang(): Lang {
  const saved = localStorage.getItem('cm-lang')
  if (saved === 'ar' || saved === 'en') return saved
  return navigator.language?.toLowerCase().startsWith('ar') ? 'ar' : navigator.language ? 'en' : 'ar'
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang)

  useEffect(() => {
    document.documentElement.lang = lang
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'
  }, [lang])

  const setLang = useCallback((l: Lang) => {
    localStorage.setItem('cm-lang', l)
    setLangState(l)
  }, [])

  const tx = useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      const d = DICTS[lang] as Record<string, string>
      let s = d[key] ?? (DICTS.en as Record<string, string>)[key] ?? key
      if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v))
      return s
    },
    [lang],
  )

  const value = useMemo<I18n>(
    () => ({ lang, dir: lang === 'ar' ? 'rtl' : 'ltr', t: tx as I18n['t'], tx, setLang }),
    [lang, tx, setLang],
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useI18n() {
  const c = useContext(Ctx)
  if (!c) throw new Error('I18nProvider missing')
  return c
}

/** error code → translated message */
export function useErr() {
  const { tx } = useI18n()
  return (e: unknown) => {
    const code = (e as { code?: string })?.code ?? 'unknown'
    const k = `err_${code}`
    const msg = tx(k)
    return msg === k ? tx('err_unknown') : msg
  }
}
