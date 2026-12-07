import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { LocationAutocomplete } from './LocationAutocomplete'
import { isLocationDataLoaded } from '../locations'

// No preloading here: this file is about the on-demand path itself.
describe('LocationAutocomplete lazy dataset', () => {
  it('does not load the dataset at mount, and loads it on first focus', async () => {
    expect(isLocationDataLoaded()).toBe(false)
    render(<LocationAutocomplete value="van" onChange={() => {}} />)
    // Nothing is open and nothing was loaded before interaction.
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(isLocationDataLoaded()).toBe(false)

    fireEvent.focus(screen.getByRole('combobox'))
    // The list opens immediately; the suggestions appear once the
    // dataset finishes loading. The 6MB JSON import is slow enough in
    // jsdom that the default 1s waitFor timeout is not enough.
    expect(screen.getByRole('listbox')).toBeTruthy()
    await waitFor(
      () => {
        expect(screen.getByText('Vancouver')).toBeTruthy()
      },
      { timeout: 15000 }
    )
    expect(isLocationDataLoaded()).toBe(true)
  })
})
