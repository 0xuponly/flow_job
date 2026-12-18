import type { NotificationRow, NotificationSource, NotificationType } from '../types'

/**
 * Collapsing the center's rows onto one line each.
 *
 * The rule that decides membership lives in the main process —
 * `electron/notificationGroup.ts` — and is stored on each row as
 * `group_key`. This module never re-derives it. That is the whole reason
 * grouping is done here rather than in the drawer: a second
 * implementation of "similar" is a second opinion about which rows
 * belong together, and the visible symptom of the two disagreeing is a
 * center that splits a twelve-failure group into eleven groups of one.
 *
 * So this file is only about ordering and shape. Rows arrive newest-first
 * from the store, but that is the store's choice, not this module's
 * premise: a group is ordered by its newest member, and a group list is
 * ordered by its newest group, so a user opening the drawer sees the most
 * recent thing at the top regardless of how the rows were interleaved on
 * disk.
 */

export interface NotificationGroup {
  key: string
  /** The summary shown on the collapsed row: the newest member's. */
  message: string
  type: NotificationType
  source: NotificationSource
  /**
   * The things in this group, newest first. Never empty — a group with no
   * rows is not a group.
   *
   * THE COUNT IS `occurrences.length`, and that is the answer to "what
   * number does the user read". Each row is one thing that went wrong, and
   * `addNotification` refuses to write a second row for the same thing
   * inside `DEDUPE_WINDOW_MS` (electron/notifications.ts) — so this length
   * is the number of failures, not the number of times the app opened its
   * mouth. A row carrying a counter of how many emissions folded into it,
   * and a badge that summed those counters, would put "× 12" back on screen
   * for twelve emissions of one failure: the exact number that was filed as
   * a lie, arrived at from better code.
   */
  occurrences: NotificationRow[]
  /** Newest occurrence's timestamp; the group's position in the list. */
  latestAt: number
  /**
   * The rollup this group belongs to, read from the rows' stored
   * `parent_group_key` - never re-derived from the message. Null when the
   * group has no parent, or when its rows disagree about one: a group
   * whose occurrences are split between parents cannot be hidden inside
   * either of them without losing a row from the top level.
   */
  parentKey: string | null
  /**
   * The job every occurrence cites, when they all cite the same one - the
   * id the drawer looks a fit orb up by. Null when the group spans jobs (a
   * failure shared by twelve postings) or cites none: an orb for one
   * arbitrary member would put a colour on a group that does not have one
   * score.
   */
  jobId: number | null
}

export function groupNotifications(rows: NotificationRow[]): NotificationGroup[] {
  const byKey = new Map<string, NotificationRow[]>()
  for (const row of rows) {
    const bucket = byKey.get(row.group_key)
    if (bucket) bucket.push(row)
    else byKey.set(row.group_key, [row])
  }

  const groups: NotificationGroup[] = []
  for (const [key, occurrences] of byKey) {
    // Sorted here rather than assumed. `created_at` is `Date.now()` at
    // insert, so two rows written in the same millisecond are common and
    // their relative order would otherwise be whatever the store's sort
    // happened to produce. `id` breaks the tie: it is monotonic per
    // insert, so a later insert with an equal timestamp still sorts last.
    occurrences.sort((a, b) => b.created_at - a.created_at || b.id - a.id)
    const newest = occurrences[0]
    const parent = newest.parent_group_key
    const firstJob = newest.job?.job_id ?? null
    groups.push({
      key,
      message: newest.message,
      type: newest.type,
      source: newest.source,
      occurrences,
      latestAt: newest.created_at,
      parentKey:
        typeof parent === 'string' &&
        parent !== '' &&
        occurrences.every((r) => r.parent_group_key === parent)
          ? parent
          : null,
      jobId:
        firstJob !== null && occurrences.every((r) => (r.job?.job_id ?? null) === firstJob)
          ? firstJob
          : null,
    })
  }
  groups.sort((a, b) => b.latestAt - a.latestAt)
  return groups
}

/** How many occurrences a collapsed group row shows a count for. */
export function groupCountLabel(count: number): string | null {
  // No `× 1`. A single occurrence is not a repetition, and the number
  // would otherwise be the widest thing on every ordinary row.
  return count > 1 ? `× ${count}` : null
}

/**
 * One layer above the groups: every per-job completion stack under a
 * single line ("Task finished" / "Tasks finished").
 *
 * The nesting is deliberately shallow - a rollup holds groups, a group
 * holds occurrences - because that is the whole depth the centre has. A
 * general tree would be more code than the one relationship it can express.
 */
export interface NotificationRollup {
  key: string
  /** The title: "Task finished" for one job's stack, "Tasks finished" for several. */
  message: string
  /** The per-job groups inside, newest first. Never empty. */
  groups: NotificationGroup[]
  /** Every occurrence in every group - what the rollup's × dismisses. */
  count: number
  /** Newest child's timestamp; the rollup's position in the list. */
  latestAt: number
}

/**
 * One line in the drawer's list: either an ordinary group or a rollup.
 *
 * A discriminated union rather than a group with optional children,
 * because the two render differently and the renderer has to switch on
 * something. `kind` is that something, and it cannot disagree with which
 * field is present.
 */
export type NotificationEntry =
  | { kind: 'group'; group: NotificationGroup }
  | { kind: 'rollup'; rollup: NotificationRollup }

/**
 * The titles rollups carry, keyed by the stored parent key.
 *
 * Mirrors `COMPLETION_ROLLUP_KEY` in electron/notificationGroup.ts - the
 * renderer cannot import from electron/ (see src/types.ts), so the key is
 * duplicated as the narrow bit this module consumes, exactly as the
 * notification row type is.
 *
 * A parent key with no entry here is NOT rolled up: a newer main process
 * could write a parent this build has never heard of, and hiding its
 * groups under an invented title would be worse than showing them flat.
 * The fallback is therefore "render the groups as usual", never a guess.
 */
const ROLLUP_TITLES: Record<string, (jobCount: number) => string> = {
  'success|ai|jobs': (jobCount) => (jobCount === 1 ? 'Task finished' : 'Tasks finished')
}

function entryLatest(entry: NotificationEntry): number {
  return entry.kind === 'rollup' ? entry.rollup.latestAt : entry.group.latestAt
}

/**
 * Fold groups into the drawer's top-level list: rollup members collapse
 * into one entry per parent, everything else stays a group.
 *
 * Ordering is by the newest thing inside, the same rule as
 * `groupNotifications` - a rollup's latestAt is its newest child's, so
 * opening the drawer still shows the most recent activity at the top
 * regardless of how the rows were interleaved on disk.
 */
export function rollupNotifications(groups: NotificationGroup[]): NotificationEntry[] {
  const byParent = new Map<string, NotificationGroup[]>()
  const entries: NotificationEntry[] = []
  for (const group of groups) {
    const parent = group.parentKey
    if (!parent || !(parent in ROLLUP_TITLES)) {
      entries.push({ kind: 'group', group })
      continue
    }
    const bucket = byParent.get(parent)
    if (bucket) bucket.push(group)
    else byParent.set(parent, [group])
  }
  for (const [key, members] of byParent) {
    members.sort((a, b) => b.latestAt - a.latestAt)
    entries.push({
      kind: 'rollup',
      rollup: {
        key,
        message: ROLLUP_TITLES[key](members.length),
        groups: members,
        count: members.reduce((n, g) => n + g.occurrences.length, 0),
        latestAt: members[0].latestAt,
      },
    })
  }
  entries.sort((a, b) => entryLatest(b) - entryLatest(a))
  return entries
}
