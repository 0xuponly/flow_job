/**
 * THE AI CALL SITES WHOSE REASONING EFFORT THE USER CAN BOUND.
 *
 * One list, shared by the main process (which reads the defaults when it
 * makes a call) and Settings > Effort (which writes them), so an id on
 * screen and an id looked up at call time cannot drift. An absent entry in a
 * store's defaults means "no bound": the model's own `reasoning_effort`, then
 * the provider default.
 *
 * `hint` says what the call site does, never how effort works internally -
 * the user is deciding how much thinking to pay for, and they need to know
 * which work each row is about.
 */
export const EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'max'] as const

export type EffortLevel = (typeof EFFORT_LEVELS)[number]

export const EFFORT_TASKS = [
  { id: 'cv', label: 'CV tailoring', hint: 'Rewriting and reordering your CV for one job.' },
  { id: 'cover_letter', label: 'Cover letter', hint: 'Writing the letter for one job.' },
  { id: 'regenerate_section', label: 'Section regeneration', hint: 'Rebuilding one section of an existing document.' },
  { id: 'verify', label: 'Document review', hint: 'Scoring and reviewing generated documents.' },
  { id: 'extract_keywords', label: 'Keyword extraction', hint: 'Pulling skills and phrases out of a posting.' },
  { id: 'fit_score', label: 'Fit scoring', hint: 'Matching a posting against your CV.' },
  { id: 'follow_up', label: 'Follow-up messages', hint: 'Drafting a short follow-up email.' }
] as const

export type EffortTaskId = (typeof EFFORT_TASKS)[number]['id']

/** Per-call-site effort defaults, as stored on Settings. */
export type EffortDefaults = Partial<Record<EffortTaskId, EffortLevel>>

export function isEffortLevel(value: unknown): value is EffortLevel {
  return typeof value === 'string' && (EFFORT_LEVELS as readonly string[]).includes(value)
}

/**
 * The shipped per-call-site defaults.
 *
 * Quality first where it matters (CV, letter, section rebuilds keep the
 * model's own high effort), a middle rung for the two calls that weigh
 * judgment against speed (review, fit), and the cheap rung for work whose
 * output is short or structured (keywords, follow-ups). A user's own choice
 * on Settings > Effort replaces the whole map; an explicitly empty map means
 * "no bounds", so this is only consulted when the store has never carried
 * the key.
 */
export const DEFAULT_EFFORT_DEFAULTS: EffortDefaults = {
  cv: 'high',
  cover_letter: 'high',
  regenerate_section: 'high',
  verify: 'medium',
  extract_keywords: 'low',
  fit_score: 'medium',
  follow_up: 'low'
}
