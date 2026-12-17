import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { AtsKeywordPanel } from './AtsKeywordPanel'
import type { AtsKeyword } from '../types'

function kw(over: Partial<AtsKeyword>): AtsKeyword {
  return {
    phrase: 'python', category: 'skill', must: false, credential: false,
    weight: 0.5, variants: ['python'], sources: ['body'], ...over
  }
}

describe('AtsKeywordPanel', () => {
  it('renders nothing without keywords', () => {
    const { container } = render(<AtsKeywordPanel keywords={[]} />)
    expect(container.firstChild).toBeNull()
  })

  it('groups by ATS category and shows must/credential badges', () => {
    render(<AtsKeywordPanel keywords={[
      kw({ phrase: 'Senior Backend Engineer', category: 'title', must: true }),
      kw({ phrase: 'python', must: true }),
      kw({ phrase: 'CPA', category: 'cert', credential: true })
    ]} />)
    expect(screen.getByText('Job Title')).toBeInTheDocument()
    expect(screen.getByText('Hard Skills')).toBeInTheDocument()
    expect(screen.getByText('Certifications')).toBeInTheDocument()
    expect(screen.getAllByText('must')).toHaveLength(2)
    expect(screen.getByText('credential')).toBeInTheDocument()
  })
})
