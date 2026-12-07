// Instant client-side feedback. The server re-validates everything (public._answer_problem).
const EMOJI_ONLY = /^[\p{Extended_Pictographic}‍️←-⇿⌀-⏿☀-➿⬀-⯿]+$/u
const MASH = /(asdf|sdfg|dfgh|fghj|ghjk|hjkl|qwer|wert|erty|rtyu|tyui|yuio|uiop|zxcv|xcvb|cvbn|vbnm|شسيب|سيبل|يبلا|بلات|ضصثق|صثقف|ثقفغ|قفغع|ئءؤر|ءؤرلا)/

export function answerProblem(raw: string): string | null {
  const t = raw.trim()
  if (!t) return 'empty'
  const ns = t.replace(/\s/g, '')
  if (EMOJI_ONLY.test(ns)) return null
  const letters = t.replace(/[^\p{L}]/gu, '')
  if (!letters && !/[0-9٠-٩]/.test(t)) return 'no_letters'
  if ([...ns].length < 2) return 'too_short'
  if ([...ns].length >= 3 && /^(.)\1+$/u.test(ns)) return 'gibberish'
  if (MASH.test(ns.toLowerCase())) return 'gibberish'
  if (t.toLowerCase().split(/[^a-z]+/).some((w) => w.length >= 6 && !/[aeiouy]/.test(w))) return 'gibberish'
  return null
}
