import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import SettingsPage, { PRESETS } from './SettingsPage'
import { EFFORT_TASKS, DEFAULT_EFFORT_DEFAULTS } from '../reasoningEffort'
import { api } from '../api'

const baseSettings = {
  openai_api_key: '',
  openai_base_url: '',
  openai_model: '',
  user_name: '',
  user_email: '',
  user_phone: '',
  user_country: '',
  base_cv: '',
  job_search_keywords: '',
  job_search_location: '',
  job_search_locations: '[]',
  deleted_jobs_cap: 50000,
  auto_scan_enabled: true,
  auto_scan_interval_minutes: 120,
  scan_min_match: 0.25,
  backup_path: '',
  backup_last_success_at: '',
  backup_last_error: '',
  passphrase: '',
  adzuna_app_id: '',
  adzuna_app_key: '',
  aggregator_remotive_enabled: true,
  aggregator_arbeitnow_enabled: true,
  aggregator_jobicy_enabled: true,
  aggregator_himalayas_enabled: true,
  ats_boards: [],
  disabled_boards: [],
  auto_tailor_on_scan: false,
  auto_tailor_min_fit: 0,
  auto_queue_fit: true,
  auto_queue_cv: true,
  auto_queue_cover_letter: true,
  auto_queue_verify_cv: true,
  auto_queue_verify_cover_letter: true,
  quick_apply_shortcut: null,
  scraper_proxy: '',
  reasoning_effort_defaults: DEFAULT_EFFORT_DEFAULTS
} as const

vi.mock('../api', () => ({
  api: {
    getSettings: vi.fn(async () => ({ ...baseSettings })),
    listApiModels: vi.fn(async () => []),
    getSecurityStatus: vi.fn(async () => ({ mode: 'sealed' })),
    listBlacklistedCompanies: vi.fn(async () => []),
    getBackupStatus: vi.fn(async () => ({ lastSuccessAt: '', lastError: '' })),
    listBoards: vi.fn(async () => []),
    updateSettings: vi.fn(async (partial: Record<string, unknown>) => ({ ...baseSettings, ...partial })),
    saveApiModels: vi.fn(async (models: unknown[]) => models)
  }
}))

describe('SettingsPage PRESETS', () => {
  // These assert SHAPE and COVERAGE invariants, never specific model names.
  // Earlier rounds of this file asserted exact slugs, which went stale within
  // a week and — worse — actively blocked good models, because a slug that
  // had been dropped for being dead later came back to the free tier healthy.
  // Names rot; the invariants below do not.

  const slugs = PRESETS.map((p) => p.model.model)
  const vendors = new Set(slugs.map((s) => s.split('/')[0]))

  it('offers enough presets that one provider outage cannot starve the rotation', () => {
    // The user's pool collapsed to near-total failure because it was both
    // small and concentrated. Floor guards the size, ceiling keeps the
    // quick-add row usable.
    expect(PRESETS.length).toBeGreaterThanOrEqual(8)
    expect(PRESETS.length).toBeLessThanOrEqual(14)
  })

  it('spreads presets across several vendors so no single 429 storm is fatal', () => {
    // 9 presets over 5 vendor namespaces today (the free tier itself only
    // spans 5 namespaces). A floor of 5 means the list can never quietly
    // regress to "nearly all one vendor" again.
    expect(vendors.size).toBeGreaterThanOrEqual(5)
  })

  it('points every preset at OpenRouter with a blank key to inherit', () => {
    for (const preset of PRESETS) {
      expect(preset.model.base_url).toBe('https://openrouter.ai/api/v1')
      expect(preset.model.api_key).toBe('')
    }
  })

  it('only offers free-tier slugs', () => {
    // Anything without the :free suffix bills real money on every CV tail.
    for (const slug of slugs) {
      expect(slug).toMatch(/:free$/)
    }
  })

  it('never lists the same model twice', () => {
    // A duplicate quick-add button silently doubles that model's weight in
    // the rotation, which is how one vendor ends up dominating anyway.
    expect(new Set(slugs).size).toBe(slugs.length)
  })

  it('never offers a rerank or embedding model', () => {
    // These only serve /api/v1/rerank and /embeddings; sent to
    // /chat/completions they 400. Mirrors RERANK_MODEL_PATTERNS in
    // electron/ai.ts, which keeps them out of rotation but does not stop
    // them being offered as a preset.
    const nonChat = [/rerank/i, /embed/i, /(^|-)clip(-|$)/i, /bge-/i]
    for (const slug of slugs) {
      for (const pattern of nonChat) {
        expect(slug).not.toMatch(pattern)
      }
    }
  })

  it('gives every preset a unique, non-empty label for its button and card', () => {
    const names = PRESETS.map((p) => p.name)
    const cardNames = PRESETS.map((p) => p.model.name)
    for (const name of [...names, ...cardNames]) {
      expect(name.trim().length).toBeGreaterThan(0)
    }
    expect(new Set(names).size).toBe(names.length)
    expect(new Set(cardNames).size).toBe(cardNames.length)
  })

  it('describes every preset accurately as key-required', () => {
    for (const preset of PRESETS) {
      expect(preset.desc).toBe('via OpenRouter (needs API key)')
    }
  })

  it('renders the Models tab without throwing', async () => {
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: /Models/i }))
    expect(await screen.findByText(/Presets — click to add/i)).toBeInTheDocument()
    const presetButtons = await screen.findAllByTitle(/via OpenRouter \(needs API key\)/i)
    expect(presetButtons.length).toBe(PRESETS.length)
  })
})

describe('SettingsPage scan_min_match (the scan match floor)', () => {
  // The floor used to be a hardcoded 0.25, and it never actually
  // filtered anything. It is now user-tunable, and the copy has to state
  // the two things a user cannot see: that it only works with a base CV,
  // and which direction raises/lowers the bar.
  async function openScanTab() {
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: /^Scan$/i }))
    return screen.findByLabelText(/Skip listings matching less than/i)
  }

  it('shows the saved threshold on the Scan tab', async () => {
    const input = await openScanTab()
    expect(input).toHaveValue(0.25)
  })

  it('explains what it does, and the no-base-CV case, in one line', async () => {
    await openScanTab()
    const copy = screen.getByText(/compares each listing against your base CV/i)
    expect(copy).toHaveTextContent(/skips anything scoring under this/i)
    expect(copy).toHaveTextContent(/raise it to keep only strong matches/i)
    expect(copy).toHaveTextContent(/lower it \(or set 0\) to catch more/i)
    expect(copy).toHaveTextContent(/with none configured there is nothing to compare against/i)
  })

  it('persists a raised threshold through the Scan tab Save button', async () => {
    const input = await openScanTab()
    vi.mocked(api.updateSettings).mockClear()
    fireEvent.change(input, { target: { value: '0.6' } })
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }))
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled())
    expect(vi.mocked(api.updateSettings).mock.calls[0][0]).toMatchObject({ scan_min_match: 0.6 })
  })

  it('rejects a value outside 0-1 rather than writing it', async () => {
    // A NaN or out-of-range threshold in the store makes the floor
    // either a no-op or a wall; the main process clamps, and the control
    // refuses to produce the value in the first place.
    const input = await openScanTab()
    vi.mocked(api.updateSettings).mockClear()
    fireEvent.change(input, { target: { value: '4' } })
    expect(input).toHaveValue(0.25)
    fireEvent.change(input, { target: { value: '' } })
    expect(input).toHaveValue(0.25)
  })
})

describe('SettingsPage Scan tab — the retired Auto-Queue section', () => {
  // The Scan tab used to carry its own "Auto-Queue" section: a switch that
  // promised "Queue CV + cover letter tailoring when a new job is added",
  // a fit-score slider under it, and the auto-doc fit threshold beside it.
  // It is retired, not moved: the Auto-queue tab owns the five switches and
  // there is no replacement control anywhere. So these assert the section
  // is GONE, and — just as load-bearing — that the tab still holds
  // everything it holds now, because "removed one section" and "removed the
  // whole tab" look identical from the outside.
  //
  // The fixture above still carries `auto_tailor_on_scan` and
  // `auto_tailor_min_fit`, on purpose: a store written by an older build
  // still sends them to the renderer, and the page must render over them.

  async function openScanTab() {
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: /^Scan$/i }))
    // The Match Filter heading is the last thing before the retired
    // section, so waiting on it means the tab's content is mounted.
    await screen.findByLabelText(/Skip listings matching less than/i)
  }

  /** The section headings the Scan tab renders, in order. */
  function sectionTitles(): string[] {
    return Array.from(document.querySelectorAll('.settings-page .section-title')).map(
      (n) => n.textContent ?? ''
    )
  }

  /** Every number input on the tab, by value. */
  function numberInputs(): HTMLInputElement[] {
    return Array.from(
      document.querySelectorAll<HTMLInputElement>('.settings-page input[type="number"]')
    )
  }

  it('renders no Auto-Queue section, and no switch that promised scan-time tailoring', async () => {
    await openScanTab()
    expect(sectionTitles()).not.toContain('Auto-Queue')
    expect(
      screen.queryByRole('checkbox', { name: /Queue CV \+ cover letter tailoring/i })
    ).toBeNull()
    expect(screen.queryByText(/Queue CV \+ cover letter tailoring/i)).toBeNull()
    // And the copy the section was found by, so this is not just "the
    // heading moved somewhere else on the page".
    expect(screen.queryByText(/Only for jobs with fit score at or above/i)).toBeNull()
  })

  it('has no fit-score slider left — only the two number fields the tab still owns', async () => {
    // Counted, not pattern-matched: the retired section held TWO number
    // inputs (auto_tailor_min_fit, auto_doc_min_fit), so "the slider is
    // gone" is only true if the tab is down to the auto-scan interval and
    // the match floor. A future control added here fails this, which is the
    // point — the retirement must not quietly become a relocation.
    await openScanTab()
    const inputs = numberInputs()
    expect(inputs.map((i) => i.value)).toEqual([
      '120', // auto_scan_interval_minutes
      '0.25' // scan_min_match
    ])
    expect(screen.queryByText(/Auto-generate documents when a job/i)).toBeNull()
  })

  it('keeps the Auto-Scan section, interval and all', async () => {
    await openScanTab()
    expect(sectionTitles()).toEqual(['Auto-Scan', 'Match Filter'])
    expect(
      await screen.findByRole('checkbox', { name: /Run job scan automatically in the background/i })
    ).toBeChecked()
    expect(screen.getByText(/minutes after the last scan completes/i)).toBeInTheDocument()
    expect(screen.getByText(/Auto-scans use all job boards/i)).toBeInTheDocument()
  })

  it('keeps the Match Filter and its copy', async () => {
    await openScanTab()
    const input = screen.getByLabelText(/Skip listings matching less than/i)
    expect(input).toHaveValue(0.25)
    expect(
      screen.getByText(/compares each listing against your base CV/i)
    ).toBeInTheDocument()
  })

  it('still saves the fields that are left, through the Scan tab Save button', async () => {
    // The Save button is the tab's own affordance and both surviving
    // controls use it. Retiring the section must not have retired the save
    // path with it.
    await openScanTab()
    vi.mocked(api.updateSettings).mockClear()
    fireEvent.change(screen.getByLabelText(/Skip listings matching less than/i), {
      target: { value: '0.4' }
    })
    fireEvent.change(numberInputs()[0], { target: { value: '45' } })
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }))
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled())
    expect(vi.mocked(api.updateSettings).mock.calls[0][0]).toMatchObject({
      auto_scan_interval_minutes: 45,
      scan_min_match: 0.4
    })
    // The tab's Save posts the whole settings object, so the retired keys
    // ride along exactly as the store held them. What must not happen is
    // the page writing them: unchanged here means the payload is the loaded
    // object, not a new value the retired section used to produce.
    const saved = vi.mocked(api.updateSettings).mock.calls[0][0] as Record<string, unknown>
    expect(saved.auto_tailor_on_scan).toBe(false)
    expect(saved.auto_tailor_min_fit).toBe(0)
  })

  it('renders over a store that still carries the retired keys', async () => {
    // A pre-retirement store sends both keys to the renderer. The page must
    // not read them, must not render a control for them, and must not
    // throw on the shape. Asserted against the fixture that has them.
    vi.mocked(api.getSettings).mockResolvedValue({
      ...baseSettings,
      auto_tailor_on_scan: true,
      auto_tailor_min_fit: 90
    } as never)
    await openScanTab()
    expect(sectionTitles()).toEqual(['Auto-Scan', 'Match Filter'])
    expect(
      screen.queryByRole('checkbox', { name: /Queue CV \+ cover letter tailoring/i })
    ).toBeNull()
  })

  it('puts no sixth switch on the Auto-queue tab, and does not lose a fifth', async () => {
    // The retirement must not have been answered with a replacement. The
    // tab is five switches and only five.
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: /^Auto-queue$/i }))
    await screen.findByLabelText(/Auto-queue fit scoring/i)
    expect(screen.getAllByRole('checkbox')).toHaveLength(5)
  })
})

describe('SettingsPage API key inheritance', () => {
  // The model cards render one password input per configured model, in
  // list order, so index N is the Nth model's key.
  function keyInputs(): HTMLInputElement[] {
    return Array.from(document.querySelectorAll('input[type="password"]'))
  }

  async function openModelsTab() {
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: /Models/i }))
    await screen.findByText(/Presets — click to add/i)
  }

  it("fills a new preset with the key already saved for that provider", async () => {
    vi.mocked(api.listApiModels).mockResolvedValue([
      { id: '1', name: 'My Router Model', base_url: 'https://openrouter.ai/api/v1', api_key: 'sk-or-secret', model: 'some/other:free' }
    ])
    await openModelsTab()

    // Click the last preset, which is not yet in the list.
    const preset = PRESETS[PRESETS.length - 1]
    fireEvent.click(await screen.findByText(preset.name))

    const inputs = keyInputs()
    expect(inputs).toHaveLength(2)
    expect(inputs[1]).toHaveValue('sk-or-secret')
  })

  it('fills a new blank model with the key already saved for that provider', async () => {
    vi.mocked(api.listApiModels).mockResolvedValue([
      { id: '1', name: 'DeepSeek', base_url: 'https://api.deepseek.com', api_key: 'sk-ds-secret', model: 'deepseek-chat' }
    ])
    await openModelsTab()

    fireEvent.click(screen.getByRole('button', { name: /Add blank model/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /DeepSeek/i }))

    const inputs = keyInputs()
    expect(inputs).toHaveLength(2)
    expect(inputs[1]).toHaveValue('sk-ds-secret')
  })

  it('leaves the key blank when no model for that provider exists yet', async () => {
    vi.mocked(api.listApiModels).mockResolvedValue([
      { id: '1', name: 'DeepSeek', base_url: 'https://api.deepseek.com', api_key: 'sk-ds-secret', model: 'deepseek-chat' }
    ])
    await openModelsTab()

    const preset = PRESETS[PRESETS.length - 1]
    fireEvent.click(await screen.findByText(preset.name))

    const inputs = keyInputs()
    expect(inputs).toHaveLength(2)
    expect(inputs[1]).toHaveValue('')
  })

  it('fills the key when the saved model uses a different spelling of the same provider URL', async () => {
    // Regression: the user's own config typed the OpenRouter path without
    // `/v1`, so exact-string matching never found the sibling key.
    vi.mocked(api.listApiModels).mockResolvedValue([
      { id: '1', name: 'My Router Model', base_url: 'https://openrouter.ai/api', api_key: 'sk-or-secret', model: 'some/other:free' }
    ])
    await openModelsTab()

    const preset = PRESETS[PRESETS.length - 1]
    fireEvent.click(await screen.findByText(preset.name))

    const inputs = keyInputs()
    expect(inputs).toHaveLength(2)
    expect(inputs[1]).toHaveValue('sk-or-secret')
  })
})

describe('SettingsPage add-model provider menu', () => {
  async function openModelsTab() {
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: /Models/i }))
    await screen.findByText(/Presets — click to add/i)
  }

  /** The fields of the last model card, in their rendered order. */
  function lastCardFields() {
    const cards = document.querySelectorAll('.settings-page .card')
    const inputs = Array.from(cards[cards.length - 1].querySelectorAll('input'))
    // Card order: enabled checkbox, Name, Model, Base URL, API key.
    return {
      name: inputs[1] as HTMLInputElement,
      model: inputs[2] as HTMLInputElement,
      baseUrl: inputs[3] as HTMLInputElement,
      apiKey: inputs[4] as HTMLInputElement
    }
  }

  function providerMenu(): HTMLElement | null {
    return screen.queryByRole('menu', { name: /model provider/i })
  }

  it('opens a provider menu instead of adding a card immediately', async () => {
    vi.mocked(api.listApiModels).mockResolvedValue([
      { id: '1', name: 'DeepSeek', base_url: 'https://api.deepseek.com', api_key: 'sk-ds-secret', model: 'deepseek-chat' }
    ])
    await openModelsTab()

    fireEvent.click(screen.getByRole('button', { name: /Add blank model/i }))

    expect(providerMenu()).toBeTruthy()
    // Nothing was added yet: the menu is a choice, not an action.
    expect(document.querySelectorAll('.settings-page input[type="password"]')).toHaveLength(1)
    for (const provider of [/^OpenRouter/, /^OpenCode Go/, /^OpenCode Zen/, /^Anthropic/, /^OpenAI/, /^DeepSeek/, /^Z\.AI/]) {
      expect(screen.getByRole('menuitem', { name: provider })).toBeTruthy()
    }
    // OpenCode Go sits directly after OpenRouter, before the other providers.
    const items = screen.getAllByRole('menuitem').map((el) => el.textContent ?? '')
    expect(items[0]).toMatch(/^Blank/)
    expect(items[1]).toMatch(/^OpenRouter/)
    expect(items[2]).toMatch(/^OpenCode Go/)
  })

  it('fills the endpoint of the picked provider and closes the menu', async () => {
    vi.mocked(api.listApiModels).mockResolvedValue([
      { id: '1', name: 'DeepSeek', base_url: 'https://api.deepseek.com', api_key: 'sk-ds-secret', model: 'deepseek-chat' }
    ])
    await openModelsTab()

    fireEvent.click(screen.getByRole('button', { name: /Add blank model/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /OpenRouter/i }))

    const fields = lastCardFields()
    expect(fields.baseUrl).toHaveValue('https://openrouter.ai/api/v1')
    // No saved key for this endpoint: the key stays blank for the user.
    expect(fields.apiKey).toHaveValue('')
    expect(fields.name).toHaveValue('')
    expect(fields.model).toHaveValue('')
    expect(providerMenu()).toBeNull()
  })

  it('fills the key when one is already saved for that endpoint', async () => {
    vi.mocked(api.listApiModels).mockResolvedValue([
      { id: '1', name: 'My Router Model', base_url: 'https://openrouter.ai/api/v1', api_key: 'sk-or-secret', model: 'some/other:free' }
    ])
    await openModelsTab()

    fireEvent.click(screen.getByRole('button', { name: /Add blank model/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /OpenRouter/i }))

    const fields = lastCardFields()
    expect(fields.baseUrl).toHaveValue('https://openrouter.ai/api/v1')
    expect(fields.apiKey).toHaveValue('sk-or-secret')
  })

  it('adds a truly blank model from the Blank option', async () => {
    vi.mocked(api.listApiModels).mockResolvedValue([
      { id: '1', name: 'DeepSeek', base_url: 'https://api.deepseek.com', api_key: 'sk-ds-secret', model: 'deepseek-chat' }
    ])
    await openModelsTab()

    fireEvent.click(screen.getByRole('button', { name: /Add blank model/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Blank/i }))

    const fields = lastCardFields()
    expect(fields.name).toHaveValue('')
    expect(fields.model).toHaveValue('')
    expect(fields.baseUrl).toHaveValue('')
    // Even a saved DeepSeek key is not inherited: there is no endpoint yet.
    expect(fields.apiKey).toHaveValue('')
  })
})

describe('SettingsPage per-model reasoning effort', () => {
  it('saves the chosen bound with the model', async () => {
    vi.mocked(api.listApiModels).mockResolvedValue([
      { id: '1', name: 'Reasoner', base_url: 'https://openrouter.ai/api/v1', api_key: 'k', model: 'r:free' }
    ])
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: /Models/i }))
    await screen.findByText(/Presets — click to add/i)

    fireEvent.change(screen.getByRole('combobox', { name: 'Reasoning effort' }), {
      target: { value: 'low' }
    })
    vi.mocked(api.saveApiModels).mockClear()
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }))

    await waitFor(() => expect(api.saveApiModels).toHaveBeenCalled())
    expect(vi.mocked(api.saveApiModels).mock.calls[0][0][0]).toMatchObject({
      name: 'Reasoner',
      reasoning_effort: 'low'
    })
  })
})

describe('SettingsPage Effort tab', () => {
  it('offers one effort row per call site and saves the chosen default', async () => {
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: /^Effort$/i }))

    const select = await screen.findByRole('combobox', {
      name: 'Reasoning effort for CV tailoring'
    })
    // The tab is the per-call-site split: every known call site has a row.
    expect(screen.getAllByRole('combobox')).toHaveLength(EFFORT_TASKS.length)

    vi.mocked(api.updateSettings).mockClear()
    fireEvent.change(select, { target: { value: 'low' } })

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled())
    expect(vi.mocked(api.updateSettings).mock.calls[0][0]).toEqual({
      reasoning_effort_defaults: { ...DEFAULT_EFFORT_DEFAULTS, cv: 'low' }
    })
  })
})

describe('SettingsPage Auto-queue tab', () => {
  // The tab's job is to show what is persisted and write back what the
  // user changes. Two failure modes matter and both are invisible to a
  // type check: a switch rendered ON when the store says off (the user
  // reads the tab, believes generation is still automatic, and it isn't
  // — or worse, the reverse, and they think they turned something off
  // that is still running), and a change that never reaches the store.
  //
  // The stored state is read through the same api mock every other suite
  // here uses, so these tests exercise the real load path, including the
  // "older store has no such key" backfill.

  // A mixed on/off store: two switches on, two off. A tab that showed all
  // five the same way would be reading a constant, not the settings.
  const persisted = {
    ...baseSettings,
    auto_queue_fit: true,
    auto_queue_cv: false,
    auto_queue_cover_letter: true,
    auto_queue_verify_cv: false,
    auto_queue_verify_cover_letter: true
  }

  async function openAutoQueueTab() {
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: /^Auto-queue$/i }))
    return screen.findByLabelText(/Auto-queue fit scoring/i)
  }

  beforeEach(() => {
    vi.mocked(api.getSettings).mockResolvedValue({ ...persisted } as never)
  })

  it('offers a switch for each kind of work', async () => {
    await openAutoQueueTab()
    for (const label of [
      /Auto-queue fit scoring/i,
      /Auto-queue CV generation/i,
      /Auto-queue cover letter generation/i,
      /Auto-review CV/i,
      /Auto-review cover letter/i
    ]) {
      expect(await screen.findByLabelText(label)).toBeInTheDocument()
    }
  })

  it('shows the persisted state on load, not a default', async () => {
    const fit = await openAutoQueueTab()
    expect(fit).toBeChecked()
    expect(screen.getByLabelText(/Auto-queue CV generation/i)).not.toBeChecked()
    expect(screen.getByLabelText(/Auto-queue cover letter generation/i)).toBeChecked()
    expect(screen.getByLabelText(/Auto-review CV/i)).not.toBeChecked()
    expect(screen.getByLabelText(/Auto-review cover letter/i)).toBeChecked()
  })

  it('shows an older store with no such key as on, not off', async () => {
    // A store written before these keys existed has none of them, and the
    // value that will actually be enforced is on. Showing a switch off
    // here would tell the user a feature is off that is still running.
    const { auto_queue_fit, ...withoutKeys } = persisted
    void auto_queue_fit
    vi.mocked(api.getSettings).mockResolvedValue(withoutKeys as never)
    const fit = await openAutoQueueTab()
    expect(fit).toBeChecked()
  })

  it('writes the changed key back through the settings save path', async () => {
    const fit = await openAutoQueueTab()
    vi.mocked(api.updateSettings).mockClear()
    fireEvent.click(fit)
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ auto_queue_fit: false }))
  })

  it('turns a switch on again just as it turns one off', async () => {
    // One direction only would be a tab that can stop work but never
    // restart it — the user would have no way back to the app behaving
    // as it shipped.
    await openAutoQueueTab()
    const cv = screen.getByLabelText(/Auto-queue CV generation/i)
    vi.mocked(api.updateSettings).mockClear()
    expect(cv).not.toBeChecked()
    fireEvent.click(cv)
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ auto_queue_cv: true }))
  })

  it('persists each switch under its own key, never a whole object', async () => {
    // A whole-settings write would stamp every other field the user has
    // unsaved on another tab. One key per change is what the main
    // process's updateSettings expects.
    await openAutoQueueTab()
    vi.mocked(api.updateSettings).mockClear()
    fireEvent.click(screen.getByLabelText(/Auto-review cover letter/i))
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ auto_queue_verify_cover_letter: false }))
    expect(vi.mocked(api.updateSettings).mock.calls[0][0]).toEqual({ auto_queue_verify_cover_letter: false })
  })

  it('shows the value the main process persisted, not the one tapped', async () => {
    // The store is authoritative: it normalises what it stores, and the
    // response carries the result. Trusting the tap instead would let the
    // switch show something the store does not hold.
    const fit = await openAutoQueueTab()
    vi.mocked(api.updateSettings).mockResolvedValue({ ...persisted, auto_queue_fit: true } as never)
    fireEvent.click(fit)
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByLabelText(/Auto-queue fit scoring/i)).toBeChecked())
  })

  it('puts the switch back when the save fails', async () => {
    // Optimistic UI that never rolls back leaves the tab lying about the
    // store after any failed write — the user sees "off" and the app
    // keeps queueing.
    const fit = await openAutoQueueTab()
    vi.mocked(api.updateSettings).mockRejectedValueOnce(new Error('disk full'))
    fireEvent.click(fit)
    await waitFor(() => expect(screen.getByLabelText(/Auto-queue fit scoring/i)).toBeChecked())
  })

  it('gives every switch an accessible name', async () => {
    // The label is the accessible name, so a screen-reader user hears
    // which of the five they are changing rather than "checkbox".
    await openAutoQueueTab()
    for (const input of screen.getAllByRole('checkbox')) {
      expect(input).toHaveAccessibleName()
    }
  })

  it('reaches every switch from the keyboard', async () => {
    await openAutoQueueTab()
    // Each switch is a real focusable form control, not a styled div with
    // a click handler: tabbing reaches it and the browser activates it.
    // That is what preserves keyboard operation through the custom
    // checkbox appearance, and it is why the styling lives in CSS on the
    // native element instead of being reimplemented.
    const switches = screen.getAllByRole('checkbox')
    expect(switches).toHaveLength(5)
    for (const input of switches) {
      expect(input.tagName).toBe('INPUT')
      input.focus()
      expect(input).toHaveFocus()
    }
  })

  it('says the switches do not affect work the user asks for', async () => {
    // The whole feature turns on this being true. A user who thinks a
    // switch kills the Generate button has been told something false, so
    // the page states it in words rather than leaving it to be inferred.
    await openAutoQueueTab()
    expect(screen.getByText(/never stops you/i)).toBeInTheDocument()
  })

  it('keeps diagnostics out of the tab', async () => {
    // Project rule: the UI abstracts internal diagnostics. Nothing about
    // queue types, thresholds, or models belongs on this page.
    //
    // Scoped to the PANEL, deliberately. This used to read the Auto-queue
    // tab button's `.parentElement.parentElement`, which is
    // `.settings-page-sticky` — the page header plus the tab bar. The
    // panel is a SIBLING of that element, so every string forbidden
    // below could be pasted into the tab's own copy and this check would
    // still pass; it was standing between the rule and the panel without
    // ever seeing the panel. Each tab renders as a direct child of
    // `.settings-page` opening with a `.section-title`, so the panel is
    // the title node and its following siblings, up to the next title.
    await openAutoQueueTab()
    const page = document.querySelector('.settings-page')
    const children = Array.from(page?.children ?? [])
    const start = children.indexOf(screen.getByText('Auto-queue', { selector: '.section-title' }))
    expect(start).toBeGreaterThan(-1)
    const panel: Element[] = []
    for (let i = start; i < children.length; i++) {
      if (i > start && children[i].classList.contains('section-title')) break
      panel.push(children[i])
    }
    const text = panel
      .map((n) => n.textContent ?? '')
      .join('\n')
    // Not vacuous: the text just read is the panel's own real copy. A
    // wrong subtree or an empty read would fail this line rather than
    // pass the rule below by asserting nothing.
    expect(text).toMatch(/never stops you/i)
    expect(text).not.toMatch(/auto_queue_|score_fit|generate_cv|verify_cv|deepseek/i)
  })
})

describe('SettingsPage Career goals', () => {
  // The three intent fields are part of the Profile tab's batch save:
  // edits stay local until the page's Save button writes the whole
  // settings object. What matters is that the saved values are what is
  // shown, and that the controls write exactly the keys the main process
  // scores from.
  const persisted = {
    ...baseSettings,
    target_titles: '',
    salary_floor: 0,
    salary_currency: ''
  }

  beforeEach(() => {
    vi.mocked(api.getSettings).mockResolvedValue({ ...persisted } as never)
    vi.mocked(api.updateSettings).mockClear()
  })

  async function openProfileTab() {
    render(<SettingsPage />)
    return screen.findByLabelText(/Roles you are aiming for/i)
  }

  it('shows the saved goals on the Profile tab', async () => {
    vi.mocked(api.getSettings).mockResolvedValue({
      ...persisted,
      target_titles: 'Staff Engineer\nEngineering Manager',
      salary_floor: 150000,
      salary_currency: 'EUR'
    } as never)
    await openProfileTab()
    expect(screen.getByLabelText(/Roles you are aiming for/i)).toHaveValue(
      'Staff Engineer\nEngineering Manager'
    )
    expect(screen.getByLabelText(/^Salary floor$/i)).toHaveValue(150000)
    expect(screen.getByLabelText(/^Currency$/i)).toHaveValue('EUR')
  })

  it('saves all three through the Profile Save button', async () => {
    await openProfileTab()
    fireEvent.change(screen.getByLabelText(/Roles you are aiming for/i), {
      target: { value: 'Staff Engineer\nEngineering Manager' }
    })
    fireEvent.change(screen.getByLabelText(/^Salary floor$/i), { target: { value: '180000' } })
    fireEvent.change(screen.getByLabelText(/^Currency$/i), { target: { value: 'usd' } })
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }))
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled())
    expect(vi.mocked(api.updateSettings).mock.calls[0][0]).toMatchObject({
      target_titles: 'Staff Engineer\nEngineering Manager',
      salary_floor: 180000,
      salary_currency: 'USD'
    })
  })

  it('keeps a currency code usable while it is typed', async () => {
    // The store only accepts exactly three uppercase letters; anything
    // else silently falls back to the country currency. So the input
    // itself must never hand it lowercase, spaces or a fourth letter.
    await openProfileTab()
    const currency = screen.getByLabelText(/^Currency$/i)
    fireEvent.change(currency, { target: { value: 'e' } })
    expect(currency).toHaveValue('E')
    fireEvent.change(currency, { target: { value: 'eur ' } })
    expect(currency).toHaveValue('EUR')
    fireEvent.change(currency, { target: { value: 'euros' } })
    expect(currency).toHaveValue('EUR')
    // A pasted code with a leading space must survive whole. maxLength
    // would have cut " usd" to " us" before the handler ran, leaving a
    // two-letter code the store drops.
    fireEvent.change(currency, { target: { value: ' usd' } })
    expect(currency).toHaveValue('USD')
  })

  it('treats 0 as off and never writes NaN', async () => {
    await openProfileTab()
    const floor = screen.getByLabelText(/^Salary floor$/i)
    expect(floor).toHaveValue(0)
    fireEvent.change(floor, { target: { value: '250000' } })
    expect(floor).toHaveValue(250000)
    // Clearing the number input is the path that used to produce NaN.
    fireEvent.change(floor, { target: { value: '' } })
    expect(floor).toHaveValue(0)
    // jsdom sanitizes a non-numeric value on a number input to '', which
    // reaches the handler as the same NaN path.
    fireEvent.change(floor, { target: { value: 'abc' } })
    expect(floor).toHaveValue(0)
    // A negative floor is meaningless (0 already means off) and the store
    // would clamp it anyway; the input must not write it in the first place.
    fireEvent.change(floor, { target: { value: '-5' } })
    expect(floor).toHaveValue(0)
    // And the number that is actually saved is 0, not NaN or a string.
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }))
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled())
    expect(vi.mocked(api.updateSettings).mock.calls[0][0]).toMatchObject({ salary_floor: 0 })
  })
})

describe('SettingsPage profile country', () => {
  it('saves the country through the Profile Save button', async () => {
    // user_country is not decoration: it is the default country for
    // location formatting and the currency the salary floor falls back to.
    // The field was removed once, which made the fallback silently USD for
    // everyone; this pins the input to the same update()/save path as the
    // other profile fields.
    vi.mocked(api.getSettings).mockResolvedValue({ ...baseSettings } as never)
    vi.mocked(api.updateSettings).mockClear()
    render(<SettingsPage />)
    const country = await screen.findByLabelText(/^Country$/i)
    fireEvent.change(country, { target: { value: 'Canada' } })
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }))
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled())
    expect(vi.mocked(api.updateSettings).mock.calls[0][0]).toMatchObject({ user_country: 'Canada' })
  })
})
