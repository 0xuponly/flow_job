import { describe, it, expect, vi, beforeEach } from 'vitest'
import { existsSync, unlinkSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

// REVIEWER-ADDED. Not part of the reviewed commit (879e30d).
//
// GAP 3: the manual/automatic flag polarity, audited against the source
// rather than against `enqueue` itself.
//
// The shipped suite cannot see a misclassified call site. Every case in
// aiQueue.autoQueue.test.ts calls `enqueue(item, { manual: true })` or
// `enqueue(item)` with the flag written by the TEST, so:
//
//   * delete `{ manual: true }` from electron/main.ts:529 and all 24
//     shipped tests still pass, while the Verify button stops queueing
//     with the switches off — the exact failure the feature promises
//     cannot happen;
//   * add `{ manual: true }` to any automatic producer — the scan-time
//     auto-tailor in jobSearch.ts was the live example when this was
//     written — and all 24 still pass, while that producer becomes
//     completely ungated and auto_queue_cv stops meaning anything there.
//
// The scan-time auto-tailor has since been retired, so the concrete
// example above is history and jobSearch.ts has no `enqueue(` call site at
// all. The audit itself is unchanged and still derives its ground truth
// from the tree: INVENTORY below, the per-site flag assertions, and the
// doc-comment check that counts the producers the comment claims.
//
// The prior reviewer's review.manualIpc.test.ts closed the first hole
// (it drives the real handlers). This file closes it permanently, by
// pinning the flag at every call site in the tree, and it widens the
// audit past `enqueue(` to every other path that can make the processor
// pick work up — the two the `rg "enqueue\("` inventory misses.
//
// ONE MORE WIDENING, added after the next review (rv-qt-final, MAJOR 1).
// Pinning `enqueue(` call sites in `electron/` is a statement about a FILE,
// and it was being reported as a statement about CLICKS: two of the four
// handlers it listed as "a person reaches" were also reached by the job
// page's automatic verification sweep, so opening a page armed a presence
// grant. No list of strings in `electron/` could have shown that. Part 4 is
// therefore about the RENDERER's call sites of the six document channels, and
// the property it checks is reachability — an automatic entry point may not
// call a press channel — which is the unit in which "a person is asking" is
// true or false at all.

// ---------------------------------------------------------------------------
// Part 1 — a source-level scan of every `enqueue(` call site.
// ---------------------------------------------------------------------------

interface CallSite { where: string; line: number; manual: boolean; present: boolean; types: string[] }

/** Every source file the audit covers. Tests are excluded: they are the
 *  callers that gave the flag themselves, which is the whole problem. */
function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) sourceFiles(full, acc)
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) acc.push(full)
  }
  return acc
}

/** Line `n` of `src` with block and line comments blanked out. */
function codeLines(src: string): string[] {
  const noBlock = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  return noBlock
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, ''))
}

/** The text between the parens of the `(` at `open`, matching nesting. */
function balanced(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return src.slice(open + 1, i)
    }
  }
  throw new Error('unbalanced call')
}

function callSites(): CallSite[] {
  const out: CallSite[] = []
  for (const file of [...sourceFiles('electron'), ...sourceFiles('src')]) {
    const src = readFileSync(file, 'utf8')
    const lines = codeLines(src)
    // Offsets of each line's first character, so a match index maps back
    // to a line number.
    const starts: number[] = []
    let at = 0
    for (const l of lines) {
      starts.push(at)
      at += l.length + 1
    }
    const lineOf = (index: number): number => {
      let lo = 0
      let hi = starts.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (starts[mid] <= index) lo = mid
        else hi = mid - 1
      }
      return lo + 1
    }
    const stripped = lines.join('\n')
    for (const m of stripped.matchAll(/(?<![\w$.])enqueue(?:AndWait)?(?:\s*<[^>]*>)?\s*\(/g)) {
      const line = lineOf(m.index)
      const text = m[0]
      // `export function enqueue(` is the declaration, not a call site.
      if (lines[line - 1].includes('function enqueue')) continue
      // A member read (`x.enqueue(`) is a different function; the
      // negative lookbehind above already excludes those.
      void text
      const args = balanced(stripped, m.index + text.length - 1)
      out.push({
        where: relative(process.cwd(), file),
        line,
        // "Carries a manual flag", not "passes the literal `manual: true`".
        //
        // The flag can be DERIVED — a processor finishing a person's
        // request passes the origin the row itself recorded
        // (`manual: item.manualQueued === true`) — and a scanner that only
        // recognized the literal would file that site as automatic, which
        // is the one misclassification this file exists to prevent: the
        // inventory would claim the child's restart rights are governed by
        // an automatic producer's switch when in fact they follow the
        // person's request. A `manual:` whose value is literally `false`
        // or `undefined` is still automatic, and that is what the negative
        // lookahead is for; a site with no `manual:` key at all does not
        // match the pattern and is automatic too.
        manual: /\{\s*manual\s*:\s*(?!false\b|undefined\b)/.test(args),
        // `present`, the way to be told apart from a state.
        //
        // The presence grant is what the spend cap reads through the
        // processor, and a grant is a per-request exemption — so handing one
        // to something that runs on a timer is not a style question, it is
        // the 12.6x (369 requests in 6h44m from one click, measured on
        // 2026-10-05). So the flag is classified from the source here for the
        // same reason `manual` is: a reviewer reading a diff cannot be shown
        // that a new automatic producer stayed automatic, and a test can.
        present: /\bpresent\s*:\s*(?!false\b|undefined\b)/.test(args),
        types: [...args.matchAll(/type:\s*'([a-z_]+)'/g)].map((t) => t[1])
      })
    }
  }
  return out
}

/**
 * The inventory, in the order the call sites appear in each file.
 *
 * This table is the audit. `879e30d` claims in its commit message and in
 * the doc comment on `autoQueueAllows` that "there are no others —
 * `rg -n "enqueue\(" electron src` is the check". That check is a
 * reviewer's eyeball, so it rots. Here it is a test: a new call site,
 * a moved call site, or a flipped flag fails until somebody says why.
 *
 * `manual: true` = a person triggered it, so it must not be gated.
 * `manual: false` = the app decided to, so the switch governs it.
 * `present: true` = a person triggered it AND is still waiting for it, so
 * the row must not be parkable on the daily spend cap. A strictly stronger
 * claim than `manual`, spent by the processor at the row's next claim, and
 * only a click may pass it.
 *
 * `electron/jobSearch.ts` is no longer a key here: the scan-time
 * auto-tailor was retired (the Scan tab's "Auto-Queue" section and the
 * producer it owned are gone), so the file has no `enqueue(` call site at
 * all. Its row was deleted rather than left with an empty list, because
 * the guard below compares this table's KEYS against the files the
 * scanner found — an entry with no call sites fails it. The retirement
 * is covered behaviourally in the "the retired scan-time producer" block
 * below, and the post-scan document work it handed over to is the
 * documents backlog sweep, which is still listed.
 */
const INVENTORY: Record<string, { line: number; manual: boolean; present?: boolean; why: string }[]> = {
  // The line numbers moved when the per-provider spend cap added the
  // manual/automated ORIGIN plumbing above these call sites: `MANUAL` and
  // its doc comment at the top of registerIpc, and `opts` at the top of
  // processItem. They moved again when the notification center recorded
  // `uncaughtException` in this file (electron/main.ts), which added a
  // block ABOVE registerIpc. They moved a third time when `processItem`'s
  // `opts` comment grew to explain why the processor is never attended —
  // which is the one change here that altered WHAT a processor call means
  // rather than where it lives — and a fourth time when the queue recorded a
  // stall in the notification centre, which added one import to the top of
  // `aiQueue.ts` and moved `notifyStoreChanged` out of `main.ts` and above
  // `registerIpc` into its own module. And a fifth when the spend cap's
  // manual exemption was re-grounded on PRESENCE rather than provenance:
  // both this file's headers grew, `MANUAL`'s doc comment in `main.ts` had to
  // explain why it is not the whole inventory (so everything below it moved
  // down), and the grant needed its own argument in every comment in
  // `processItem` that already explained provenance. No call site was added,
  // removed or moved BETWEEN files; the `manual` column is unchanged; and the
  // only change to what a call site MEANS is the new `present` column, which
  // went on to exactly the four `main.ts` rows a person reaches — the point
  // of the audit being that both columns are read off the tree rather than
  // promised in prose.
  'electron/main.ts': [
    { line: 723, manual: true, present: true, why: 'documents:verify — the Review button' },
    { line: 746, manual: false, why: 'documents:autoVerify — the job page\'s MOUNT SWEEP. The app\'s own review work: no provenance, no grant, and gated by auto_queue_verify_* like any other automatic review' },
    { line: 764, manual: true, present: true, why: 'documents:regenerateSection — the Regenerate button' },
    { line: 974, manual: true, present: true, why: 'ai:tailor — Tailor / Generate, likewise' },
    { line: 994, manual: false, why: 'ai:autoTailor — the same sweep\'s regeneration loop. Automatic for both halves of the misclassification' },
    { line: 1025, manual: true, present: true, why: 'tailor:quickApply — Quick Apply, which has NO direct call at all' }
  ],
  'electron/aiQueue.ts': [
    { line: 908, manual: false, why: 'processor: generation finished, chain the review' },
    { line: 1004, manual: false, why: 'processor: review failed, auto-regenerate the document' },
    { line: 1112, manual: false, why: 'processor: tailor_job_docs finished, review each new document' },
    {
      line: 1145,
      manual: true,
      why:
        "processor: a lane tailor_job_docs' provider REFUSED, so the missing " +
        "document is owed. The flag is INHERITED from the parent row's own " +
        '`manualQueued`, never invented: a Quick Apply is a person asking for ' +
        'both documents, and finishing the half a cooldown interrupted must ' +
        'keep the same ungated restart rights — an automatic child would be ' +
        'dropped by `autoQueueAllows` the moment the user turned that ' +
        "document's toggle off, which is the manual lane losing work it " +
        'promised. NO `present` here, and the omission is structural rather ' +
        'than careful: the parent spends its grant in the claim write before ' +
        'it can enqueue anything, so there is nothing here to inherit.'
    },
    {
      line: 1147,
      manual: true,
      why: 'the same handoff for the cover-letter half'
    }
  ],
  'electron/fitScorer.ts': [
    { line: 136, manual: false, why: 'fit-landing trigger: a job cleared the fit threshold and is missing a document' }
  ],
  'electron/fitAutoScore.ts': [
    { line: 191, manual: false, why: 'session-start / post-scan fit-score re-seeder' }
  ],
  'electron/docsAutoQueue.ts': [
    { line: 258, manual: false, why: 'documents backlog sweep — the app re-seeding a cleared queue' },
    { line: 328, manual: false, why: 'documents backlog sweep — re-queueing the rebuild of a below-bar document, bounded by AUTO_REGEN_MAX' }
  ]
}

describe('every enqueue() call site is classified', () => {
  const sites = callSites()

  it('finds exactly the call sites the inventory claims', () => {
    // Guards the scanner itself: if this drifts, the rest of the audit
    // is auditing nothing.
    const byFile = new Map<string, CallSite[]>()
    for (const s of sites) {
      const list = byFile.get(s.where) ?? []
      list.push(s)
      byFile.set(s.where, list)
    }
    expect([...byFile.keys()].sort()).toEqual(Object.keys(INVENTORY).sort())
    for (const [file, expected] of Object.entries(INVENTORY)) {
      const found = byFile.get(file) ?? []
      expect(
        found.map((s) => s.line),
        `${file} call-site lines`
      ).toEqual(expected.map((e) => e.line))
    }
  })

  it('has the manual flag set on every manual call site and on no automatic one', () => {
    for (const site of sites) {
      const expected = INVENTORY[site.where]?.find((e) => e.line === site.line)
      expect(expected, `${site.where}:${site.line} is not in the inventory`).toBeTruthy()
      expect(
        site.manual,
        `${site.where}:${site.line} (${INVENTORY[site.where].find((e) => e.line === site.line)?.why}) ` +
          `passes ${site.manual ? 'manual: true' : 'no manual flag'}; the inventory says otherwise`
      ).toBe(expected!.manual)
    }
  })

  it('routes every manual call site through the rate-limit fallback in main.ts, or hands a person\'s row its own origin', () => {
    // The manual entry points are "try the AI call, and only queue if the
    // provider is throttling". If a future manual path enqueues
    // unconditionally it still needs the flag, so this is a reminder of
    // where the flag belongs, not a gate — with ONE exception, and the
    // exception is checked rather than waved through: a call site inside
    // the processor is only allowed to carry a manual flag by reading it
    // off the row it is finishing (`manualQueued`), so it can never
    // promote an automatic row into a manual one. A literal `manual: true`
    // down there would be exactly that promotion.
    for (const site of sites.filter((s) => s.manual)) {
      if (site.where === 'electron/main.ts') continue
      // The flag may sit on a following line (a multi-line call), so read
      // the call rather than the single line the scanner reported.
      const lines = readFileSync(site.where, 'utf8').split('\n')
      const call = lines.slice(site.line - 1, site.line + 4).join('\n')
      expect(
        call,
        `${site.where}:${site.line} carries a manual flag but is not an entry point, so the flag ` +
          'must come from the row it is finishing'
      ).toMatch(/manualQueued/)
    }
  })

it('leaves the ungated type with no automatic producer at all', () => {
    // `regenerate_section` is the one type with no switch. Nothing in the
    // tree enqueues it without `manual: true`; if an automatic
    // producer ever appears, the switch table in autoQueueAllows needs
    // a row for it.
    const regen = sites.filter((s) => s.types.includes('regenerate_section'))
    expect(regen).toHaveLength(1)
    expect(regen[0].manual).toBe(true)
  })

  it('hands the presence grant to a click and to nothing else', () => {
    // THE LEAK BOUND, AS A TEST RATHER THAN AS A PROMISE.
    //
    // `userPresentAt` is what the spend cap reads through the processor, and
    // the processor spends it on the row's next claim. That makes it a
    // per-request exemption, and a per-request exemption reachable from a
    // timer — or, as it turned out, from opening a page — is how one click
    // became 369 requests in 6h44m (2026-10-05).
    //
    // WHAT THIS CANNOT SEE, and what Part 4 exists for. The assertion below
    // is about `enqueue(` call sites in `electron/`, and the reviewer was
    // right that reporting it as a statement about clicks is reporting a
    // property of a FILE. Two of the four sites it named as "a person
    // reaches" were also reached by the job page's automatic sweep, and no
    // amount of pinning that list could have shown it: the list was correct
    // and the claim drawn from it was false. So the grant is now also pinned
    // at the unit where "a person is asking" is actually true or false —
    // the RENDERER's call sites of the six channels — with the enclosing
    // function checked for reachability from a mount effect, a timer or the
    // refresh listener. Both halves are needed: this one keeps the automatic
    // rows honest about provenance, that one keeps the press channels honest
    // about who may call them.
    const granted = sites.filter((s) => s.present)
    expect(granted.map((s) => `${s.where}:${s.line}`).sort()).toEqual([
      'electron/main.ts:1025',
      'electron/main.ts:723',
      'electron/main.ts:764',
      'electron/main.ts:974'
    ])
    for (const site of granted) {
      const entry = INVENTORY[site.where]?.find((e) => e.line === site.line)
      expect(
        entry?.manual,
        `${site.where}:${site.line} carries a grant without being provenance-manual`
      ).toBe(true)
    }
    // Named, so the failure says which producer acquired the ability to buy
    // itself an uncapped request rather than just printing a boolean.
    for (const site of sites.filter((s) => !s.present)) {
      expect(
        site.present,
        `${site.where}:${site.line} (${INVENTORY[site.where]?.find((e) => e.line === site.line)?.why}) ` +
          'hands a person\'s work to the queue but does NOT arm the presence grant, so the spend cap ' +
          'may park that row on the daily budget; if this producer really is reached by a click, it ' +
          'is a user path and needs `present: true`'
      ).toBe(false)
    }
  })

  it('leaves the automatic sweep with neither flag, so it is the app\'s own work', () => {
    // The other half of the same fix, and the half that is about PROVENANCE
    // rather than presence. `documents:autoVerify` and `ai:autoTailor` are the
    // channels the job page's mount sweep reaches (mount, Refresh, after every
    // Generate / Apply / status change). While they shared a channel with the
    // buttons, every page open produced a `manualQueued: true` row — revived
    // ungated, promoted, exempt from `auto_queue_verify_*` — for a review
    // nobody asked for, which is what made `manual: true` mean "the user
    // pressed Verify" untrue.
    //
    // Automatic rows are the rows the switches govern. If a sweep ever needs
    // to be a press again, the answer is to find out what a person is
    // actually asking for, not to hand the machine a grant.
    //
    // The two sites are named rather than pattern-matched out of the file,
    // and the channels themselves are asserted to exist, so deleting one — or
    // folding it back into the button's handler — fails here instead of
    // quietly leaving a stale row in the list.
    const mainSrc = readFileSync('electron/main.ts', 'utf8')
    for (const channel of ['documents:autoVerify', 'ai:autoTailor']) {
      expect(
        mainSrc.includes(`ipcMain.handle('${channel}'`),
        `${channel} must still be registered — the sweep needs a channel of its own`
      ).toBe(true)
    }
    const sweepRows = ['electron/main.ts:746', 'electron/main.ts:994']
    for (const at of sweepRows) {
      const [where, line] = at.split(':')
      const site = sites.find((s) => s.where === where && s.line === Number(line))
      expect(site, `${at} is not an enqueue call site any more`).toBeTruthy()
      expect(site!.manual, `${at} is the automatic sweep's fallback row and must not claim provenance`).toBe(false)
      expect(site!.present, `${at} must not arm a grant`).toBe(false)
    }
    // ...and the whole of `main.ts` is accounted for: four gesture fallbacks
    // (the four `present` sites above) plus exactly these two.
    expect(
      sites.filter((s) => s.where === 'electron/main.ts').map((s) => s.line).sort((a, b) => a - b)
    ).toEqual([723, 746, 764, 974, 994, 1025])
  })

  it('never lets the refused-lane handoff inherit a grant', () => {
    // The one call site inside the processor allowed to carry a manual flag,
    // because it READS the parent's provenance rather than asserting it. It
    // must not carry presence: the parent has already spent its grant by the
    // time it gets here, so there is nothing to inherit, and a handoff that
    // could pass one on would let a single click cascade into a chain of
    // uncapped rows.
    const handoff = sites.filter((s) =>
      /manualQueued/.test(
        readFileSync(s.where, 'utf8').split('\n').slice(s.line - 1, s.line + 4).join('\n')
      )
    )
    expect(handoff.length).toBeGreaterThan(0)
    for (const site of handoff) expect(site.present).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Part 4 — WHO reaches the press channels.
//
// Part 1 audits `enqueue(` call sites, which is a statement about electron/.
// It is NOT a statement about clicks, and the reviewer's MAJOR 1 is what that
// cost: two of the four handlers it listed as "a person reaches" were also
// reached by the job page's automatic verification sweep (`runLoad` on mount,
// on the sidebar's Refresh, after every Generate), so opening a page armed a
// presence grant and bought an uncapped request — five page opens, five
// requests, on a ledger already 7 calls into a cap of 1.
//
// So the unit audited here is the RENDERER's call site of a channel, and the
// question is not "does this call pass a flag" (that is Part 1) but "can a
// person reach it". A flag argument cannot answer that; the call graph can,
// so this part reads the call graph: every function reachable from a mount
// effect, a layout effect, a timer, an event listener or a `useRef(...).current`
// indirection is AUTOMATIC, transitively, and an automatic function may not
// call a channel whose handler arms a grant.
//
// The inventory is pinned so a NEW call site has to be declared, but the
// assertions that matter are the derived ones: they fail on a re-routed sweep
// without anybody editing this file.
// ---------------------------------------------------------------------------

/** Channels whose handler arms a grant: a button, or nothing. */
const PRESS_CHANNELS = [
  'verifyDocument',
  'tailorDocument',
  'regenerateSection',
  'tailorQuickApply'
] as const

/** Channels the job page's own sweep reaches: never a press. */
const AUTOMATIC_CHANNELS = ['autoVerifyDocument', 'autoTailorDocument'] as const

/** Which twin answers for which button, so the failure can name it. */
const AUTOMATIC_TWIN: Record<string, string> = {
  verifyDocument: 'autoVerifyDocument',
  tailorDocument: 'autoTailorDocument',
  regenerateSection: '(none — no automatic producer of this work exists)',
  tailorQuickApply: '(none — Quick Apply has no direct call and no automatic twin)'
}

interface RendererCall {
  where: string
  line: number
  method: string
  /** The function the call sits in, or `<module>` for module-level code. */
  inside: string
}

const ALL_RENDERER_CHANNELS = [...PRESS_CHANNELS, ...AUTOMATIC_CHANNELS]

/** Call sites in `src/` of the six channels, with their enclosing function. */
function rendererCalls(): RendererCall[] {
  const out: RendererCall[] = []
  for (const file of sourceFiles('src')) {
    const lines = codeLines(readFileSync(file, 'utf8'))
    const starts: number[] = []
    let at = 0
    for (const l of lines) {
      starts.push(at)
      at += l.length + 1
    }
    const stripped = lines.join('\n')
    const lineOf = (index: number): number => {
      let lo = 0
      let hi = starts.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (starts[mid] <= index) lo = mid
        else hi = mid - 1
      }
      return lo + 1
    }
    for (const m of stripped.matchAll(/\bapi\s*\.\s*(\w+)\s*\(/g)) {
      if (!ALL_RENDERER_CHANNELS.includes(m[1] as never)) continue
      out.push({
        where: relative(process.cwd(), file),
        line: lineOf(m.index),
        method: m[1],
        inside: enclosingFunction(lines, lineOf(m.index))
      })
    }
  }
  return out
}

/** The name of the innermost function declaration or arrow const above `line`. */
function enclosingFunction(lines: string[], line: number): string {
  for (let i = line - 1; i >= 0; i--) {
    const m = lines[i].match(
      /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/
    )
    if (m) return m[1]
    // Only a const that is ASSIGNED A FUNCTION counts. `const v = await
    // api.verifyDocument(...)` is a value, and treating it as the enclosing
    // function named every call site after its own result variable.
    const arrow = lines[i].match(
      /^\s*(?:const|let)\s+([A-Za-z0-9_]+)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z0-9_]+\s*=>)/
    )
    if (arrow) return arrow[1]
  }
  return '<module>'
}

/** The arguments of a call whose `(` is at `open`, matching nesting. */
function body(src: string, open: number): string {
  return balanced(src, open)
}

/** The statements inside a block whose `{` is at `open`, matching nesting. */
function blockBody(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(open + 1, i)
    }
  }
  return ''
}

/** Every identifier called inside `text`, member calls included. */
function callees(text: string): string[] {
  const names: string[] = []
  for (const m of text.matchAll(/(?<![\w$.'])([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    names.push(m[1])
  }
  // `a.b(` — the receiver counts as reached too, since that is how a ref
  // indirection (`loadRef.current()`) or a callback prop gets there.
  for (const m of text.matchAll(/(?<![\w$.'])([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    names.push(m[1], m[2])
  }
  return names
}

/**
 * Every local function in one renderer file that an AUTOMATIC entry point can
 * reach, transitively.
 *
 * Roots are the ways this codebase runs something without a person asking:
 * `useEffect`, `useLayoutEffect`, `setInterval`, `setTimeout`,
 * `addEventListener`. Then their callees, then theirs, to a fixpoint — which
 * is what catches `useEffect(() => load(), [job.id])` reaching `runLoad`
 * reaching `ensureDocVerified`. An `onClick` prop is NOT a root: that is the
 * gesture path, and refusing to reason about it would refuse to reason about
 * the buttons at all.
 *
 * `useRef(load)` + `.current()` is the one indirection the callee scan cannot
 * see through, so the alias is resolved explicitly: anything a `current` can
 * be, becomes automatic once `current` is.
 */
function automaticFunctions(where: string): Set<string> {
  const lines = codeLines(readFileSync(where, 'utf8'))
  const stripped = lines.join('\n')
  const auto = new Set<string>()
  const bodies = new Map<string, string>()
  // Bodies of the file's own functions, by name, so the closure can walk them.
  const decl = /^[ \t]*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/gm
  for (const m of stripped.matchAll(decl)) {
    const brace = stripped.indexOf('{', m.index + m[0].length - 1)
    if (brace === -1) continue
    bodies.set(m[1], blockBody(stripped, brace))
  }
  const ROOTS = /(?:useEffect|useLayoutEffect|setInterval|setTimeout|addEventListener)\s*\(/g
  for (const m of stripped.matchAll(ROOTS)) {
    for (const name of callees(body(stripped, m.index + m[0].length - 1))) auto.add(name)
  }
  // `const f = (…) => { … }` and `const f = async (…) => { … }` count too.
  for (const m of stripped.matchAll(/^[ \t]*(?:const|let)\s+([A-Za-z0-9_]+)\s*=\s*(?:async\s*)?\(/gm)) {
    const arrow = stripped.indexOf('=>', m.index + m[0].length - 1)
    const brace = arrow === -1 ? -1 : stripped.indexOf('{', arrow)
    if (brace !== -1) bodies.set(m[1], blockBody(stripped, brace))
  }
  // Fixpoint: an automatic function's callees are automatic too.
  for (let pass = 0; pass < 8; pass++) {
    const before = auto.size
    for (const name of [...auto]) {
      for (const callee of callees(bodies.get(name) ?? '')) auto.add(callee)
    }
    // A ref: `const x = useRef(f)` means `x.current` calls `f`.
    if (auto.has('current')) {
      for (const m of stripped.matchAll(/useRef\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/g)) auto.add(m[1])
    }
    if (auto.size === before) break
  }
  return auto
}

/**
 * The renderer call sites, pinned. New lines and new files fail here until
 * somebody says which one a person pressed; the derived reachability checks
 * below are what stop that answer from being a lie.
 */
const RENDERER_INVENTORY: Record<string, { method: string; inside: string; why: string }[]> = {
  'src/pages/JobDetail.tsx': [
    { method: 'autoVerifyDocument', inside: 'ensureDocVerified', why: 'the mount sweep\'s review of one unreviewed document' },
    { method: 'autoTailorDocument', inside: 'ensureDocVerified', why: 'the sweep\'s regeneration loop, after a review scored under the pass bar' },
    { method: 'autoVerifyDocument', inside: 'ensureDocVerified', why: 'the sweep\'s re-review of the document it just rebuilt' },
    { method: 'tailorDocument', inside: 'handleTailor', why: 'the Tailor / Generate button' },
    { method: 'verifyDocument', inside: 'handleReview', why: 'the Review button' },
    { method: 'regenerateSection', inside: 'handleRegenSection', why: 'the per-section Regenerate button' }
  ],
  'src/pages/DocumentsPage.tsx': [
    { method: 'regenerateSection', inside: 'handleRegenSection', why: 'the Documents tab\'s Regenerate button' }
  ],
  'src/pages/JobsPage.tsx': [
    { method: 'tailorQuickApply', inside: 'onQuickApply', why: 'the job row\'s Quick Apply action' }
  ]
}

describe('the press channels are only reachable by a press', () => {
  const calls = rendererCalls()

  it('finds exactly the renderer call sites the inventory claims', () => {
    // Guards the scanner itself, as the first block in this file does.
    //
    // Keyed on (file, method, enclosing function) and NOT on line numbers,
    // which is a deliberate difference from the `enqueue(` inventory above:
    // that table is in `electron/`, where a line number moves when a
    // comment above it grows, and this file is one of the few places where
    // that friction buys something. Here the thing being pinned is a
    // CLASSIFICATION — which function a channel is called from, and therefore
    // whether a person can reach it — and a line number says nothing a
    // reviewer can check. A new call site, a moved one, or a renamed handler
    // still fails until somebody says which one a person pressed.
    expect(
      calls.map((c) => `${c.where} ${c.method} ${c.inside}`).sort()
    ).toEqual(
      Object.entries(RENDERER_INVENTORY)
        .flatMap(([where, entries]) => entries.map((e) => `${where} ${e.method} ${e.inside}`))
        .sort()
    )
  })

  it('never lets an automatic entry point reach a press channel', () => {
    // THE ASSERTION THAT MAKES `present: true` TRUE RATHER THAN PLAUSIBLE.
    //
    // Automatic means "reachable from a mount effect, a timer, a listener or
    // a ref, without a person asking" — the job page's sweep is exactly that
    // (`useEffect(() => { load() }, [job.id])`), and so is the sidebar's
    // Refresh (`app:refresh` -> `loadRef.current()` -> `load`). A call site in
    // one of those functions is not a person's request however it is written,
    // and the reviewer's probe is what that bought.
    for (const call of calls) {
      if (!PRESS_CHANNELS.includes(call.method as never)) continue
      const auto = automaticFunctions(call.where)
      expect(
        auto.has(call.inside),
        `${call.where}:${call.line} calls \`api.${call.method}\` from \`${call.inside}\`, which is ` +
          'reachable without a person pressing anything — so this is a sweep, not a request. Its automatic ' +
          `twin is \`${AUTOMATIC_TWIN[call.method]}\`; if this really is a press, it belongs in a function ` +
          'only a click reaches.'
      ).toBe(false)
    }
  })

  it('has the automatic sweep on the automatic channels', () => {
    // ...and the other direction, so the fix is not "delete the sweep". The
    // app reviewing its own unreviewed documents on mount is product
    // behaviour, and it is still allowed to ask — through a channel whose
    // handler cannot arm a grant.
    const swept = calls.filter((c) => automaticFunctions(c.where).has(c.inside))
    expect(
      [...new Set(swept.map((c) => c.method))].sort(),
      'an automatic function must reach only the automatic channels'
    ).toEqual([...AUTOMATIC_CHANNELS].sort())
  })

  it('reports the automatic half as the app\'s own work, not a press', () => {
    // The behavioural half of the same claim lives in
    // queuePresenceGrant.test.ts (a drained budget, the sweep's own channels,
    // and no grant anywhere). This is the cheap end: both channels exist and
    // both are reachable from the renderer, so neither twin can rot into
    // nothing while the audit above still passes.
    expect(calls.filter((c) => AUTOMATIC_CHANNELS.includes(c.method as never)).length).toBeGreaterThan(0)
    expect(calls.filter((c) => PRESS_CHANNELS.includes(c.method as never)).length).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// Part 2 — the paths that make the processor pick work up WITHOUT going
// through enqueue(). `rg "enqueue\("` does not see these.
// ---------------------------------------------------------------------------

const { STORE_DIR, handlers } = vi.hoisted(() => ({
  STORE_DIR: `/tmp/flow_job-test-review-callsites-${process.env.FLOW_JOB_TEST_RUN_ID ?? `pid${process.pid}`}`,
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))

vi.mock('electron', () => ({
  app: {
    getPath: (_key: string) => STORE_DIR,
    getAppPath: () => STORE_DIR,
    getName: () => 'flow_job',
    getVersion: () => '0.0.0-test',
    setName: () => undefined,
    quit: () => undefined,
    commandLine: { appendSwitch: () => undefined },
    on: () => undefined,
    whenReady: () => Promise.resolve(),
    isReady: () => true
  },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) },
    on: () => undefined
  },
  BrowserWindow: class {
    webContents = {
      setWindowOpenHandler: () => undefined,
      once: () => undefined,
      on: () => undefined,
      send: () => undefined
    }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    on() { return undefined }
    show() { return undefined }
    isDestroyed() { return false }
    static getAllWindows() { return [] }
  },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { height: 900 } }) },
  session: { defaultSession: { webRequest: { onBeforeRequest: () => undefined, onHeadersReceived: () => undefined } } },
  dialog: new Proxy({}, { get: () => async () => ({ canceled: true, filePath: undefined }) }),
  shell: { openExternal: () => undefined },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8')
  }
}))

// The provider is down for every call, which is the state a row that
// has failed and is out of attempts is normally in. It also means the
// count of model calls is a direct measure of "did the app spend tokens
// on this on its own".
vi.mock('./ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ai')>()
  const down = async () => { throw new Error('provider down') }
  return {
    ...actual,
    tailorDocument: vi.fn(down),
    verifyDocumentContent: vi.fn(down),
    regenerateSection: vi.fn(down),
    scoreJobFit: vi.fn(down)
  }
})

import { addAIQueueItem, createJob, getAIQueue, reloadStore, updateAIQueueItem, updateSettings } from './database'
import { processQueue, reclaimInterruptedItems, enqueue } from './aiQueue'
import { maybeAutoEnqueueDocs } from './fitScorer'
import * as ai from './ai'
import type { CreateJobInput } from './types'

const storeFile = join(STORE_DIR, 'apply-assistant-data.json')
const keyFile = join(STORE_DIR, 'apply-assistant-key')

const ALL_OFF = {
  auto_queue_fit: false,
  auto_queue_cv: false,
  auto_queue_cover_letter: false,
  auto_queue_verify_cv: false,
  auto_queue_verify_cover_letter: false
}

let nextUrl = 0
function addJob(): number {
  nextUrl++
  const input: CreateJobInput = {
    title: `Engineer ${nextUrl}`,
    company: 'Acme',
    location: 'Remote',
    url: `https://example.com/review-callsites/${nextUrl}`
  }
  return createJob(input).job.id
}

function calls(name: 'tailorDocument' | 'verifyDocumentContent'): number {
  return vi.mocked(ai[name]).mock.calls.length
}

beforeEach(async () => {
  if (!existsSync(STORE_DIR)) mkdirSync(STORE_DIR, { recursive: true })
  for (const f of [storeFile, keyFile]) if (existsSync(f)) unlinkSync(f)
  reloadStore()
  nextUrl = 0
  updateSettings({ base_cv: 'MASTER CV' })
  for (const m of [ai.tailorDocument, ai.verifyDocumentContent]) vi.mocked(m).mockClear()
  // registerIpc() runs off app.whenReady() at import time.
  await import('./main')
  await new Promise((r) => setTimeout(r, 0))
})

describe('a REAL automatic caller, classified from its own source', () => {
  it('the fit-landing trigger queues nothing with the generation switches off', async () => {
    // electron/fitScorer.ts:107 — `maybeAutoEnqueueDocs`, reached from
    // the processor's score_fit case. Automatic: nobody asked for these
    // documents; the job simply scored well. Confirmed by driving the
    // real function, not `enqueue` with a hand-written flag. With EVERY
    // switch off there is no unit left to queue, whatever the score.
    //
    // UNFILTERED on purpose. This used to read `filter(type ===
    // 'tailor_job_docs')`, which was the right narrowing while the trigger
    // emitted that one unit and meant "the both-documents row is refused".
    // The trigger is per-unit now, so a narrowing filter would pass just as
    // happily if the trigger queued a `generate_cv` with every switch off —
    // i.e. it would no longer be testing the gate at all. "Nothing was
    // queued" has to mean nothing, of any type.
    const jobId = addJob()
    const { updateJob } = await import('./database')
    updateJob(jobId, { score: 0.9, fit_score_version: 0 })
    updateSettings(ALL_OFF)
    expect(maybeAutoEnqueueDocs(jobId)).toBe(false)
    expect(getAIQueue()).toHaveLength(0)
  })

  it('and still queues with them on, so the gate is what stopped it', async () => {
    const jobId = addJob()
    const { updateJob } = await import('./database')
    updateJob(jobId, { score: 0.9, fit_score_version: 0 })
    expect(maybeAutoEnqueueDocs(jobId)).toBe(true)
    // Per missing document type, like the sweep: two single-document rows,
    // not one both-documents row. Each unit is gated by its OWN switch, so
    // a partial setting is a partial queue rather than none at all. The
    // trigger emits PER-UNIT rows since the per-unit lane landed; it no
    // longer produces the both-documents `tailor_job_docs` unit, and the
    // third line is what keeps that from regressing.
    const rows = getAIQueue().filter((q) => q.jobId === jobId)
    expect(rows.map((q) => q.type).sort()).toEqual(['generate_cover_letter', 'generate_cv'])
    expect(rows.filter((q) => q.type === 'tailor_job_docs')).toHaveLength(0)
  })

  it('queues only the enabled unit when ONE generation switch is off', async () => {
    // The per-unit shape. `tailor_job_docs` needed both switches because
    // it cannot honour one without doing the other, so the old trigger
    // queued nothing at all here — an answer the sweep could not give.
    const jobId = addJob()
    const { updateJob } = await import('./database')
    updateJob(jobId, { score: 0.9, fit_score_version: 0 })
    updateSettings({ ...ALL_OFF, auto_queue_cv: true })
    expect(maybeAutoEnqueueDocs(jobId)).toBe(true)
    expect(getAIQueue().filter((q) => q.jobId === jobId).map((q) => q.type)).toEqual(['generate_cv'])
  })

  it('queues only the OTHER unit when the cover-letter switch is the one that is off', async () => {
    // The mirror of the case above. Both halves, because a trigger that
    // honoured one switch and ignored the other would pass whichever single
    // one this file happened to pick.
    const jobId = addJob()
    const { updateJob } = await import('./database')
    updateJob(jobId, { score: 0.9, fit_score_version: 0 })
    updateSettings({ ...ALL_OFF, auto_queue_cover_letter: true })
    expect(maybeAutoEnqueueDocs(jobId)).toBe(true)
    expect(getAIQueue().filter((q) => q.jobId === jobId).map((q) => q.type)).toEqual([
      'generate_cover_letter'
    ])
  })
})

describe('a REAL manual caller, with every switch off', () => {
  it('Quick Apply still queues tailor_job_docs', async () => {
    // electron/main.ts:743 — the Queue panel / job row's Quick Apply.
    // The one manual path that needs no AI mock, because it queues
    // unconditionally rather than as a rate-limit fallback.
    const jobId = addJob()
    updateSettings(ALL_OFF)
    const handler = handlers.get('tailor:quickApply')
    expect(handler).toBeTruthy()
    expect(await handler!({}, jobId)).toEqual({ queued: true })
    expect(getAIQueue().filter((q) => q.type === 'tailor_job_docs').map((q) => q.jobId)).toEqual([jobId])
  })

  it('Quick Apply queues both documents the item writes, switches or not', async () => {
    // `tailor_job_docs` needs BOTH generation switches on to be
    // automatic (aiQueue.autoQueue.test.ts) and is ungated when manual.
    // So one switch off is enough to stop the app and not enough to stop
    // the user — the pairing the whole design rests on.
    const jobId = addJob()
    for (const partial of [ALL_OFF, { ...ALL_OFF, auto_queue_cv: true }]) {
      const { clearAIQueue } = await import('./database')
      clearAIQueue()
      updateSettings(partial)
      handlers.get('tailor:quickApply')!({}, jobId)
      expect(getAIQueue().filter((q) => q.type === 'tailor_job_docs'), JSON.stringify(partial)).toHaveLength(1)
    }
  })
})

describe('the processor picking work up without going through enqueue()', () => {
  it('a failed generate_cv row is NOT revived with auto_queue_cv off', async () => {
    // FIXED — runPass's revival branch consults autoQueueAllows, as does
    // the failure-path reschedule in processItem. See REVIEW_VERDICT.md
    // finding 2.
    //
    // This is the lane `rg "enqueue\("` cannot see. `runPass`
    // (electron/aiQueue.ts:825) revives any `failed` row that still has
    // revival budget, writes it back to `pending`, and hands it to
    // `processItem` — with no settings read anywhere on that path. So
    // with `auto_queue_cv` off, a generation row that failed (queued
    // while the switch was on, or queued by hand and then failed) is
    // woken by the app and re-run, up to AUTO_REVIVE_MAX times, four
    // hours apart.
    //
    // The shipped code applies the opposite rule to the identical
    // behaviour for the identical row: 879e30d's own commit message
    // says "gating only its 'add a row' half would still let a
    // switch-off wake a failed job every four hours forever", and
    // fitAutoScore.ts:88 is the check that implements it. The processor's
    // wake-up of the same row is ungated.
    const jobId = addJob()
    const row = addAIQueueItem({ type: 'generate_cv', jobId })
    updateAIQueueItem(row.id, { status: 'failed', attempts: 5, autoRevives: 0, nextRetryAt: 0 })
    updateSettings(ALL_OFF)
    expect(calls('tailorDocument')).toBe(0)

    await processQueue()

    const after = getAIQueue()[0]
    expect(after.status).toBe('failed')
    expect(after.autoRevives).toBe(0)
    // And above all: no tokens spent.
    expect(calls('tailorDocument')).toBe(0)
  })

  it('a stranded processing row is NOT requeued at startup with auto_queue_cv off', async () => {
    // FIXED — reclaimInterruptedItems takes the same gate, so a row the
    // crash left `processing` is not resumed and paid for with the
    // switch off.
    const jobId = addJob()
    const row = addAIQueueItem({ type: 'generate_cv', jobId })
    updateAIQueueItem(row.id, { status: 'processing', nextRetryAt: 0 })
    updateSettings(ALL_OFF)

    reclaimInterruptedItems()

    expect(getAIQueue()[0].status).toBe('processing')
  })

  it('a failed row IS revived with every switch on, so the two above have teeth', async () => {
    // The control. Without it, "the row stayed failed" would be
    // indistinguishable from "the revive path is broken".
    const jobId = addJob()
    const row = addAIQueueItem({ type: 'generate_cv', jobId })
    updateAIQueueItem(row.id, { status: 'failed', attempts: 5, autoRevives: 0, nextRetryAt: 0 })

    await processQueue()

    const after = getAIQueue()[0]
    // pending, not failed: `runPass` revived it (autoRevives 0 -> 1) and
    // the provider being down rescheduled it one step out (1 -> 2) on the
    // 4h cooldown. Two is a row that really ran.
    expect(after.status).toBe('pending')
    expect(after.autoRevives).toBe(2)
    expect(calls('tailorDocument')).toBe(1)
  })

  it('an exhausted row is NOT parked for a 4h re-run with its switch off', async () => {
    // The third lane, and the one that repeats. The `else` branch of
    // processItem's catch parks a row that has burned its retry budget
    // `pending` on the 4h cooldown so it rejoins the queue on its own —
    // the same unattended spend the other two lanes do, one branch away
    // in the same file. Each park resets `attempts` to 0, so ungated the
    // row fails its way back here up to AUTO_REVIVE_MAX times, four
    // hours apart, for the life of the row.
    //
    // The attempt itself still runs: the row was `pending` when the
    // pass picked it up, and this gate governs what happens AFTER a
    // failure, not whether a queued run is honoured. So the claim under
    // test is the terminal state, not the call count.
    const jobId = addJob()
    const row = addAIQueueItem({ type: 'generate_cv', jobId })
    // attempts 12 -> 13 on this run: past the `attempts < 10` rate-limit
    // retry gate, and not a score_fit row, so control reaches the else.
    updateAIQueueItem(row.id, { status: 'pending', attempts: 12, autoRevives: 0, nextRetryAt: 0 })
    updateSettings(ALL_OFF)

    await processQueue()

    const after = getAIQueue()[0]
    // Terminal, not parked: nothing will wake this row on its own.
    expect(after.status).toBe('failed')
    expect(after.autoRevives ?? 0).toBe(0)
    // ...and no 4h re-run is scheduled behind it.
    expect(after.nextRetryAt).toBeLessThanOrEqual(Date.now())
  })

  it('...and IS parked with its switch on, so the case above has teeth', async () => {
    // The control. Without it "the row stayed failed" would be
    // indistinguishable from "the park path is broken".
    const jobId = addJob()
    const row = addAIQueueItem({ type: 'generate_cv', jobId })
    updateAIQueueItem(row.id, { status: 'pending', attempts: 12, autoRevives: 0, nextRetryAt: 0 })

    await processQueue()

    const after = getAIQueue()[0]
    expect(after.status).toBe('pending')
    expect(after.autoRevives).toBe(1)
    // attempts is reset, which is why ungated this row could repeat.
    expect(after.attempts).toBe(0)
    // Parked on the 4h cooldown, not due now.
    expect(after.nextRetryAt).toBeGreaterThan(Date.now() + 60 * 60 * 1000)
  })

  it('the Queue panel Retry is a manual wake-up and stays ungated', async () => {
    // The one revival that IS the user asking. Kept in this file so the
    // two ungated revivals above are read against the one that has a
    // reason to be.
    const { retryQueueItem } = await import('./aiQueue')
    const jobId = addJob()
    const row = addAIQueueItem({ type: 'generate_cv', jobId })
    updateAIQueueItem(row.id, { status: 'failed', attempts: 5, autoRevives: 3, nextRetryAt: 0 })
    updateSettings(ALL_OFF)
    retryQueueItem(row.id)
    expect(getAIQueue()[0].status).toBe('pending')
  })
})

describe('the retired Scan tab auto-tailor', () => {
  it('is refused by the gate, and a store still carrying its key changes nothing', async () => {
    // The finding this block was written to report is now RESOLVED by
    // removal rather than by merging: the Scan tab's "Auto-Queue" section,
    // `auto_tailor_on_scan`, `auto_tailor_min_fit` and the scan-time
    // producer at the old jobSearch.ts:1513 are all gone, so the user no
    // longer has two controls labelled "Auto-Queue" and one of them is
    // inert.
    //
    // What is left to assert is the part that could rot silently. The
    // retired key is NOT stripped from users' stores — an unknown key in
    // `settings` is inert and rewriting every user's file to remove one
    // would be the riskier operation — so a store can still hold
    // `auto_tailor_on_scan: true`, and nothing may read it. The gate that
    // refused the producer still refuses the same work when asked
    // directly, with the retired key set, so a future path that reads the
    // key back would fail here rather than quietly reopen the hole.
    const jobId = addJob()
    const { updateJob } = await import('./database')
    updateJob(jobId, { score: 0.9, fit_score_version: 0 })
    updateSettings({ ...ALL_OFF, auto_tailor_on_scan: true } as never)
    // The retired key is on, the job is well past auto_doc_min_fit, and
    // nothing is queued at all. Unfiltered for the same reason as the case
    // above: the trigger is per-unit now, so a `tailor_job_docs` filter
    // would stop being able to see a leak.
    expect(maybeAutoEnqueueDocs(jobId)).toBe(false)
    expect(getAIQueue()).toHaveLength(0)
    // And with the generation switches on, the only thing that queues this
    // job's documents is the fit-landing trigger — which reads no retired
    // key. It queues the two single-document units (see above).
    updateSettings({ auto_queue_cv: true, auto_queue_cover_letter: true })
    expect(maybeAutoEnqueueDocs(jobId)).toBe(true)
    expect(
      getAIQueue()
        .filter((q) => q.type === 'generate_cv' || q.type === 'generate_cover_letter')
        .map((q) => q.jobId)
    ).toEqual([jobId, jobId])
  })
})

describe('the doc comment that claims to be the inventory', () => {
it('agrees with the tree, producer for producer and fan-out included', () => {
    // This case used to pin the comment's DEFECT: it asserted the text
    // said "five automatic producers" and that it did NOT mention the
    // `tailor_job_docs` → review fan-out. Those were true of the shipped
    // comment and are false now that it is fixed, so the assertions are
    // inverted below rather than deleted: the claim is now derived from
    // the tree and required to match, so the comment cannot drift in
    // EITHER direction again. The comment is the document the next
    // reviewer trusts instead of counting — which is exactly how the two
    // ungated revival lanes stayed invisible.
    //
    // What the tree actually has: EIGHT automatic `enqueue` call sites — six
    // producers that queue on their own account, plus the two fallback rows
    // the job page's mount sweep queues through `documents:autoVerify` and
    // `ai:autoTailor`, which is what that sweep's rows are: the app's own
    // work, arriving on a page load rather than on a press. The four manual
    // ones are in main.ts and pinned above. The scan-time auto-tailor in
    // jobSearch.ts was a ninth and is retired, so it is absent from the list
    // and from the comment.
    const automatic = callSites().filter((c) => !c.manual)
    expect(automatic.map((c) => `${c.where}:${c.line}`).sort()).toEqual([
      'electron/aiQueue.ts:1004',
      'electron/aiQueue.ts:1112',
      'electron/aiQueue.ts:908',
      'electron/docsAutoQueue.ts:258',
      'electron/docsAutoQueue.ts:328',
      'electron/fitAutoScore.ts:191',
      'electron/fitScorer.ts:136',
      'electron/main.ts:746',
      'electron/main.ts:994'
    ])

    const src = readFileSync('electron/aiQueue.ts', 'utf8')
    const start = src.indexOf('There are ')
    expect(start).toBeGreaterThan(-1)
    // The comment wraps, so match against a whitespace-collapsed copy.
    const claim = src.slice(start, start + 700).replace(/^\s*\*\s?/gm, '').replace(/\s+/g, ' ')
    // The count it claims is the count the tree has.
    const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
    expect(claim, 'the comment must claim the tree\'s own count').toMatch(
      new RegExp(`There are ${WORDS[automatic.length]} automatic producers`)
    )
    // Every producer it names, including the fan-out this comment used
    // to omit (aiQueue.ts:1052 — a different producer from the
    // generation → review chaining at :872, which fires for a directly
    // queued generate_*). Both line numbers are the INVENTORY's, and the
    // two assertions above are what makes saying so here honest: a stale
    // number in this comment would be the same rot the case exists to
    // catch, one file over.
    expect(claim).toMatch(/fit-landing trigger in fitScorer/)
    expect(claim).toMatch(/generation→review\s*chaining/)
    expect(claim).toMatch(/review→regenerate loop/)
    expect(claim).toMatch(/tailor_job_docs→review fan-out/)
    expect(claim).toMatch(/fit\s*re-seeder in fitAutoScore/)
    // The sixth: the producer that took the retired one's post-scan work.
    expect(claim).toMatch(/documents backlog sweep in docsAutoQueue/)
    // The seventh and eighth: the mount sweep's two fallback rows, which
    // arrived with the automatic channels. Without these the comment could
    // claim a count the tree does not have, which is the same rot.
    expect(claim).toMatch(/documents:autoVerify/)
    expect(claim).toMatch(/ai:autoTailor/)
    // ...and the retirement is pinned in the other direction too, because
    // a comment that keeps naming a producer the tree no longer has is
    // the same rot this case was written to catch. Neither this file nor
    // aiQueue.ts may go on referring to the scan-time auto-tailor.
    expect(claim, 'the retired producer must not stay in the comment').not.toMatch(
      /scan-time auto-tailor/
    )
    expect(src).not.toMatch(/auto_tailor_on_scan|auto_tailor_min_fit/)
  })

  it('the rg the comment names cannot see the revival lanes, which is why they were ungated', () => {
    // The comment's own check — `rg -n "enqueue\(" electron src` — is
    // blind to both, which is why they read no setting and stayed
    // ungated. Both halves still hold: neither lane is an enqueue call,
    // and neither re-derives the rule from the raw settings. What changed
    // is that each now asks the one function that owns the rule.
    const src = readFileSync('electron/aiQueue.ts', 'utf8')
    const lanes: [string, string][] = [
      ['runPass', src.slice(src.indexOf('async function runPass()'), src.indexOf('function revive('))],
      [
        'reclaimInterruptedItems',
        src.slice(
          src.indexOf('export function reclaimInterruptedItems()'),
          src.indexOf('export function startQueueProcessor(')
        )
      ]
    ]
    for (const [name, body] of lanes) {
      expect(body.length, name).toBeGreaterThan(50)
      expect(body, `${name} must not call enqueue()`).not.toContain('enqueue(')
      // No settings read on either path, so nothing there can consult
      // the switches directly or disagree with the one gate.
      expect(body, `${name} must not read the auto_queue_* settings`).not.toMatch(/auto_queue_|getSettings/)
      // ...and it does ask the gate. Without this the assertions above
      // would also be satisfied by a lane that stayed ungated. The gate
      // for a lane is `mayReviveUnattended`, the narrowed one: a manual
      // row is exempt, so the lane cannot call `autoQueueAllows`
      // directly or it would refuse the user's own work.
      expect(body, `${name} must consult the restart gate`).toContain('mayReviveUnattended(')
      expect(body, `${name} must not gate manual rows away`).not.toContain('autoQueueAllows(')
    }
    // ...and the narrowed gate really is the switch, behind a manual-row
    // exemption. Asserted here rather than in the behavioural cases below
    // so a future edit that hardcodes `true` is caught too.
    const gate = src.slice(
      src.indexOf('function mayReviveUnattended('),
      src.indexOf('export function enqueue(')
    )
    expect(gate).toContain('manualQueued === true')
    expect(gate).toContain('autoQueueAllows(item)')
  })
})

// ---------------------------------------------------------------------------
// Part 3 — the origin is persisted, and the restart lanes gate on it.
//
// The rows in Part 2 all had no recorded origin, so they could only be
// treated as AUTOMATIC. That closed the spend leak but it also refused to
// revive a row the user had queued by hand, which is the promise the whole
// gate exists to protect. `manualQueued` is the row's own record of its
// origin, so a lane can now ask the narrower question: is this the user's
// work, or is it ours to keep spending on?
// ---------------------------------------------------------------------------

describe('the restart lanes gate on the row\'s recorded origin', () => {
  /** A `failed` row with a fresh revive budget, ready to be revived. */
  function failedRow(origin?: { manualQueued?: boolean }): number {
    const jobId = addJob()
    const row = addAIQueueItem({ type: 'generate_cv', jobId, ...origin })
    updateAIQueueItem(row.id, { status: 'failed', attempts: 5, autoRevives: 0, nextRetryAt: 0 })
    return row.id
  }

  it('revives a MANUAL failed row with its switch OFF — the restored behaviour', async () => {
    // The row a person queued, with auto_queue_cv off. Every version
    // before the revival lanes were gated revived this; the gate must not
    // have cost the user their own request. Same observable result as the
    // switch-on control below, which is the point: for a manual row the
    // switch is not consulted at all.
    failedRow({ manualQueued: true })
    updateSettings(ALL_OFF)

    await processQueue()

    const after = getAIQueue()[0]
    expect(after.status).toBe('pending')
    // Revived (0 -> 1), then the provider being down rescheduled it on the
    // 4h cooldown (1 -> 2). Two is a row that really ran again.
    expect(after.autoRevives).toBe(2)
    expect(calls('tailorDocument')).toBe(1)
  })

  it('does NOT revive an AUTOMATIC failed row with its switch OFF, and spends no increment', async () => {
    // The leak. `autoRevives` is asserted as well as `status` because a
    // gate that revived and then re-parked would leave the row looking
    // dormant while still having burned a full generation.
    failedRow({ manualQueued: false })
    updateSettings(ALL_OFF)

    await processQueue()

    const after = getAIQueue()[0]
    expect(after.status).toBe('failed')
    expect(after.autoRevives ?? 0).toBe(0)
    expect(calls('tailorDocument')).toBe(0)
  })

  it('reclaims a MANUAL row stranded `processing` at a crash, switch OFF', () => {
    // The one-shot lane. A user who queued by hand and then force-quit
    // mid-generation gets that generation resumed, exactly as before.
    const jobId = addJob()
    const row = addAIQueueItem({ type: 'generate_cv', jobId, manualQueued: true })
    updateAIQueueItem(row.id, { status: 'processing', nextRetryAt: 0 })
    updateSettings(ALL_OFF)

    reclaimInterruptedItems()

    expect(getAIQueue()[0].status).toBe('pending')
  })

  it('does NOT reclaim an AUTOMATIC row stranded `processing`, switch OFF', () => {
    const jobId = addJob()
    const row = addAIQueueItem({ type: 'generate_cv', jobId, manualQueued: false })
    updateAIQueueItem(row.id, { status: 'processing', nextRetryAt: 0 })
    updateSettings(ALL_OFF)

    reclaimInterruptedItems()

    expect(getAIQueue()[0].status).toBe('processing')
  })

  it('treats a LEGACY row with no origin field as AUTOMATIC, so the leak stays closed', () => {
    // The backward-compatibility case, and the one most likely to be got
    // wrong. Rows written by every version before `manualQueued` existed
    // carry no origin. Reading absent as MANUAL would hand every
    // pre-existing row a free pass and undo the gate for exactly the rows
    // it protects, so absent is AUTOMATIC.
    //
    // Constructed by writing the literal store shape rather than by
    // omitting the field from a typed call, so this cannot silently start
    // passing because the default changed.
    const jobId = addJob()
    const row = addAIQueueItem({ type: 'generate_cv', jobId })
    expect(getAIQueue()[0].manualQueued).toBeUndefined()
    updateAIQueueItem(row.id, { status: 'failed', attempts: 5, autoRevives: 0, nextRetryAt: 0 })
    updateSettings(ALL_OFF)

    return processQueue().then(() => {
      expect(getAIQueue()[0].status).toBe('failed')
      expect(getAIQueue()[0].autoRevives ?? 0).toBe(0)
      expect(calls('tailorDocument')).toBe(0)
    })
  })

  it('persists the origin: it survives a round trip through the store', async () => {
    // Without this, every case above would pass on a flag held in memory
    // and lost on restart — which is the bug the whole change exists to
    // fix, since the reclaim lane runs at startup. Written through
    // `enqueue` (the only producer of the field) and read back after a
    // full reload from disk.
    //
    // `persistStore` chains its write onto a promise, so a reload in the
    // same tick would read the file as it stood BEFORE the write; the
    // macrotask yield is what a real process restart gives us for free
    // (same shape as autoQueueSettings.test.ts's `simulateRestart`).
    const jobId = addJob()
    enqueue({ type: 'generate_cv', jobId }, { manual: true })
    enqueue({ type: 'generate_cover_letter', jobId }, { manual: false })

    // Drop the in-memory copy and read both rows back off disk.
    await new Promise((resolve) => setTimeout(resolve, 0))
    reloadStore()

    const rows = getAIQueue()
    const manualRow = rows.find((r) => r.type === 'generate_cv')!
    const autoRow = rows.find((r) => r.type === 'generate_cover_letter')!
    expect(manualRow.manualQueued, 'a manual enqueue keeps its origin').toBe(true)
    // Written explicitly `false` rather than left absent, so a fresh
    // automatic row is distinguishable from a pre-existing one.
    expect(autoRow.manualQueued, 'an automatic row is recorded as automatic').toBe(false)
  })

  it('a MANUAL re-add of an existing automatic row makes it manual for the lanes', () => {
    // The dedupe path. An automatic row already in the store, then the
    // user asks for that same work: the existing row is revived rather
    // than a second one added, so the origin has to travel on the patch —
    // otherwise the user's request would be recorded as the app's.
    const jobId = addJob()
    const row = addAIQueueItem({ type: 'generate_cv', jobId, manualQueued: false })
    updateAIQueueItem(row.id, { status: 'failed', attempts: 5, autoRevives: 0 })

    enqueue({ type: 'generate_cv', jobId }, { manual: true })

    const after = getAIQueue()
    // Still one row: the dedupe guard is unchanged.
    expect(after).toHaveLength(1)
    expect(after[0].manualQueued).toBe(true)
  })
})
