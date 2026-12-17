// Pure ATS keyword-profile normalization. No I/O, no Electron imports -
// safe to import from the renderer, the main process, and vitest.
//
// The raw keyword list is a bag of phrases: one skill can appear once per
// section, one concept can appear under several spellings, and taxonomy
// noise can outrank real requirements. ATS screeners consume a ranked set
// of canonical hard skills, certifications, and the job title. This module
// builds that set additively; the legacy list is never deleted.

import {
  KEYWORD_ALIASES,
  PHRASE_ALIASES,
  loadKeywordAllowlists,
  matchKey
} from './keywordAllowlists'
import { LLM_DENY_LIST } from './keywordDenyLists'
import type {
  AtsKeyword,
  AtsProfile,
  KeywordEntry,
  KeywordResult,
  KeywordSource
} from './types'

// ---------------------------------------------------------------------------
// Alias index. KEYWORD_ALIASES maps single tokens, PHRASE_ALIASES maps
// phrase match keys. Union-find collapses chains ("amazon web services"
// -> "aws") and makes the relation bidirectional: every spelling resolves
// to one canonical key, and a canonical key lists its spellings back.
// ---------------------------------------------------------------------------
const parent = new Map<string, string>()

function find(key: string): string {
  const p = parent.get(key)
  if (p === undefined || p === key) return key
  const root = find(p)
  parent.set(key, root)
  return root
}

function union(a: string, b: string): void {
  const ra = find(a)
  const rb = find(b)
  if (ra !== rb) parent.set(ra, rb)
}

for (const [variant, canonical] of Object.entries(KEYWORD_ALIASES)) union(variant, canonical)
for (const [variant, canonical] of Object.entries(PHRASE_ALIASES)) {
  union(matchKey(variant), matchKey(canonical))
}

function rawTokens(phrase: string): string[] {
  return matchKey(phrase).split(' ').filter((t) => t.length > 0)
}

function aliasToken(token: string): string {
  return KEYWORD_ALIASES[token] ?? token
}

/** One canonical key per concept: postgresql/postgres/psql all agree. */
export function canonicalKey(phrase: string): string {
  const joined = rawTokens(phrase).map(aliasToken).join(' ')
  return joined === '' ? '' : find(joined)
}

/**
 * Conservative suffix normalization used ONLY for matching - never for
 * display. Plurals and the common verb endings are the 90% case; a full
 * Porter stemmer is more surface than this needs.
 */
export function stemToken(token: string): string {
  const t = token.toLowerCase()
  if (t.length <= 4) return t
  // Unwrap the plural of an -ing noun first, so singular and plural meet:
  // "strings" -> "string" -> "str", the same as "string".
  if (t.endsWith('ings')) return stemToken(t.slice(0, -1))
  if (t.endsWith('ies')) return `${t.slice(0, -3)}y`
  if (t.endsWith('ing') || t.endsWith('ed')) {
    const s = t.slice(0, t.endsWith('ing') ? -3 : -2)
    // Porter step 1b: restore the "e" ("orchestrat" -> "orchestrate").
    if (s.endsWith('at') || s.endsWith('bl') || s.endsWith('iz')) return `${s}e`
    return s
  }
  if (t.endsWith('sses')) return t.slice(0, -2)
  if (/(?:x|z|ch|sh)es$/.test(t)) return t.slice(0, -2)
  if (t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1)
  return t
}

/** Alias- and morphology-insensitive identity of a keyword. */
export function conceptKey(phrase: string): string {
  return rawTokens(canonicalKey(phrase)).map(stemToken).join(' ')
}

/** Every spelling of a concept that a CV may legitimately use. */
export function variantsFor(phrase: string): string[] {
  const key = canonicalKey(phrase)
  const out = new Set<string>([phrase])
  if (key) out.add(key)
  for (const [variant, target] of Object.entries(KEYWORD_ALIASES)) {
    if (canonicalKey(target) === key) out.add(variant)
  }
  for (const [variant, target] of Object.entries(PHRASE_ALIASES)) {
    if (canonicalKey(target) === key) out.add(variant)
  }
  return [...out]
}

/** Curated spelling from the allowlists, e.g. "PostgreSQL" for "postgresql". */
function displayFor(phrase: string): string {
  const lists = loadKeywordAllowlists()
  for (const variant of variantsFor(phrase)) {
    const display = lists.displayByKey.get(matchKey(variant))
    if (display) return display
  }
  return phrase
}

function normalizeTitle(raw: string | null | undefined): string | null {
  if (!raw) return null
  const t = raw.replace(/\s+/g, ' ').trim()
  return t === '' ? null : t
}

const CREDENTIAL_RE =
  /\b(cpa|cfa|cfp|cqf|caia|pmp|series [67]|series 63|bar admission|phd|doctorate|bachelor|master'?s|mba|pe license|professional engineer)\b/i

const SOURCE_PRIORITY: KeywordEntry['source'][] = ['title', 'required', 'preferred', 'body']

function sortSources(sources: Iterable<KeywordEntry['source']>): KeywordEntry['source'][] {
  return [...new Set(sources)].sort(
    (a, b) => SOURCE_PRIORITY.indexOf(a) - SOURCE_PRIORITY.indexOf(b)
  )
}

function mergeGroup(entries: KeywordEntry[]): AtsKeyword {
  const sources = sortSources(entries.map((e) => e.source))
  const longest = entries.slice().sort((a, b) => b.phrase.length - a.phrase.length)[0]
  const phrase = displayFor(longest.phrase)
  const cert = entries.some((e) => e.category === 'cert')
  const credential =
    cert || entries.some((e) => CREDENTIAL_RE.test(e.phrase)) || CREDENTIAL_RE.test(phrase)
  return {
    phrase,
    category: cert ? 'cert' : 'skill',
    must: entries.some((e) => e.source === 'title' || e.source === 'required'),
    credential,
    // Ranking owns the final weight; mergeGroup only shapes the entry.
    weight: 0,
    variants: variantsFor(phrase),
    sources
  }
}

const ATS_DENY_LIST: ReadonlySet<string> = new Set([
  // Locations / degree / employment boilerplate: the extractor's list,
  // shared rather than restated so the two cannot drift.
  ...LLM_DENY_LIST,
  // Generic soft-skill filler that every JD mentions.
  'communication', 'teamwork', 'leadership', 'problem solving',
  'detail oriented', 'time management', 'self starter', 'self-starter',
  'interpersonal skills', 'collaboration', 'organizational skills',
  'written communication', 'verbal communication', 'fast paced',
  'fast-paced', 'team player', 'proactive', 'adaptable', 'multitasking',
  'attention to detail', 'work independently', 'flexible'
])

function isDenied(key: string): boolean {
  if (ATS_DENY_LIST.has(key)) return true
  for (const denied of ATS_DENY_LIST) {
    if (key.startsWith(`${denied} `) || key.endsWith(` ${denied}`) || key.includes(` ${denied} `)) {
      return true
    }
  }
  return false
}

function isKnownPhrase(phrase: string): boolean {
  const lists = loadKeywordAllowlists()
  const key = matchKey(phrase)
  return lists.byKey.has(key) || lists.phraseBoostByKey.has(key)
}

function isAtsEligible(keyword: AtsKeyword): boolean {
  const key = matchKey(keyword.phrase)
  const tokens = rawTokens(keyword.phrase)
  if (tokens.length === 1 && tokens[0].length < 2) return false
  if (isDenied(key)) return false
  if (!isKnownPhrase(keyword.phrase)) {
    const weakOnly = keyword.sources.every((s) => s === 'body' || s === 'preferred')
    if (tokens.length === 1 && weakOnly) return false
  }
  return true
}

const ATS_KEYWORD_CAP = 25

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function sectionScore(sources: KeywordSource[]): number {
  if (sources.includes('title')) return 1
  if (sources.includes('required')) return 0.85
  if (sources.includes('body')) return 0.55
  return 0.4
}

function priorityScore(keyword: Pick<AtsKeyword, 'must' | 'credential'>): number {
  if (keyword.credential) return 0.9
  return keyword.must ? 1 : 0.55
}

function evidenceScore(sources: KeywordSource[], mentions: number): number {
  return Math.min(1, 0.4 + 0.2 * Math.max(0, sources.length - 1) + 0.1 * Math.min(mentions, 4))
}

function atsWeight(keyword: AtsKeyword, mentions: number): number {
  return round3(
    0.45 * sectionScore(keyword.sources) +
      0.35 * priorityScore(keyword) +
      0.2 * evidenceScore(keyword.sources, mentions)
  )
}

function containsTokenSequence(longer: string[], shorter: string[]): boolean {
  if (shorter.length === 0 || shorter.length > longer.length) return false
  for (let i = 0; i <= longer.length - shorter.length; i++) {
    let match = true
    for (let j = 0; j < shorter.length; j++) {
      if (longer[i + j] !== shorter[j]) {
        match = false
        break
      }
    }
    if (match) return true
  }
  return false
}

function conceptTokens(phrase: string): string[] {
  return conceptKey(phrase).split(' ').filter(Boolean)
}

export function buildAtsProfile(
  result: KeywordResult,
  opts: { jobTitle?: string } = {}
): AtsProfile {
  const title = normalizeTitle(opts.jobTitle)

  const groups = new Map<string, KeywordEntry[]>()
  for (const entry of result.keywords ?? []) {
    if (!entry || typeof entry.phrase !== 'string' || entry.phrase.trim() === '') continue
    const key = conceptKey(entry.phrase)
    if (key === '') continue
    const group = groups.get(key) ?? []
    group.push(entry)
    groups.set(key, group)
  }

  const kept: AtsKeyword[] = []
  for (const group of groups.values()) {
    // A concept that is only ever a soft skill or seniority cue is not an
    // ATS keyword. Mixed evidence keeps it as a skill.
    if (group.every((e) => e.category === 'soft' || e.category === 'seniority')) continue
    const merged = mergeGroup(group)
    if (!isAtsEligible(merged)) continue
    merged.weight = atsWeight(merged, group.length)
    kept.push(merged)
  }

  if (title) {
    const titleKey = conceptKey(title)
    const existing = kept.find((k) => conceptKey(k.phrase) === titleKey)
    if (existing) {
      existing.category = 'title'
      existing.must = true
      existing.weight = 1
      existing.sources = sortSources([...existing.sources, 'title'])
      existing.variants = [...new Set([...existing.variants, ...variantsFor(title)])]
    } else {
      kept.push({
        phrase: title,
        category: 'title',
        must: true,
        credential: CREDENTIAL_RE.test(title),
        weight: 1,
        variants: variantsFor(title),
        sources: ['title']
      })
    }
  }

  // Longer phrases win over their own sub-phrases, by CONCEPT token
  // sequence - "aws" falls under "aws solutions architect" and
  // "containers" under "container orchestration", but "java" survives
  // "javascript" (a raw substring check dropped it). A must-have is never
  // pruned by a nice-to-have, and the title entry is never pruned.
  const byLength = [...kept].sort(
    (a, b) =>
      conceptTokens(b.phrase).length - conceptTokens(a.phrase).length || b.weight - a.weight
  )
  const final: AtsKeyword[] = []
  for (const candidate of byLength) {
    const tokens = conceptTokens(candidate.phrase)
    const pruned =
      candidate.category !== 'title' &&
      final.some((keeper) => {
        if (keeper.category === 'title') return false
        if (!containsTokenSequence(conceptTokens(keeper.phrase), tokens)) return false
        return keeper.must || !candidate.must
      })
    if (pruned) continue
    final.push(candidate)
  }

  final.sort(
    (a, b) =>
      Number(b.must) - Number(a.must) || b.weight - a.weight || a.phrase.localeCompare(b.phrase)
  )
  return { title, keywords: final.slice(0, ATS_KEYWORD_CAP) }
}

// ---------------------------------------------------------------------------
// Matching. A CV never repeats the JD's exact spelling: it says "Postgres"
// where the JD says "PostgreSQL", "containers" where it says "container".
// Each variant is matched as a token sequence with tech-token boundaries
// (so "java" does not match inside "javascript") and tolerant suffixes.
// ---------------------------------------------------------------------------

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function tokenPattern(token: string): string {
  const forms = new Set<string>([token, stemToken(token)])
  const base = [...forms].filter((f) => f.length > 0).map(escapeRegex).join('|')
  const suffix = token.endsWith('e') ? '(?:s|es|ed|ing|d)?' : '(?:s|es|ed|ing)?'
  return `(?:${base})${suffix}`
}

function phrasePattern(phrase: string): RegExp {
  const tokens = rawTokens(phrase)
  if (tokens.length === 0) return /$^/
  const body = tokens.map(tokenPattern).join('\\s+')
  return new RegExp(`(?<![a-z0-9+#])${body}(?![a-z0-9+#])`, 'i')
}

function normalizedDocument(document: string): string {
  // Same tokenization the keyword side gets from matchKey: punctuation that
  // separates tokens becomes a space, while tech-token chars (+/#) stay.
  return document.replace(/[^a-zA-Z0-9+#\s]/g, ' ')
}

export function isAtsKeywordPresent(document: string, keyword: AtsKeyword): boolean {
  const forms = [document, normalizedDocument(document)]
  return keyword.variants.some((variant) =>
    forms.some((form) => phrasePattern(variant).test(form))
  )
}

/** Coverage as a 0-1 fraction. An empty keyword list returns 0; callers such as documentRules guard it to 1. */
export function atsCoverageFor(document: string, keywords: AtsKeyword[]): number {
  if (keywords.length === 0) return 0
  let present = 0
  for (const keyword of keywords) {
    if (isAtsKeywordPresent(document, keyword)) present++
  }
  return present / keywords.length
}

export function atsMissingFor(document: string, keywords: AtsKeyword[]): string[] {
  return keywords
    .filter((keyword) => !isAtsKeywordPresent(document, keyword))
    .map((keyword) => keyword.phrase)
}

/**
 * Phrase list for the tailoring prompts. Credentials carry an explicit
 * caveat: the generator may only mention them when the base CV proves
 * them, so it can never bluff a certification.
 */
export function atsKeywordsForPrompt(keywords: AtsKeyword[]): string[] {
  return keywords.map((k) =>
    k.credential ? `${k.phrase} (credential - only if present in the Base CV)` : k.phrase
  )
}
