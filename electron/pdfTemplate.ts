const sectionHeaders = new Set([
  'professional summary', 'summary', 'profile',
  'core competencies', 'competencies', 'skills', 'qualifications', 'technical skills',
  'professional experience', 'experience', 'work history', 'work experience',
  'education',
  'certifications', 'languages', 'interests', 'skills & interests', 'skills and interests',
  'projects', 'project experience',
  'leadership & activities', 'leadership and activities', 'activities', 'leadership',
  'publications', 'honors & awards', 'honors and awards', 'awards',
  'additional information', 'additional'
])

function stripMarkdown(s: string): string {
  return s
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/_(.+?)_/g, '$1')
}

function isHeader(s: string): boolean {
  const cleaned = stripMarkdown(s).toLowerCase().trim()
  return sectionHeaders.has(cleaned) || (/^[a-z\s&]+$/.test(cleaned) && sectionHeaders.has(cleaned.replace(/[^a-z\s&]/g, '').trim()))
}

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const bulletVerbs = /^(accomplished|achieved|led|managed|developed|created|implemented|designed|built|launched|delivered|improved|reduced|increased|generated|established|negotiated|coordinated|directed|spearheaded|introduced|optimized|transformed|piloted|engineered|produced|executed|authored|published|presented|mentored|trained|recruited|hired|fostered|cultivated|prepared|conducted|analyzed|analysed|evaluated|assessed|facilitated|collaborated|organized|supervised|overhauled|streamlined|consolidated|architected|championed|drove|drafted|formulated|identified|integrated|maintained|monitored|performed|pioneered|promoted|recommended|scheduled|secured|solved|standardized|strengthened|taught|wrote)/i

// Sections whose entries are structured blocks (title / organization /
// dates) rather than free prose.
const EXPERIENCE_HEADERS = new Set([
  'professional experience', 'experience', 'work history', 'work experience',
  'projects', 'project experience'
])

const LEADERSHIP_HEADERS = new Set([
  'leadership & activities', 'leadership and activities', 'activities', 'leadership'
])

type SectionKind = 'experience' | 'leadership' | 'education' | 'skills' | 'other'

function sectionKind(header: string): SectionKind {
  const h = stripMarkdown(header).toLowerCase().trim()
  if (EXPERIENCE_HEADERS.has(h)) return 'experience'
  if (LEADERSHIP_HEADERS.has(h)) return 'leadership'
  if (h === 'education') return 'education'
  if (
    h === 'skills & interests' || h === 'skills and interests' || h === 'skills' ||
    h === 'interests' || h === 'technical skills' || h === 'core competencies' ||
    h === 'competencies' || h === 'qualifications' || h === 'certifications' ||
    h === 'languages' || h === 'additional information' || h === 'additional'
  ) return 'skills'
  return 'other'
}

function splitTab(label: string, rest: string): [string, string] {
  return [label.replace(/^\*+|\*+$/g, '').trim(), rest.trim()]
}

// Detect right-aligned suffix separated by 3+ spaces:
//   "Title    Month Year – Month Year"   (date range)
//   "Org      City, State"               (location)
// Location side: "City, ST" or "City, ST Zip" or "City, Country"
const dateRangeRe = /\s{3,}\b([A-Z][a-z]+\.?\s+\d{4}\s*[–\-—]+\s*(?:[A-Z][a-z]+\.?\s+\d{4}|Present)|[A-Z][a-z]+\.?\s+\d{4})\b$/
const locationSuffixRe = /\s{3,}\b([A-Z][^,]{2,30},\s*(?:[A-Z]{2}|[A-Z][a-z]+)(?:\s+\d{5})?)$/

// A line that is ONLY a date or date range: "2022 to present",
// "2019 - 2022", "Jan 2020 – Mar 2023", "May 2020", "2018".
const MONTH = '(?:[A-Z][a-z]+\\.?\\s+)?'
const dateOnlyRe = new RegExp(
  `^${MONTH}\\d{4}\\s*(?:[–\\-—]|to)\\s*(?:present|current|${MONTH}\\d{4})$`,
  'i'
)
const singleDateRe = new RegExp(`^${MONTH}\\d{4}$`, 'i')

function isDateOnly(s: string): boolean {
  const t = stripMarkdown(s).trim()
  return dateOnlyRe.test(t) || singleDateRe.test(t)
}

// "S.D. Capital - Toronto, Canada", "Acme Corp | San Francisco, CA",
// "TELUS Business Solutions – Toronto, Canada"
const orgSeparatorRe = /\s[-–—|]\s/
// "..., Toronto, Canada" / "..., San Francisco, CA" / "..., Boston, MA 02115"
const trailingLocationRe = /,\s*(?:[A-Z]{2}(?:\s+\d{5})?|[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})$/

function looksLikeOrg(s: string): boolean {
  const t = stripMarkdown(s).trim()
  if (t.length === 0 || t.length > 100) return false
  if (/[.!?]$/.test(t)) return false
  return orgSeparatorRe.test(t) || trailingLocationRe.test(t)
}

function looksLikeLocation(s: string): boolean {
  const t = stripMarkdown(s).trim()
  return /^[A-Z][^,]{1,30},\s*(?:[A-Z]{2}(?:\s+\d{5})?|[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})$/.test(t)
}

// An accomplishment line: starts with a known action verb, or with any
// past-tense verb ("Assisted", "Supported", "Aided"), which the curated
// list will never fully cover.
const pastTenseRe = /^[A-Z][a-z]+ed\b/
function isActionLine(s: string): boolean {
  const t = stripMarkdown(s).trim()
  return bulletVerbs.test(t) || pastTenseRe.test(t)
}

function splitLineHtml(left: string, right: string, plain = false): string {
  // Flexbox keeps the DOM reading order left-to-right while visually
  // pushing the right side to the margin. This is safer for ATS text
  // extraction than float:right, which can reverse the perceived order.
  const cls = plain ? 'split-line plain' : 'split-line'
  return `<div class="${cls}"><span class="left">${esc(left)}</span><span class="right">${esc(right)}</span></div>\n`
}

function bulletHtml(text: string): string {
  // Embed the bullet character directly so the text layer is intact even
  // if a CSS parser strips the ::before pseudo-element.
  return `<div class="bullet"><span class="bullet-marker">• </span>${esc(text)}</div>\n`
}

function sectionHeaderHtml(text: string): string {
  // Semantic heading improves ATS parseability and accessibility.
  return `<h2 class="section-header">${esc(text)}</h2>\n`
}

function bodyLineHtml(text: string): string {
  return `<div class="body-line">${esc(text)}</div>\n`
}

function entryTitleHtml(text: string): string {
  return `<div class="entry-title">${esc(text)}</div>\n`
}

// Wide-gap / TAB split of one line into a left label and a right suffix,
// or null when the line has neither.
function splitWide(cleaned: string): [string, string] | null {
  if (cleaned.includes('\t')) {
    const parts = cleaned.split('\t')
    return splitTab(parts[0], parts.slice(1).join(' '))
  }
  const m = cleaned.match(dateRangeRe) || cleaned.match(locationSuffixRe)
  if (m && m.index !== undefined) {
    const label = cleaned.slice(0, m.index).replace(/^\*+|\*+$/g, '').trim()
    const rest = cleaned.slice(m.index).replace(/^\s+/, '').trim()
    if (label) return [label, rest]
  }
  return null
}

interface EntryParts {
  dates: string[]
  titles: string[]
  orgs: string[]
  content: string[]
}

// The tokens of one entry line: a wide-gap/TAB split yields two,
// a pipe-separated line yields each part, anything else is itself.
function entryTokens(cleaned: string): string[] {
  const wide = splitWide(cleaned)
  if (wide) return [wide[0], wide[1]]
  if (cleaned.includes('|') && cleaned.length < 120) {
    return cleaned.split('|').map((s) => s.replace(/^\*+|\*+$/g, '').trim()).filter(Boolean)
  }
  return [cleaned]
}

function classifyEntryLines(lines: string[], parts: EntryParts): void {
  for (const line of lines) {
    for (const token of entryTokens(line)) {
      if (isDateOnly(token)) {
        parts.dates.push(token)
        continue
      }
      if (looksLikeOrg(token)) {
        parts.orgs.push(token)
        continue
      }
      if (looksLikeLocation(token) && parts.titles.length > 0 && parts.orgs.length === 0) {
        // "Acme Corp" on one line, "San Francisco, CA" on the next.
        const title = parts.titles.pop()!
        parts.orgs.push(`${title}, ${token}`)
        continue
      }
      // Once an entry header exists, a plain line is the entry's body
      // (accomplishments), never another title. Long or sentence-like
      // lines are body content even before the header is complete.
      const headerSeen = parts.titles.length > 0 && (parts.orgs.length > 0 || parts.dates.length > 0)
      const looksLikeContent =
        isActionLine(token) ||
        /[.!?]$/.test(token) ||
        token.length > 60 ||
        (headerSeen && token.length > 30)
      if (looksLikeContent) {
        parts.content.push(token)
      } else {
        parts.titles.push(token)
      }
    }
  }
}

// One entry block (the consecutive non-bullet lines of an experience
// entry, in whatever order the source wrote them) rendered in the
// canonical order: title first, then organization/location with the
// dates right-aligned on that line, then the entry's bullets.
function renderEntryBlock(lines: string[]): string {
  const parts: EntryParts = { dates: [], titles: [], orgs: [], content: [] }
  classifyEntryLines(lines, parts)
  const dates = [...parts.dates]
  const titles = [...parts.titles]
  const orgs = [...parts.orgs]

  let out = ''
  // A date with no organization line belongs on the title line.
  if (orgs.length === 0 && titles.length > 0 && dates.length > 0) {
    out += splitLineHtml(titles.shift()!, dates.shift()!)
  }
  for (const title of titles) out += entryTitleHtml(title)
  for (const org of orgs) out += splitLineHtml(org, dates.shift() ?? '')
  while (dates.length > 0) out += splitLineHtml('', dates.shift()!)
  for (const line of parts.content) {
    out += isActionLine(line) || line.length > 45 ? bulletHtml(line) : bodyLineHtml(line)
  }
  return out
}

export function buildPdfHtml(content: string, docType: string, _documentId: number | null, scale: number): string {
  const isCoverLetter = docType === 'cover_letter'
  const lines = content.split('\n')
  let htmlBody = ''
  let headerCollected = false
  const headerLines: string[] = []
  let section: SectionKind = 'other'
  let entryBlock: string[] = []
  let inParagraph = false

  function closeParagraph() {
    if (inParagraph) {
      htmlBody += '</p>\n'
      inParagraph = false
    }
  }

  function openParagraph() {
    if (!inParagraph) {
      htmlBody += '<p class="body-paragraph">'
      inParagraph = true
    } else {
      htmlBody += ' '
    }
  }

  function flushEntryBlock() {
    if (entryBlock.length === 0) return
    htmlBody += renderEntryBlock(entryBlock)
    entryBlock = []
  }

  for (const raw of lines) {
    const trimmed = raw.trim()
    const cleaned = stripMarkdown(trimmed).trim()
    if (!cleaned) {
      flushEntryBlock()
      closeParagraph()
      htmlBody += '<div class="spacer"></div>\n'
      continue
    }

    const sect = isHeader(trimmed)
    const hasTab = cleaned.includes('\t')
    const hasMultiSpace = dateRangeRe.test(cleaned) || locationSuffixRe.test(cleaned)
    const isBullet = /^([•-]|\*\s|\d+[.)])/.test(cleaned) || bulletVerbs.test(cleaned)

    if (sect) {
      flushEntryBlock()
      closeParagraph()
      section = sectionKind(trimmed)
      if (!headerCollected) headerCollected = true
      htmlBody += sectionHeaderHtml(cleaned)
      continue
    }

    if (!headerCollected) {
      // Cover-letter salutations and dates should not be absorbed into the
      // contact header; cap the header at two lines for cover letters.
      const looksLikeSalutation = /^dear\b/i.test(cleaned)
      const looksLikeDate = /^\w+\s+\d{1,2},?\s+\d{4}$/i.test(cleaned)
      const headerCap = isCoverLetter ? 2 : 3
      if (isBullet || looksLikeSalutation || looksLikeDate) {
        headerCollected = true
      } else if (headerLines.length < headerCap) {
        headerLines.push(cleaned)
        continue
      } else {
        headerCollected = true
      }
    }

    if (section === 'experience') {
      // Entry structure (title / organization / dates) is grouped and
      // re-ordered as a block; real bullets close the block.
      if (isBullet) {
        flushEntryBlock()
        closeParagraph()
        const text = cleaned.replace(/^[•\-*\d.()\]\s]+/, '')
        htmlBody += bulletHtml(text)
      } else {
        entryBlock.push(cleaned)
      }
      continue
    }

    if (isBullet) {
      closeParagraph()
      const text = cleaned.replace(/^[•\-*\d.()\]\s]+/, '')
      htmlBody += bulletHtml(text)
      continue
    }

    if (hasTab) {
      closeParagraph()
      const parts = cleaned.split('\t')
      const [label, rest] = splitTab(parts[0], parts.slice(1).join(' '))
      htmlBody += splitLineHtml(label, rest, section === 'leadership')
    } else if (hasMultiSpace) {
      closeParagraph()
      const m = cleaned.match(dateRangeRe) || cleaned.match(locationSuffixRe)!
      const label = cleaned.slice(0, m.index).replace(/^\*+|\*+$/g, '').trim()
      const rest = cleaned.slice(m.index).replace(/^\s+/, '').trim()
      htmlBody += splitLineHtml(label, rest, section === 'leadership')
    } else if (section === 'education' && isDateOnly(cleaned)) {
      closeParagraph()
      htmlBody += splitLineHtml('', cleaned)
    } else if (cleaned.includes('|') && cleaned.length < 120) {
      closeParagraph()
      const parts = cleaned.split('|').map(s => s.replace(/^\*+|\*+$/g, '').trim())
      htmlBody += splitLineHtml(parts[0], parts.slice(1).join(' | '))
    } else if (isCoverLetter) {
      openParagraph()
      htmlBody += esc(cleaned)
    } else {
      closeParagraph()
      htmlBody += bodyLineHtml(cleaned)
    }
  }

  flushEntryBlock()
  closeParagraph()

  const headerHtml = headerLines.length > 0
    ? `<header class="header">${headerLines.map((l, j) => j === 0 ? `<h1 class="name">${esc(l)}</h1>` : `<div class="contact">${esc(l)}</div>`).join('\n')}</header>`
    : ''

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><style>
  @page { margin: 0.6in 0.7in; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Calibri, 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 11pt; line-height: 1.2; color: #000; }
  .header { text-align: center; margin-bottom: 10px; }
  .name { font-size: 12pt; font-weight: bold; }
  .contact { font-size: 10pt; color: #222; }
  .section-header { text-align: center; font-weight: bold; font-size: 11pt; margin-top: 12px; margin-bottom: 3px; }
  .split-line { display: flex; justify-content: space-between; margin-bottom: 1px; }
  .split-line .left { font-weight: bold; }
  .split-line.plain .left { font-weight: normal; }
  .split-line .right { text-align: right; }
  .entry-title { font-weight: bold; margin-bottom: 1px; }
  .bullet { display: flex; margin-bottom: 1px; padding-left: 10px; }
  .bullet-marker { flex-shrink: 0; width: 10px; }
  .body-line { margin-bottom: 1px; }
  .body-paragraph { margin-bottom: 6px; }
  .spacer { height: 6px; }
  .scale-wrapper { transform: scale(${scale}); transform-origin: top left; width: ${(100 / scale).toFixed(4)}%; }
</style></head>
<body>
<div class="scale-wrapper">
${headerHtml}
${htmlBody}
</div>
</body>
</html>`
}
