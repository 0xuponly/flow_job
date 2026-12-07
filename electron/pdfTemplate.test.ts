import { describe, it, expect, vi } from 'vitest'
import { buildPdfHtml } from './pdfTemplate'

// Manual PDF text-layer verification (when the Electron printToPDF pipeline
// is available):
//   1. Generate a PDF from the HTML returned by buildPdfHtml.
//   2. Run `pdftotext <pdf> -` and confirm that:
//      - section headers appear in order (EDUCATION, EXPERIENCE, SKILLS),
//      - each split line reads as "left text right text" (no reversed order),
//      - bullets are present as literal • characters, and
//      - contact info appears near the top as plain text.
// These HTML-level tests below assert the DOM order and structure that the
// PDF text layer mirrors.

vi.mock('./database', () => ({
  getDocument: vi.fn(() => null),
  getJob: vi.fn(() => null),
  // Per-provider spend ledger + the cap constants that ai.ts imports at
  // module scope. A partial ./database mock that omits them makes the
  // import fail outright, which surfaces as every assertion in the file
  // failing for a reason that has nothing to do with this file.
  DEFAULT_PROVIDER_CALL_CAP: 50,
  MIN_PROVIDER_CALL_CAP: 1,
  MAX_PROVIDER_CALL_CAP: 100000,
  PROVIDER_SPEND_WINDOW_MS: 86400000,
  recordProviderCall: vi.fn(),
  getProviderSpend: vi.fn(() => ({})),
  clearProviderSpend: vi.fn(),

}))

function cvContent() {
  return [
    'Jane Doe',
    'jane@example.com • (555) 123-4567',
    '',
    'EDUCATION',
    'University of Example\tBoston, MA',
    'B.S. Computer Science\tMay 2020',
    '',
    'EXPERIENCE',
    'Acme Corp\tSan Francisco, CA',
    'Software Engineer\tJan 2021 – Present',
    '- Built a TypeScript service handling 1M requests/day',
    '- Improved CI pipeline reducing build times by 30%',
    '',
    'SKILLS & INTERESTS',
    'Technical: TypeScript, React, Node.js, Python',
    'Language: English, Spanish',
  ].join('\n')
}

function coverLetterContent() {
  return [
    'Jane Doe',
    'jane@example.com',
    '',
    'Dear Hiring Manager,',
    '',
    'I am excited to apply for the Software Engineer role at Acme Corp.',
    '',
    'Best,',
    'Jane Doe',
  ].join('\n')
}

describe('buildPdfHtml', () => {
  it('renders section headers as semantic h2 elements for a CV', () => {
    const html = buildPdfHtml(cvContent(), 'cv', null, 1)
    expect(html).toMatch(/<h2 class="section-header">EDUCATION<\/h2>/)
    expect(html).toMatch(/<h2 class="section-header">EXPERIENCE<\/h2>/)
    expect(html).toMatch(/<h2 class="section-header">SKILLS &amp; INTERESTS<\/h2>/)
  })

  it('renders contact info in a parseable header', () => {
    const html = buildPdfHtml(cvContent(), 'cv', null, 1)
    expect(html).toMatch(/<header class="header">/)
    expect(html).toMatch(/<h1 class="name">Jane Doe<\/h1>/)
    expect(html).toMatch(/<div class="contact">jane@example\.com/)
  })

  it('uses flexbox split lines with left-to-right DOM order', () => {
    const html = buildPdfHtml(cvContent(), 'cv', null, 1)
    // No float-based right alignment.
    expect(html).not.toMatch(/float:\s*right/)
    // Flexbox is used instead.
    expect(html).toMatch(/display:\s*flex/)
    // Each split line has left span followed by right span in the DOM.
    expect(html).toMatch(/<div class="split-line"><span class="left">University of Example<\/span><span class="right">Boston, MA<\/span><\/div>/)
  })

  it('embeds real bullet markers in the text layer', () => {
    const html = buildPdfHtml(cvContent(), 'cv', null, 1)
    expect(html).toMatch(/<span class="bullet-marker">• <\/span>/)
    expect(html).toMatch(/<span class="bullet-marker">• <\/span>Built a TypeScript service/)
  })

  it('wraps cover letter body lines in paragraph tags', () => {
    const html = buildPdfHtml(coverLetterContent(), 'cover_letter', null, 1)
    expect(html).toMatch(/<p class="body-paragraph">Dear Hiring Manager,<\/p>/)
    expect(html).toMatch(/<p class="body-paragraph">I am excited to apply/)
    expect(html).toMatch(/<p class="body-paragraph">Best,\s*Jane Doe<\/p>/)
  })

  it('does not use table layouts', () => {
    const html = buildPdfHtml(cvContent(), 'cv', null, 1)
    expect(html).not.toMatch(/<table\b/i)
    expect(html).not.toMatch(/<td\b/i)
    expect(html).not.toMatch(/<tr\b/i)
  })

  it('keeps single-column layout', () => {
    const html = buildPdfHtml(cvContent(), 'cv', null, 1)
    expect(html).not.toMatch(/column-count/)
    expect(html).not.toMatch(/display:\s*grid/)
  })

  it('does not cull CV content at export time', () => {
    const exp = (n: number) => `Company ${n}\tCity, ST\nRole ${n}\tJan 2024 – Present\n- bullet\n`
    const oversized = `Name\nemail\n\nEXPERIENCE\n${exp(1)}${exp(2)}${exp(3)}${exp(4)}${exp(5)}${exp(6)}\n`
    const html = buildPdfHtml(oversized, 'cv', null, 1)
    // The downloaded file is the document, not a trimmed copy of it.
    // Fitting the page is the shrink-to-fit loop's job in main.ts.
    expect(html).toMatch(/Role 6/)
  })

  it('does not cull cover letter paragraphs at export time', () => {
    const oversized = 'A.\n\nB.\n\nC.\n\nD.\n\nE.\n\nF.'
    const html = buildPdfHtml(oversized, 'cover_letter', null, 1)
    expect(html).toMatch(/>E\./)
    expect(html).toMatch(/>F\./)
  })

  it('keeps every line of the skills section intact', () => {
    const html = buildPdfHtml(downloadedCvContent(), 'cv', null, 1)
    expect(html).toContain('Technical: SQL, Python, VBA, Data Analysis, Business Strategy, Agentic AI, Automation')
    expect(html).toContain('Language: English')
    expect(html).toContain('Interests: Reading, Fitness')
  })

  it('does not bullet the structural lines of an experience entry', () => {
    const html = buildPdfHtml(downloadedCvContent(), 'cv', null, 1)
    for (const line of ['2022 to present', 'Derivatives Trader', 'S.D. Capital - Toronto, Canada']) {
      expect(html).not.toMatch(
        new RegExp(`<span class="bullet-marker">• </span>${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
      )
    }
  })

  it('puts the job title above the organization and right-aligns the years', () => {
    const html = buildPdfHtml(downloadedCvContent(), 'cv', null, 1)
    const titleAt = html.indexOf('Derivatives Trader')
    const orgAt = html.indexOf('S.D. Capital - Toronto, Canada')
    expect(titleAt).toBeGreaterThan(-1)
    expect(orgAt).toBeGreaterThan(titleAt)
    expect(html).toMatch(
      /<div class="split-line"><span class="left">S\.D\. Capital - Toronto, Canada<\/span><span class="right">2022 to present<\/span><\/div>/
    )
    expect(html).toMatch(
      /<div class="split-line"><span class="left">TELUS Business Solutions - Toronto, Canada<\/span><span class="right">2019 to 2022<\/span><\/div>/
    )
  })

  it('bullets accomplishment lines that do not start with a listed verb', () => {
    const html = buildPdfHtml(downloadedCvContent(), 'cv', null, 1)
    for (const line of [
      'Assisted in identifying over 100 consumer-focused startups across eight industries.',
      'Supported financial analysis by scrutinizing revenue growth drivers.',
      'Aided in comparing budgeted versus actual figures using DCF models.'
    ]) {
      expect(html).toContain(`<span class="bullet-marker">• </span>${line}`)
      expect(html).not.toContain(`<div class="entry-title">${line}</div>`)
    }
  })

  it('keeps every entry line above its bullets', () => {
    const html = buildPdfHtml(downloadedCvContent(), 'cv', null, 1)
    const orgAt = html.indexOf('S.H. Consulting - Calgary, Canada')
    const firstBulletAt = html.indexOf('Assisted in identifying over 100 consumer-focused startups')
    expect(orgAt).toBeGreaterThan(-1)
    expect(firstBulletAt).toBeGreaterThan(orgAt)
  })

  it('does not bold lines in the leadership section', () => {
    const html = buildPdfHtml(downloadedCvContent(), 'cv', null, 1)
    const section = html.slice(html.indexOf('LEADERSHIP'))
    expect(section).toContain('CFA Level 1')
    expect(section).not.toMatch(/<div class="entry-title">CFA Level 1<\/div>/)
    expect(section).not.toMatch(/<span class="left">[^<]*<\/span>/)
  })
})

// Reconstructed from the text layer of a CV downloaded through
// documents:exportPdf: base-CV-style content with year-only ranges, no
// TAB separators, and a full Skills & Interests section.
function downloadedCvContent() {
  return [
    'IRFAN IBRAHIM',
    'irfansibrahim9@gmail.com | +1(587)718-7869 | Toronto, Canada M3C 0J5',
    '',
    'EDUCATION',
    'University of Alberta, Alberta School of Business\tEdmonton, Canada',
    'Bachelor of Commerce: Finance\t2018',
    '',
    'EXPERIENCE',
    '2022 to present',
    'Derivatives Trader',
    'S.D. Capital - Toronto, Canada',
    'Identified and executed trades across cryptocurrencies, equities, metals, and commodities.',
    'Employed price-action, orderflow, and narrative analysis to identify and execute +EV trade opportunities.',
    '',
    '2019 to 2022',
    'Financial Analyst II, Business Strategy Development (FP&A)',
    'TELUS Business Solutions - Toronto, Canada',
    'Managed ETL processes for financial & customer data using SQL, Python, and VBA.',
    '',
    '2017 to 2017',
    'Junior Investment Research Analyst',
    'S.H. Consulting - Calgary, Canada',
    'Assisted in identifying over 100 consumer-focused startups across eight industries.',
    'Supported financial analysis by scrutinizing revenue growth drivers.',
    'Aided in comparing budgeted versus actual figures using DCF models.',
    '',
    'LEADERSHIP & ACTIVITIES',
    'CFA Level 1',
    '',
    'SKILLS & INTERESTS',
    'Technical: SQL, Python, VBA, Data Analysis, Business Strategy, Agentic AI, Automation',
    'Language: English',
    'Interests: Reading, Fitness',
  ].join('\n')
}
