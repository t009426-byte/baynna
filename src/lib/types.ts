export type Category = 'truth' | 'dare' | 'meet' | 'fun' | 'mind' | 'confess'
export const CATEGORIES: Category[] = ['truth', 'dare', 'meet', 'fun', 'mind', 'confess']
export const CATEGORY_EMOJI: Record<Category, string> = {
  truth: '🤫', dare: '🔥', meet: '💗', fun: '😂', mind: '🧠', confess: '👀',
}
export type Level = 1 | 2 | 3
export type Kind = 'text' | 'action' | 'quiz'
/** question difficulty as stored in the bank; a room's agreed level N allows the first N of these */
export type QLevel = 'light' | 'medium' | 'bold'
export const QLEVELS: QLevel[] = ['light', 'medium', 'bold']
export const QLEVEL_NUM: Record<QLevel, Level> = { light: 1, medium: 2, bold: 3 }
export type ColorKey = 'violet' | 'pink' | 'cyan' | 'amber' | 'lime' | 'rose'

export const COLORS: Record<ColorKey, { from: string; to: string; solid: string }> = {
  violet: { from: '#a855f7', to: '#6d28d9', solid: '#a855f7' },
  pink: { from: '#ff3ea5', to: '#be185d', solid: '#ff3ea5' },
  cyan: { from: '#38d9ff', to: '#0e7490', solid: '#38d9ff' },
  amber: { from: '#fbbf24', to: '#c2410c', solid: '#fbbf24' },
  lime: { from: '#b6ff5c', to: '#15803d', solid: '#b6ff5c' },
  rose: { from: '#fb7185', to: '#9f1239', solid: '#fb7185' },
}

export const AVATARS = ['😎', '🦊', '🐼', '🦁', '🐯', '👽', '🤖', '🦄', '🐙', '🐸', '🐺', '🦉', '🌚', '🔥', '⚡', '👑']

export interface Profile {
  id: string
  display_name: string
  avatar: string
  color: ColorKey
  lang: 'ar' | 'en'
  matches_played: number
  wins: number
  losses: number
  draws: number
  total_points: number
}

export interface PlayerState {
  user_id: string
  seat: 1 | 2
  name: string
  avatar: string
  color: ColorKey
  ready: boolean
  score: number
  disputes_left: number
  next_round_ack: number
  wants_rematch: boolean
  left: boolean
  wins: number
}

export interface AnswerState {
  user_id: string
  skipped: boolean
  content: string | null
  response_ms: number | null
  auto_valid: boolean | null
  invalid_reason: string | null
  disputed: boolean
  confirmed: boolean | null
}

export interface QuestionState {
  id: string
  category: Category
  level: QLevel
  kind: Kind
  content: string
  time_limit: number
  accepted?: string[] | null
}

export interface RoundState {
  id: string
  number: number
  is_tiebreaker: boolean
  status: 'answering' | 'reveal' | 'scored'
  category: Category
  starts_at: string
  ends_at: string
  reveal_ends_at: string | null
  winner_id: string | null
  question: QuestionState | null
  answers: AnswerState[]
}

export interface RoomInfo {
  id: string
  code: string
  status: 'lobby' | 'playing' | 'finished' | 'abandoned'
  host_id: string
  categories: Category[]
  rounds_total: 5 | 10 | 15
  level: Level
  current_round: number
  winner_id: string | null
  is_draw: boolean
  forfeit_by: string | null
  rematch_code: string | null
  version: number
  next_round_at: string | null
  next_is_tiebreaker: boolean
  out_of_questions: boolean
  /** fresh (never-seen-by-this-pair) questions per category — sent in the lobby and when exhausted */
  remaining: RemainingCount[] | null
}

export interface RemainingCount { category: Category; remaining: number; remaining_any_level: number }

/** payload of get_next_question() and of the Realtime `round_started` broadcast */
export interface NextQuestionResult {
  status: 'started' | 'active' | 'waiting' | 'exhausted' | 'finished' | 'lobby' | 'abandoned'
  round?: Omit<RoundState, 'answers'>
  remaining?: RemainingCount[]
  next_round_at?: string | null
  server_now?: string
}

export interface AdminQuestion {
  id: string
  content: string
  category: Category
  level: QLevel
  answer_type: Kind
  time_limit: number
  is_active: boolean
  accepted_answers: string[] | null
  created_at: string
  updated_at: string
  times_used: number
  times_skipped: number
}

export interface RoomState {
  server_now: string
  me: string
  room: RoomInfo
  players: PlayerState[]
  round: RoundState | null
  history: { number: number; winner_id: string | null; category: Category; is_tiebreaker: boolean; penalized?: string[] | null }[]
  results: { user_id: string; badges: string[]; outcome: 'win' | 'loss' | 'draw'; my_score: number; opp_score: number }[] | null
}

export interface MatchResult {
  id: string
  room_id: string
  opponent_id: string | null
  opponent_name: string
  opponent_avatar: string
  my_score: number
  opp_score: number
  outcome: 'win' | 'loss' | 'draw'
  forfeit: boolean
  badges: string[]
  rounds_played: number
  created_at: string
}
