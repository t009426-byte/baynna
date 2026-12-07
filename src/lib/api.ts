import { supabase } from './supabase'
import type { AdminQuestion, Category, Kind, Level, MatchResult, NextQuestionResult, Profile, QLevel, RemainingCount, RoomState } from './types'

export class GameError extends Error {
  code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}

const KNOWN = /^[a-z_]+$/

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) {
    const msg = (error.message || '').trim()
    if (!navigator.onLine) throw new GameError('offline')
    throw new GameError(KNOWN.test(msg) ? msg : 'unknown')
  }
  return data as T
}

export const api = {
  serverNow: () => rpc<string>('server_now'),

  saveProfile: (name: string, avatar: string, color: string, lang: string) =>
    rpc<Profile>('save_profile', { p_name: name, p_avatar: avatar, p_color: color, p_lang: lang }),

  createRoom: (categories: Category[], rounds: number, level: Level) =>
    rpc<string>('create_room', { p_categories: categories, p_rounds: rounds, p_level: level }),

  joinRoom: async (code: string) => {
    const res = await rpc<{ ok: boolean; room_id?: string; code?: string; error?: string }>('join_room', { p_code: code })
    if (!res.ok) throw new GameError(res.error || 'unknown')
    return { roomId: res.room_id!, code: res.code! }
  },

  getRoomState: (roomId: string) => rpc<RoomState>('get_room_state', { p_room: roomId }),

  updateSettings: (roomId: string, categories: Category[], rounds: number, level: Level) =>
    rpc<void>('update_settings', { p_room: roomId, p_categories: categories, p_rounds: rounds, p_level: level }),

  setReady: (roomId: string, ready: boolean) => rpc<void>('set_ready', { p_room: roomId, p_ready: ready }),

  submitAnswer: async (roundId: string, content: string, skip = false) => {
    const res = await rpc<{ ok: boolean; error?: string; reason?: string }>('submit_answer', {
      p_round: roundId, p_content: content, p_skip: skip,
    })
    if (!res.ok) throw new GameError(res.reason ? `invalid_${res.reason}` : res.error || 'unknown')
  },

  tick: (roomId: string) => rpc<void>('tick', { p_room: roomId }),

  /** picks + records the next round server-side (idempotent; safe to call from both phones at once) */
  getNextQuestion: (roomId: string, categories?: Category[], levels?: QLevel[]) =>
    rpc<NextQuestionResult>('get_next_question', { p_game_id: roomId, p_categories: categories ?? null, p_levels: levels ?? null }),
  resolveExhausted: (roomId: string, action: 'change' | 'end', categories?: Category[]) =>
    rpc<{ ok: boolean }>('resolve_exhausted', { p_room: roomId, p_action: action, p_categories: categories ?? null }),
  questionCounts: () => rpc<Partial<Record<Category, Partial<Record<QLevel, number>>>>>('question_counts'),
  pressNext: (roundId: string) => rpc<void>('press_next', { p_round: roundId }),
  dispute: (roundId: string) => rpc<void>('dispute_answer', { p_round: roundId }),
  confirmDare: (roundId: string, ok: boolean) => rpc<void>('confirm_dare', { p_round: roundId, p_ok: ok }),
  leaveRoom: (roomId: string) => rpc<void>('leave_room', { p_room: roomId }),
  requestRematch: (roomId: string) => rpc<string | null>('request_rematch', { p_room: roomId }),
  blockUser: (userId: string) => rpc<void>('block_user', { p_user: userId }),
  unblockUser: (userId: string) => rpc<void>('unblock_user', { p_user: userId }),
  reportUser: (userId: string, roomId: string, reason: string, details: string) =>
    rpc<void>('report_user', { p_user: userId, p_room: roomId, p_reason: reason, p_details: details }),

  myHistory: async (): Promise<MatchResult[]> => {
    const { data, error } = await supabase
      .from('match_results')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(25)
    if (error) throw new GameError('unknown')
    return data as MatchResult[]
  },

  myProfile: async (uid: string): Promise<Profile | null> => {
    const { data, error } = await supabase.from('profiles').select('*').eq('id', uid).maybeSingle()
    if (error) throw new GameError('unknown')
    return data as Profile | null
  },

  // ── admin (every RPC re-checks public.admins server-side) ──
  admin: {
    whoami: () => rpc<{ user_id: string; is_admin: boolean }>('admin_whoami'),
    stats: () => rpc<AdminStats>('admin_stats'),
    list: (f: AdminFilter) =>
      rpc<{ total: number; page: number; page_size: number; rows: AdminQuestion[] }>('admin_list_questions', {
        p_search: f.search || null, p_category: f.category || null, p_level: f.level || null,
        p_active: f.active ?? null, p_type: f.type || null, p_sort: f.sort || 'newest',
        p_page: f.page || 1, p_page_size: f.pageSize || 50,
      }),
    upsert: (q: AdminDraft, force = false) =>
      rpc<{ ok: boolean; id?: string; error?: string; matches?: SimilarMatch[] }>('admin_upsert_question', {
        p_id: q.id ?? null, p_content: q.content, p_category: q.category, p_level: q.level, p_answer_type: q.answer_type,
        p_time_limit: q.time_limit ?? null, p_accepted: q.accepted_answers ?? null, p_is_active: q.is_active, p_force: force,
      }),
    setActive: (ids: string[], active: boolean) => rpc<number>('admin_set_active', { p_ids: ids, p_active: active }),
    remove: (id: string) => rpc<{ ok: boolean; error?: string }>('admin_delete_question', { p_id: id }),
    importRows: (rows: unknown[], skipSimilar = true) =>
      rpc<ImportResult>('admin_import_questions', { p_rows: rows, p_skip_similar: skipSimilar }),
    duplicates: (threshold = 0.5, limit = 200) => rpc<DuplicatePair[]>('admin_find_duplicates', { p_threshold: threshold, p_limit: limit }),
  },
}

export interface AdminFilter {
  search?: string; category?: Category | ''; level?: QLevel | ''; active?: boolean | null; type?: Kind | ''
  sort?: 'newest' | 'oldest' | 'most_used' | 'most_skipped' | 'content'; page?: number; pageSize?: number
}
export interface AdminDraft {
  id?: string; content: string; category: Category; level: QLevel; answer_type: Kind
  time_limit?: number | null; accepted_answers?: string[] | null; is_active: boolean
}
export interface SimilarMatch { id: string; content: string; category?: string; similarity: number }
export interface ImportResult {
  received: number; inserted: number
  duplicates: { row: number; content: string; existing: string }[]
  similar: { row: number; content: string; existing: string; similarity: number }[]
  invalid: { row: number; reason: string; content: string }[]
}
export interface DuplicatePair {
  a_id: string; a_content: string; a_category: Category; a_active: boolean; a_used: number
  b_id: string; b_content: string; b_category: Category; b_active: boolean; b_used: number
  similarity: number
}
export interface AdminStats {
  total: number; active: number; rounds: number; games: number
  by_category: { category: Category; level: QLevel; total: number; active: number }[]
  most_used: (Pick<AdminQuestion, 'id' | 'content' | 'category' | 'level' | 'times_used' | 'times_skipped'>)[]
  most_skipped: (Pick<AdminQuestion, 'id' | 'content' | 'category' | 'level' | 'times_used' | 'times_skipped' | 'is_active'> & { skip_rate: number })[]
}
export type { RemainingCount }
