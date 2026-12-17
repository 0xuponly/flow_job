import { describe, it, expect } from 'vitest'
import {
  atsCoverageFor,
  atsKeywordsForPrompt,
  atsMissingFor,
  buildAtsProfile,
  canonicalKey,
  conceptKey,
  isAtsKeywordPresent,
  stemToken,
  variantsFor
} from './atsProfile'
import type { AtsKeyword, KeywordEntry, KeywordResult } from './types'

function result(over: Partial<KeywordResult> = {}): KeywordResult {
  return { keywords: [], refinedByLlm: false, unknownPhrases: [], ...over }
}

describe('buildAtsProfile', () => {
  it('returns an empty profile for an empty result', () => {
    expect(buildAtsProfile(result())).toEqual({ title: null, keywords: [] })
  })

  it('normalizes and keeps the job title even with no keywords', () => {
    const profile = buildAtsProfile(result(), { jobTitle: '  Senior   Backend Engineer ' })
    expect(profile.title).toBe('Senior Backend Engineer')
    expect(profile.keywords).toHaveLength(1)
    expect(profile.keywords[0]).toEqual({
      phrase: 'Senior Backend Engineer',
      category: 'title',
      must: true,
      credential: false,
      weight: 1,
      variants: expect.arrayContaining(['Senior Backend Engineer', 'senior backend engineer']),
      sources: ['title']
    })
  })
})

describe('canonicalization', () => {
  it('collapses every spelling of one concept to one key', () => {
    const key = canonicalKey('postgres')
    expect(canonicalKey('PostgreSQL')).toBe(key)
    expect(canonicalKey('psql')).toBe(key)
    expect(canonicalKey('k8s')).toBe(canonicalKey('kubernetes'))
    expect(canonicalKey('ml')).toBe(canonicalKey('machine learning'))
  })

  it('collapses multi-token aliases', () => {
    expect(canonicalKey('Amazon Web Services')).toBe(canonicalKey('aws'))
    expect(variantsFor('aws')).toEqual(expect.arrayContaining(['aws', 'amazon web services']))
  })

  it('is idempotent on canonical keys', () => {
    expect(canonicalKey(canonicalKey('PostgreSQL'))).toBe(canonicalKey('PostgreSQL'))
  })

  it('stems plurals and common verb endings for matching only', () => {
    expect(stemToken('containers')).toBe(stemToken('container'))
    expect(stemToken('orchestrating')).toBe(stemToken('orchestrate'))
    expect(conceptKey('Containers')).toBe(conceptKey('container'))
  })

  it('stems plural forms without eating the base word', () => {
    expect(stemToken('databases')).toBe(stemToken('database'))
    expect(stemToken('classes')).toBe(stemToken('class'))
    expect(stemToken('processes')).toBe(stemToken('process'))
    expect(stemToken('aws')).toBe('aws')
  })

  it('stems an -ing noun and its plural to the same token', () => {
    // "strings" used to lose only the plural ("string"), while "string"
    // itself hit the -ing rule ("str"), so the pair never met. The plural
    // is unwrapped before the verb endings now.
    expect(stemToken('strings')).toBe(stemToken('string'))
    expect(stemToken('buildings')).toBe(stemToken('building'))
  })
})

describe('concept merge and metadata', () => {
  it('emits one entry per concept, merging section evidence', () => {
    const profile = buildAtsProfile(result({
      keywords: [
        { phrase: 'python', weight: 0.5, category: 'hard', source: 'title' },
        { phrase: 'python', weight: 0.7, category: 'hard', source: 'required' },
        { phrase: 'python', weight: 0.4, category: 'hard', source: 'body' }
      ]
    }))
    const python = profile.keywords.filter((k) => k.phrase === 'python')
    expect(python).toHaveLength(1)
    expect(python[0].sources).toEqual(['title', 'required', 'body'])
    expect(python[0].must).toBe(true)
    expect(python[0].weight).toBeGreaterThan(0)
  })

  it('marks nice-to-have when only preferred/body evidence exists', () => {
    const profile = buildAtsProfile(result({
      keywords: [{ phrase: 'rust', weight: 0.5, category: 'hard', source: 'preferred' }]
    }))
    expect(profile.keywords[0].must).toBe(false)
  })

  it('upgrades a keyword matching the job title in place', () => {
    const profile = buildAtsProfile(
      result({
        keywords: [{ phrase: 'kubernetes', weight: 0.5, category: 'hard', source: 'required' }]
      }),
      { jobTitle: 'Kubernetes' }
    )
    expect(profile.keywords).toHaveLength(1)
    const [k8s] = profile.keywords
    expect(k8s.category).toBe('title')
    expect(k8s.must).toBe(true)
    expect(k8s.weight).toBe(1)
    expect(k8s.sources).toContain('title')
    expect(k8s.variants).toEqual(expect.arrayContaining(['Kubernetes', 'kubernetes']))
  })

  it('merges spellings of one concept and displays the curated form', () => {
    const profile = buildAtsProfile(result({
      keywords: [
        { phrase: 'postgres', weight: 0.5, category: 'hard', source: 'body' },
        { phrase: 'PostgreSQL', weight: 0.6, category: 'hard', source: 'required' },
        { phrase: 'psql', weight: 0.4, category: 'hard', source: 'body' }
      ]
    }))
    expect(profile.keywords).toHaveLength(1)
    expect(profile.keywords[0].phrase).toBe('PostgreSQL')
    expect(profile.keywords[0].variants).toEqual(
      expect.arrayContaining(['postgres', 'PostgreSQL', 'psql'])
    )
  })

  it('flags certifications and credential phrases', () => {
    const profile = buildAtsProfile(result({
      keywords: [
        { phrase: 'cfa', weight: 0.8, category: 'cert', source: 'required' },
        { phrase: 'cpa', weight: 0.7, category: 'hard', source: 'required' }
      ]
    }))
    const cfa = profile.keywords.find((k) => k.phrase === 'CFA') ?? profile.keywords.find((k) => k.phrase === 'cfa')
    expect(cfa?.credential).toBe(true)
    expect(cfa?.category).toBe('cert')
    expect(profile.keywords.find((k) => k.phrase.toLowerCase() === 'cpa')?.credential).toBe(true)
  })
})

describe('ATS eligibility', () => {
  it('drops soft skills and seniority cues from the ATS set', () => {
    const profile = buildAtsProfile(result({
      keywords: [
        { phrase: 'communication', weight: 0.9, category: 'soft', source: 'body' },
        { phrase: 'senior', weight: 0.8, category: 'seniority', source: 'title' },
        { phrase: 'python', weight: 0.6, category: 'hard', source: 'required' }
      ]
    }))
    expect(profile.keywords.map((k) => k.phrase)).toEqual(['python'])
  })

  it('drops single-character and generic filler phrases', () => {
    const profile = buildAtsProfile(result({
      keywords: [
        { phrase: 'r', weight: 0.9, category: 'hard', source: 'required' },
        { phrase: 'teamwork', weight: 0.9, category: 'hard', source: 'required' },
        { phrase: 'detail oriented', weight: 0.9, category: 'hard', source: 'body' },
        { phrase: 'aws', weight: 0.5, category: 'hard', source: 'required' }
      ]
    }))
    expect(profile.keywords.map((k) => k.phrase)).toEqual(['aws'])
  })

  it('rejects single-token unknown phrases from weak sections only', () => {
    const profile = buildAtsProfile(result({
      keywords: [
        { phrase: 'obscureframework', weight: 0.8, category: 'hard', source: 'body' },
        { phrase: 'temporal', weight: 0.8, category: 'hard', source: 'required' },
        { phrase: 'event sourcing', weight: 0.8, category: 'hard', source: 'body' }
      ]
    }))
    expect(profile.keywords.map((k) => k.phrase)).toContain('temporal')
    expect(profile.keywords.map((k) => k.phrase)).toContain('event sourcing')
    expect(profile.keywords.map((k) => k.phrase)).not.toContain('obscureframework')
  })
})

describe('containment and ranking', () => {
  it('drops a sub-phrase of a longer kept phrase but keeps distinct tokens', () => {
    const profile = buildAtsProfile(result({
      keywords: [
        { phrase: 'aws', weight: 0.9, category: 'hard', source: 'required' },
        { phrase: 'aws solutions architect', weight: 0.8, category: 'hard', source: 'required' },
        { phrase: 'java', weight: 0.7, category: 'hard', source: 'required' },
        { phrase: 'javascript', weight: 0.7, category: 'hard', source: 'required' }
      ]
    }))
    // The allowlist curates display casing ("AWS Solutions Architect");
    // compare case-insensitively so the test is about containment.
    const phrases = profile.keywords.map((k) => k.phrase.toLowerCase())
    expect(phrases).not.toContain('aws')
    expect(phrases).toContain('aws solutions architect')
    // java is a token-prefix of javascript, not a token sub-sequence.
    expect(phrases).toContain('java')
    expect(phrases).toContain('javascript')
  })

  it('weights a title match above a body match', () => {
    const profile = buildAtsProfile(result({
      keywords: [
        { phrase: 'python', weight: 0.5, category: 'hard', source: 'body' },
        { phrase: 'kubernetes', weight: 0.5, category: 'hard', source: 'title' }
      ]
    }))
    const byPhrase = new Map(profile.keywords.map((k) => [k.phrase, k.weight]))
    expect(byPhrase.get('kubernetes')!).toBeGreaterThan(byPhrase.get('python')!)
  })

  it('never prunes the title entry as a sub-phrase of a longer keyword', () => {
    const profile = buildAtsProfile(
      result({
        keywords: [
          { phrase: 'senior python developer', weight: 0.6, category: 'hard', source: 'body' }
        ]
      }),
      { jobTitle: 'Python Developer' }
    )
    const phrases = profile.keywords.map((k) => k.phrase)
    expect(phrases).toContain('senior python developer')
    expect(profile.keywords.find((k) => k.category === 'title')?.phrase).toBe('Python Developer')
  })

  it('does not let a nice-to-have super-phrase prune a must-have', () => {
    const profile = buildAtsProfile(result({
      keywords: [
        { phrase: 'python', weight: 0.8, category: 'hard', source: 'required' },
        { phrase: 'python developer', weight: 0.6, category: 'hard', source: 'body' }
      ]
    }))
    const phrases = profile.keywords.map((k) => k.phrase)
    expect(phrases).toContain('python')
    expect(phrases).toContain('python developer')
    expect(profile.keywords.find((k) => k.phrase === 'python')?.must).toBe(true)
  })

  it('prunes a plural sub-phrase using concept tokens', () => {
    const profile = buildAtsProfile(result({
      keywords: [
        { phrase: 'containers', weight: 0.8, category: 'hard', source: 'required' },
        { phrase: 'container orchestration', weight: 0.7, category: 'hard', source: 'required' }
      ]
    }))
    const phrases = profile.keywords.map((k) => k.phrase.toLowerCase())
    expect(phrases).not.toContain('containers')
    expect(phrases).toContain('container orchestration')
  })

  it('puts must-haves before nice-to-haves and caps at 25', () => {
    const keywords: KeywordEntry[] = Array.from({ length: 30 }, (_, i) => ({
      // Multi-token so unknown phrases survive ATS eligibility.
      phrase: `skill${i} framework`,
      weight: 1 - i / 100,
      category: 'hard',
      source: i === 29 ? 'preferred' : 'body'
    }))
    keywords.push({ phrase: 'python', weight: 0.1, category: 'hard', source: 'required' })
    const profile = buildAtsProfile(result({ keywords }))
    expect(profile.keywords).toHaveLength(25)
    expect(profile.keywords[0].phrase).toBe('python')
    expect(profile.keywords[0].must).toBe(true)
  })
})

function ats(over: Partial<AtsKeyword>): AtsKeyword {
  return {
    phrase: 'python', category: 'skill', must: false, credential: false,
    weight: 0.5, variants: ['python'], sources: ['body'], ...over
  }
}

describe('ATS matching', () => {
  it('matches through aliases and plurals', () => {
    const pg = ats({ phrase: 'PostgreSQL', variants: ['PostgreSQL', 'postgres'] })
    expect(isAtsKeywordPresent('Built services on Postgres', pg)).toBe(true)
    const container = ats({ phrase: 'container', variants: ['container'] })
    expect(isAtsKeywordPresent('managed containers at scale', container)).toBe(true)
  })

  it('does not match java inside javascript', () => {
    const java = ats({ phrase: 'java', variants: ['java'] })
    expect(isAtsKeywordPresent('TypeScript and JavaScript', java)).toBe(false)
  })

  it('matches keywords whose punctuation separates tokens', () => {
    expect(
      isAtsKeywordPresent('CI/CD pipelines', ats({ phrase: 'ci/cd', variants: ['ci/cd'] }))
    ).toBe(true)
    expect(
      isAtsKeywordPresent('Built with Node.js', ats({ phrase: 'node.js', variants: ['node.js'] }))
    ).toBe(true)
  })

  it('matches a verb keyword against its past tense without loosening short tokens', () => {
    expect(
      isAtsKeywordPresent('orchestrated deployments', ats({ phrase: 'orchestrate', variants: ['orchestrate'] }))
    ).toBe(true)
    expect(isAtsKeywordPresent('god objects', ats({ phrase: 'go', variants: ['go'] }))).toBe(false)
  })

  it('computes coverage and missing lists', () => {
    const keywords = [ats({ phrase: 'python' }), ats({ phrase: 'kubernetes', variants: ['kubernetes'] })]
    expect(atsCoverageFor('Python and k8s', keywords)).toBe(0.5)
    expect(atsMissingFor('Python and k8s', keywords)).toEqual(['kubernetes'])
  })
})

describe('atsKeywordsForPrompt', () => {
  it('marks credentials as base-CV-only and leaves skills plain', () => {
    const out = atsKeywordsForPrompt([
      ats({ phrase: 'python' }),
      ats({ phrase: 'CPA', category: 'cert', credential: true })
    ])
    expect(out).toEqual(['python', 'CPA (credential - only if present in the Base CV)'])
  })

  it('returns an empty list for no keywords', () => {
    expect(atsKeywordsForPrompt([])).toEqual([])
  })

  it('preserves profile order', () => {
    const out = atsKeywordsForPrompt([
      ats({ phrase: 'python', must: true }),
      ats({ phrase: 'rust', must: false })
    ])
    expect(out).toEqual(['python', 'rust'])
  })
})

describe('fixture: messy JD', () => {
  it('produces a unique, must-first, noise-free ATS set', () => {
    const profile = buildAtsProfile(
      result({
        keywords: [
          { phrase: 'postgresql', weight: 0.9, category: 'hard', source: 'required' },
          { phrase: 'postgres', weight: 0.8, category: 'hard', source: 'body' },
          { phrase: 'communication', weight: 0.95, category: 'soft', source: 'body' },
          { phrase: 'r', weight: 0.9, category: 'hard', source: 'required' },
          { phrase: 'kubernetes', weight: 0.7, category: 'hard', source: 'preferred' },
          { phrase: 'teamwork', weight: 0.9, category: 'hard', source: 'body' },
          { phrase: 'cfa', weight: 0.6, category: 'cert', source: 'preferred' }
        ]
      }),
      { jobTitle: 'Backend Engineer' }
    )
    const phrases = profile.keywords.map((k) => k.phrase)
    expect(profile.keywords[0].category).toBe('title')
    expect(profile.keywords[0].must).toBe(true)
    // postgresql and postgres are one concept, and R/communication/teamwork are gone.
    expect(phrases.filter((p) => /postgres/i.test(p))).toHaveLength(1)
    expect(phrases).not.toContain('r')
    expect(phrases).not.toContain('communication')
    expect(phrases).not.toContain('teamwork')
    // The credential survives with its flag.
    const cfa = profile.keywords.find((k) => k.phrase.toLowerCase() === 'cfa')!
    expect(cfa.credential).toBe(true)
  })
})
