/**
 * THE PER-PROVIDER SPEND, READ OUT OF THE REAL LEDGER.
 *
 * The number was always there. `providerBudget(key, now)` in `ai.ts` counts
 * the recorded requests inside the rolling 4h window for one model's bucket
 * and already carries everything a user needs to act on: `used`,
 * `automated`, `manual`, `cap`, `freeAt`, `clockSkewed`. On a real 6h44m
 * window it returned 629 against a cap of 50 — and Settings → Auto-queue →
 * AI provider budget showed the user the 50, because the cap they TYPED is
 * the only number that had a path to the screen. This module is that path:
 * one row per model allowance, built field by field from `providerBudget`,
 * with no second source of truth and no arithmetic of its own.
 *
 * WHY PER MODEL AND NOT ONE TOTAL. The cap is an allowance per model — a
 * single `provider_call_cap` setting, applied to each bucket separately
 * (`providerKey`: endpoint + credential fingerprint + model slug). A user
 * with two keys, or ten models on one key, has two or ten ledgers and
 * therefore as many budgets, so a summed total would be a number compared
 * against a cap that does not exist, and could read as "over" while every
 * individual allowance is under.
 *
 * WHY THE ROWS ARE THE UNION OF THE MODEL LIST AND THE LEDGER. "Which
 * allowances exist" has two honest answers and this page needs both:
 *
 *   * every bucket a CONFIGURED MODEL falls into, whether or not it has
 *     spent anything. A model the user set up and has not called is a real
 *     allowance with a real count of zero, and it is the row that tells them
 *     what they have. Blank API key included: the shipped OpenRouter presets
 *     all carry one until the user pastes their key, and a local endpoint
 *     needs none, so `credentialFingerprint('')` buckets as `anonymous` and
 *     gets its own row rather than being dropped or merged into a keyed one.
 *   * every bucket the LEDGER still holds spend for, even if no model
 *     configures it any more. Deleting a model does not un-spend the money,
 *     and `getProviderSpend` only drops a bucket once every stamp in it has
 *     aged out of the window. Omitting these is the same defect as the one
 *     this module was added to fix: a ledger saying 629 and a page saying
 *     nothing at all.
 *
 * What is deliberately NOT here is a row for an allowance that does not exist:
 * with nothing configured and nothing recorded the answer is the empty list,
 * because a row carrying `used: 0` for a model the user never configured
 * is indistinguishable, on screen, from a real measurement of zero.
 *
 * `now` is a parameter, never read here. It is the same one `providerBudget`
 * takes and the same one the renderer is handed, so "which day is this moment
 * on" and "has this moment passed" are decided by one clock reading (see
 * `clockTime` in ai.ts, and why that function takes `now`).
 */
import { getProviderSpend, listApiModels } from './database'
import { providerKey } from './providerKey'
import { providerBudget } from './ai'
import type { ProviderBudget } from './ai'
import type { ProviderSpend } from '../src/providerSpend'

export type { ProviderSpend }

/**
 * The label this payload carries: the HOST and the MODEL SLUG, which is
 * `ProviderBudget.label` as the cap message already says it.
 *
 * A spend row is an allowance, and allowances are per model now
 * (`providerKey`: endpoint + credential + model slug), so the host alone
 * would render eight identical `openrouter.ai` rows that a user cannot tell
 * apart. The path stays off it: the user typed that into Settings → Models
 * and it is routing detail, while the host and the model are the two things
 * that identify which allowance a row is about. No key, no store id.
 */
function providerLabel(budget: ProviderBudget): string {
  return budget.label
}


/**
 * One row per model bucket, in a stable order.
 *
 * Configured models first, in the order the user arranged them — so a row's
 * position does not move when an unrelated bucket's ledger ages out — then
 * any ledger-only bucket, sorted by label so two runs over the same store
 * give the same list.
 *
 * The bucket key is used for de-duplication and for ordering the tail, and is
 * never returned: it is `endpoint#credential hash#model slug`, and this
 * payload goes to a renderer (see `ProviderSpend`).
 */
export function providerSpendRows(now: number = Date.now()): ProviderSpend[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const model of listApiModels()) {
    const key = providerKey(model)
    if (seen.has(key)) continue
    seen.add(key)
    keys.push(key)
  }
  const unconfigured = Object.keys(getProviderSpend())
    .filter((key) => !seen.has(key))
    .sort((a, b) => (providerBudget(a, now).label < providerBudget(b, now).label ? -1 : 1))
  keys.push(...unconfigured)

  return keys.map((key) => {
    const budget = providerBudget(key, now)
    // Field by field, deliberately: `ProviderBudget` also carries `key`, and
    // spreading the struct would ship the bucket identity to the renderer.
    return {
      label: providerLabel(budget),
      used: budget.used,
      automated: budget.automated,
      manual: budget.manual,
      cap: budget.cap,
      freeAt: budget.freeAt,
      clockSkewed: budget.clockSkewed
    }
  })
}
