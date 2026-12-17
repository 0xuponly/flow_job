import type { AtsKeyword } from '../types'

/**
 * Display labels for the ATS keyword categories. Shared by every consumer
 * that renders the ATS set (the panel and the gaps list) so the same group
 * cannot be called two different things on two cards.
 */
export const ATS_CATEGORY_LABELS: Record<AtsKeyword['category'], string> = {
  title: 'Job Title',
  skill: 'Hard Skills',
  cert: 'Certifications'
}
