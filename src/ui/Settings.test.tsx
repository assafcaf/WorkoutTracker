import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { GymEquipmentSwitches } from './GymEquipmentSwitches'
import { Settings } from './Settings'
import type { SyncView } from './Settings'

// The equipment types the E5-T16 switches are rendered with (GymEquipmentSwitches, which
// moved from Settings to Program › Exercises in V2-09).
const equipmentTypes = ['barbell', 'dumbbell', 'machine']

test('O18 Settings lists every program by name', () => {
  // V2-09: the Program tab picks the active Program (ProgramPage.test.tsx, M13); Settings lists
  // no Programs any more.
  render(<Settings />)

  expect(screen.queryByRole('radio')).toBeNull()
  expect(screen.queryByRole('group', { name: 'Active program' })).toBeNull()
})

test('O18 Settings marks the active program as selected and the rest as not selected', () => {
  // V2-09: nothing to mark here; the Program tab's list carries the check.
  render(<Settings />)

  expect(screen.queryByText('Active program')).toBeNull()
})

test('O18 choosing a different program calls onActiveProgramChange with its id', () => {
  // V2-09: Settings offers no Program choice; its groups are Workout, Reminders and Data & sync.
  render(<Settings notifications={undefined} />)

  expect(screen.getByRole('group', { name: 'Workout' })).toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Data & sync' })).toBeInTheDocument()
  expect(screen.queryByRole('radio')).toBeNull()
})

test('O18 choosing the already active program does not call onActiveProgramChange', () => {
  // V2-09: there is no Program list in Settings to choose from.
  render(<Settings />)

  expect(screen.queryByRole('radio', { name: 'A/B Split' })).toBeNull()
})

test('O7 using the Export control calls onExport', async () => {
  const user = userEvent.setup()
  const onExport = vi.fn()
  render(
    <Settings
      onExport={onExport}
    />,
  )

  await user.click(screen.getByRole('button', { name: 'Export' }))

  expect(onExport).toHaveBeenCalledTimes(1)
})

// --- E2-T8: the control a backup file is chosen with --------------------------------------
//
// `SettingsProps` has declared `onImportFile` since E2-T4, but no control has ever rendered
// for it, so a backup can be exported and never read back. These tests drive the choosing of
// a file the way the trainee does: an `<input type="file">` whose accessible name is
// "Import backup", changed by picking a file.
//
// jsdom implements `Blob` and `File` but not `Blob.prototype.text`, which every browser this
// app runs in has -- `src/storage/backup.ts` installs the same feature-detected polyfill for
// the runtimes that lack it. Settings is rendered here without that module, so the missing
// capability is stood in for rather than being left to decide how the file gets read.
if (typeof Blob.prototype.text !== 'function') {
  Blob.prototype.text = function (this: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error ?? new Error('failed to read blob'))
      reader.readAsText(this)
    })
  }
}

/** The file control a backup is chosen with. */
function importControl(): HTMLInputElement {
  return screen.getByLabelText(/import backup/i) as HTMLInputElement
}

/** A backup file's text, written out by hand so no code under test produced it. */
const BACKUP_TEXT =
  '{"schemaVersion":1,"exportedAt":1700000000000,"sessions":[],' +
  '"settings":{"activeProgramId":"assaf-ab-2026","lastExportedAt":null}}'

test('O15 choosing a backup file hands its text to onImportFile', async () => {
  const user = userEvent.setup()
  const onImportFile = vi.fn()
  render(
    <Settings
      onImportFile={onImportFile}
    />,
  )

  await user.upload(
    importControl(),
    new File([BACKUP_TEXT], 'workout-backup-2026-09-22.json', { type: 'application/json' }),
  )

  await waitFor(() => {
    expect(onImportFile).toHaveBeenCalledWith(BACKUP_TEXT)
  })
  expect(onImportFile).toHaveBeenCalledTimes(1)
})

test('O15 dismissing the file picker without choosing a file does not call onImportFile', async () => {
  const onImportFile = vi.fn()
  render(
    <Settings
      onImportFile={onImportFile}
    />,
  )

  fireEvent.change(importControl(), { target: { files: [] } })

  // A read of the chosen file is asynchronous, so give one that should not have started the
  // chance to finish before concluding it never did.
  await new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
  expect(onImportFile).not.toHaveBeenCalled()
})

// --- E5-T16: "My gym's equipment" -----------------------------------------------------------
//
// `equipmentTypes` is handed in already computed (per the ticket, the library scan that
// excludes `body only` is App's job -- see the S14/S15 integration tests in App.test.tsx);
// Settings only renders the list it is given and reports the next list to save.

test('S14 Settings lists every given equipment type in "My gym\'s equipment", all ticked when nothing is saved', () => {
  // V2-09: the switches moved to Program › Exercises, as GymEquipmentSwitches.
  render(<GymEquipmentSwitches equipmentTypes={equipmentTypes} gymEquipment={null} onChange={vi.fn()} />)

  for (const equipment of equipmentTypes) {
    expect(screen.getByRole('switch', { name: equipment })).toBeChecked()
  }
})

test('S14 Settings ticks only the equipment types in a saved gym equipment list', () => {
  render(<GymEquipmentSwitches equipmentTypes={equipmentTypes} gymEquipment={['barbell']} onChange={vi.fn()} />)

  expect(screen.getByRole('switch', { name: 'barbell' })).toBeChecked()
  expect(screen.getByRole('switch', { name: 'dumbbell' })).not.toBeChecked()
  expect(screen.getByRole('switch', { name: 'machine' })).not.toBeChecked()
})

test('S14 unticking machine calls onGymEquipmentChange with every other equipment type still in the list', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(<GymEquipmentSwitches equipmentTypes={equipmentTypes} gymEquipment={null} onChange={onChange} />)

  await user.click(screen.getByRole('switch', { name: 'machine' }))

  expect(onChange).toHaveBeenCalledWith(['barbell', 'dumbbell'])
})

// --- E7-T7: the Account section (device sync state) ----------------------------------------
//
// `sync` is optional so every render above, which never passes it, keeps compiling and
// passing unchanged. Each test below adds only `sync` (and, where a control needs it,
// `onSyncNow`/`onAdoptAccount`) to the same base props the rest of this file already renders.

function renderWithSync(sync: SyncView, handlers: Partial<Pick<
  Parameters<typeof Settings>[0],
  'onSyncNow' | 'onAdoptAccount'
>> = {}): void {
  render(
    <Settings
      sync={sync}
      {...handlers}
    />,
  )
}

test('DX-13 signed out, the first row of Data & sync is "Sign in to sync", not "Not signed in"', () => {
  renderWithSync({ accountEmail: null, lastSyncedAt: null, status: 'signed-out' })

  expect(screen.queryByText('Not signed in')).toBeNull()
  const data = screen.getByRole('region', { name: 'Data & sync' })
  const first = data.querySelector('.settings-card')?.firstElementChild
  expect(first).toHaveAccessibleName('Sign in to sync')
  expect(first).toHaveAttribute('href', '/api/login')
})

test('O12 Settings shows the account email when signed in', () => {
  renderWithSync({ accountEmail: 'assaf@example.com', lastSyncedAt: null, status: 'ok' })

  expect(screen.getByText('assaf@example.com')).toBeInTheDocument()
})

test('O12 Settings shows "Never synced" when sync.lastSyncedAt is null', () => {
  renderWithSync({ accountEmail: 'assaf@example.com', lastSyncedAt: null, status: 'ok' })

  expect(screen.getByText('Never synced')).toBeInTheDocument()
})

test('O12 Settings shows the last synced time as a local date and time when lastSyncedAt is set', () => {
  const lastSyncedAt = 1700000000000
  process.env.TZ = 'UTC'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(Date.UTC(2023, 11, 1, 12, 0)))
  try {
    renderWithSync({ accountEmail: 'assaf@example.com', lastSyncedAt, status: 'ok' })

    expect(screen.getByText('Last synced Tue 14 Nov')).toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('O21 Settings shows a last synced day in another year with its year', () => {
  process.env.TZ = 'UTC'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(Date.UTC(2026, 9, 13, 12, 0)))
  try {
    renderWithSync({ accountEmail: 'assaf@example.com', lastSyncedAt: 1700000000000, status: 'ok' })

    expect(screen.getByText('Last synced 14 Nov 2023')).toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('O12 clicking "Sync now" calls onSyncNow', async () => {
  const user = userEvent.setup()
  const onSyncNow = vi.fn()
  renderWithSync(
    { accountEmail: 'assaf@example.com', lastSyncedAt: null, status: 'idle' },
    { onSyncNow },
  )

  await user.click(screen.getByRole('button', { name: 'Sync now' }))

  expect(onSyncNow).toHaveBeenCalledTimes(1)
})

test('O12 the "Sync now" button is disabled while status is syncing', () => {
  renderWithSync({ accountEmail: 'assaf@example.com', lastSyncedAt: null, status: 'syncing' })

  expect(screen.getByRole('button', { name: 'Sync now' })).toBeDisabled()
})

test('O12 the "Sync now" button is not disabled when status is not syncing', () => {
  renderWithSync({ accountEmail: 'assaf@example.com', lastSyncedAt: null, status: 'idle' })

  expect(screen.getByRole('button', { name: 'Sync now' })).not.toBeDisabled()
})

test('O12 status signed-out shows a "Sign in to sync" link to /api/login', () => {
  renderWithSync({ accountEmail: null, lastSyncedAt: null, status: 'signed-out' })

  expect(screen.getByRole('link', { name: 'Sign in to sync' })).toHaveAttribute('href', '/api/login')
})

test('DX-13 signed in, there is no Sign in row', () => {
  renderWithSync({ accountEmail: 'assaf@example.com', lastSyncedAt: null, status: 'ok' })

  expect(screen.queryByRole('link', { name: /Sign in/ })).toBeNull()
})

test('DX-13 "Sync now" answers under itself: Syncing…, then a failure says the Sessions are safe', async () => {
  const user = userEvent.setup()
  let settle: () => void = () => undefined
  const onSyncNow = vi.fn(() => new Promise<void>((resolve) => (settle = resolve)))
  const { rerender } = render(
    <Settings sync={{ accountEmail: null, lastSyncedAt: null, status: 'idle' }} onSyncNow={onSyncNow} />,
  )
  expect(screen.queryByRole('status')).toBeNull()

  await user.click(screen.getByRole('button', { name: 'Sync now' }))
  expect(screen.getByRole('status')).toHaveTextContent('Syncing…')

  rerender(
    <Settings sync={{ accountEmail: null, lastSyncedAt: null, status: 'error', message: 'down' }} onSyncNow={onSyncNow} />,
  )
  settle()
  expect(await screen.findByText('Can’t reach the server. Your Sessions are safe on this phone.')).toBeInTheDocument()
})

test('DX-13 "Sync now" that succeeds says "Synced just now"', async () => {
  const user = userEvent.setup()
  const onSyncNow = vi.fn(() => Promise.resolve())
  render(
    <Settings sync={{ accountEmail: 'assaf@example.com', lastSyncedAt: 1, status: 'ok' }} onSyncNow={onSyncNow} />,
  )

  await user.click(screen.getByRole('button', { name: 'Sync now' }))

  expect(await screen.findByText('Synced just now')).toBeInTheDocument()
})

test('O12 status account-mismatch names both this phone\'s and the signed-in account\'s emails', () => {
  renderWithSync({
    accountEmail: 'phone@example.com',
    lastSyncedAt: null,
    status: 'account-mismatch',
    signedInEmail: 'other@example.com',
  })

  const text = document.body.textContent ?? ''
  expect(text).toMatch(/phone@example\.com/)
  expect(text).toMatch(/other@example\.com/)
})

test('O12 status account-mismatch offers a button that calls onAdoptAccount with the signed-in account\'s data', async () => {
  const user = userEvent.setup()
  const onAdoptAccount = vi.fn()
  renderWithSync(
    {
      accountEmail: 'phone@example.com',
      lastSyncedAt: null,
      status: 'account-mismatch',
      signedInEmail: 'other@example.com',
    },
    { onAdoptAccount },
  )

  await user.click(
    screen.getByRole('button', { name: "Use other@example.com's data on this phone" }),
  )

  expect(onAdoptAccount).toHaveBeenCalledTimes(1)
})

test('O12 status offline says the phone is offline and will sync later', () => {
  renderWithSync({ accountEmail: 'assaf@example.com', lastSyncedAt: null, status: 'offline' })

  // The exact sentence is not the contract, only that it names both: check the whole
  // rendered document rather than one element, so wording split across tags still counts.
  const text = document.body.textContent ?? ''
  expect(text).toMatch(/offline/i)
  expect(text).toMatch(/sync/i)
  expect(text).toMatch(/later/i)
})

test('S14 re-ticking a previously unticked equipment type adds it back to the saved list', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(<GymEquipmentSwitches equipmentTypes={equipmentTypes} gymEquipment={['barbell']} onChange={onChange} />)

  await user.click(screen.getByRole('switch', { name: 'dumbbell' }))

  expect(onChange).toHaveBeenCalledWith(['barbell', 'dumbbell'])
})

// --- E8-T11: the volume baseline, no longer chosen in Settings (V2-09) --------------------------------------

function renderPlain(): void {
  render(<Settings />)
}

test('O1 "Compare volume with" lists Last workout, Past week, Past month, Past 3 months, Past 6 months and Since a date', () => {
  // V2-09: "Compare volume with" only shaded the up-next bars, which are gone; Settings no
  // longer offers it, and the stored baseline still applies (WorkoutFeature reads it).
  renderPlain()

  expect(screen.queryByRole('combobox', { name: 'Compare volume with' })).toBeNull()
  expect(screen.queryByText('Compare volume')).toBeNull()
})

test('O1 "Using" is not shown while "Compare volume with" is Last workout', () => {
  // V2-09: "Compare volume with" only shaded the up-next bars, which are gone; Settings no
  // longer offers it, and the stored baseline still applies (WorkoutFeature reads it).
  renderPlain()

  expect(screen.queryByRole('combobox', { name: 'Using' })).toBeNull()
})

test('O1 "Using" lists Average and Best once a period other than Last workout is chosen', () => {
  // V2-09: "Compare volume with" only shaded the up-next bars, which are gone; Settings no
  // longer offers it, and the stored baseline still applies (WorkoutFeature reads it).
  renderPlain()

  expect(screen.queryByRole('option', { name: 'Average' })).toBeNull()
  expect(screen.queryByRole('option', { name: 'Best' })).toBeNull()
})

test('O1 choosing Past 3 months calls onVolumeBaselineChange with period 3m and aggregate avg', () => {
  // V2-09: "Compare volume with" only shaded the up-next bars, which are gone; Settings no
  // longer offers it, and the stored baseline still applies (WorkoutFeature reads it).
  renderPlain()

  expect(screen.queryByRole('option', { name: 'Past 3 months' })).toBeNull()
})

test('O1 choosing Best in "Using" calls onVolumeBaselineChange with the same period and aggregate max', () => {
  // V2-09: "Compare volume with" only shaded the up-next bars, which are gone; Settings no
  // longer offers it, and the stored baseline still applies (WorkoutFeature reads it).
  renderPlain()

  expect(screen.queryByRole('combobox', { name: 'Using' })).toBeNull()
})

test('O1 choosing Last workout calls onVolumeBaselineChange with just period last', () => {
  // V2-09: "Compare volume with" only shaded the up-next bars, which are gone; Settings no
  // longer offers it, and the stored baseline still applies (WorkoutFeature reads it).
  renderPlain()

  expect(screen.queryByRole('option', { name: 'Last workout' })).toBeNull()
})

test('O1 choosing Since a date shows a date input', () => {
  // V2-09: "Compare volume with" only shaded the up-next bars, which are gone; Settings no
  // longer offers it, and the stored baseline still applies (WorkoutFeature reads it).
  renderPlain()

  expect(screen.queryByLabelText('Since')).toBeNull()
})

test('O1 entering a date in "Since" calls onVolumeBaselineChange with period since at that date (UTC midnight) and the current aggregate', () => {
  // V2-09: "Compare volume with" only shaded the up-next bars, which are gone; Settings no
  // longer offers it, and the stored baseline still applies (WorkoutFeature reads it).
  renderPlain()

  expect(document.querySelector('input[type="date"]')).toBeNull()
})

// --- E14-T10: Track effort -------------------------------------------------------------------

function renderWithTrackEffort(over: { trackEffort?: boolean; onTrackEffortChange?: (on: boolean) => void }) {
  render(
    <Settings
      {...over}
    />,
  )
}

test('O9 Settings has a Track effort checkbox under the legend Effort, off by default', () => {
  renderWithTrackEffort({})

  // V2-09: Effort, Week and Rest are one Workout group.
  const group = screen.getByRole('group', { name: 'Workout' })
  expect(within(group).getByRole('switch', { name: 'Track effort' })).not.toBeChecked()
})

test('O9 the Track effort checkbox is ticked when trackEffort is on', () => {
  renderWithTrackEffort({ trackEffort: true })

  expect(screen.getByRole('switch', { name: 'Track effort' })).toBeChecked()
})

test('O9 ticking Track effort calls onTrackEffortChange with true', async () => {
  const user = userEvent.setup()
  const onTrackEffortChange = vi.fn()
  renderWithTrackEffort({ trackEffort: false, onTrackEffortChange })

  await user.click(screen.getByRole('switch', { name: 'Track effort' }))

  expect(onTrackEffortChange).toHaveBeenCalledTimes(1)
  expect(onTrackEffortChange).toHaveBeenCalledWith(true)
})

test('O9 unticking Track effort calls onTrackEffortChange with false', async () => {
  const user = userEvent.setup()
  const onTrackEffortChange = vi.fn()
  renderWithTrackEffort({ trackEffort: true, onTrackEffortChange })

  await user.click(screen.getByRole('switch', { name: 'Track effort' }))

  expect(onTrackEffortChange).toHaveBeenCalledWith(false)
})

// --- E19-T3: Week starts on, Keep screen on during rest ---------------------------------------

function renderWithWeekAndRest(over: {
  weekStart?: number
  onWeekStartChange?: (day: number) => void
  keepScreenOnDuringRest?: boolean
  onKeepScreenOnDuringRestChange?: (on: boolean) => void
}) {
  render(
    <Settings
      {...over}
    />,
  )
}

test('O5 Week starts on offers the seven days and reads Monday when unset', () => {
  renderWithWeekAndRest({})

  const picker = screen.getByRole('combobox', { name: 'Week starts on' })
  expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual([
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
  ])
  expect(picker).toHaveValue('1')
})

test('O5 Week starts on shows the stored day and reports the chosen one as a number', async () => {
  const user = userEvent.setup()
  const onWeekStartChange = vi.fn()
  renderWithWeekAndRest({ weekStart: 0, onWeekStartChange })

  const picker = screen.getByRole('combobox', { name: 'Week starts on' })
  expect(picker).toHaveValue('0')
  await user.selectOptions(picker, 'Saturday')

  expect(onWeekStartChange).toHaveBeenCalledWith(6)
})

test('O14 Keep screen on during rest is on when unset', () => {
  renderWithWeekAndRest({})

  expect(screen.getByRole('switch', { name: 'Keep screen on during rest' })).toBeChecked()
})

test('O14 turning Keep screen on during rest off reports false', async () => {
  const user = userEvent.setup()
  const onKeepScreenOnDuringRestChange = vi.fn()
  renderWithWeekAndRest({ onKeepScreenOnDuringRestChange })

  await user.click(screen.getByRole('switch', { name: 'Keep screen on during rest' }))

  expect(onKeepScreenOnDuringRestChange).toHaveBeenCalledWith(false)
})

test('E20-T5 O15 status update-required says to update the app, with Sync now and no Sign in link', () => {
  renderWithSync({ accountEmail: 'assaf@example.com', lastSyncedAt: null, status: 'update-required' })

  expect(screen.getByText('Update the app to keep syncing.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Sync now' })).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: /Sign in/ })).toBeNull()
})

test('E20-T5 O15 the update line is gone when the status is ok', () => {
  renderWithSync({ accountEmail: 'assaf@example.com', lastSyncedAt: null, status: 'ok' })

  expect(screen.queryByText('Update the app to keep syncing.')).toBeNull()
})

// --- B1: the global progression level ---

test('B1 the Progression group offers Light, Medium and Hard, saying how often each prompts', () => {
  render(<Settings progressionLevel="medium" onProgressionLevelChange={() => {}} />)

  const group = screen.getByRole('radiogroup', { name: 'Progression' })
  expect(within(group).getByRole('radio', { name: /light/i })).toBeInTheDocument()
  expect(within(group).getByRole('radio', { name: /medium/i })).toBeInTheDocument()
  expect(within(group).getByRole('radio', { name: /hard/i })).toBeInTheDocument()
  expect(screen.getByText(/every 8 workouts of an exercise/i)).toBeInTheDocument()
  expect(screen.getByText(/every 4 workouts of an exercise/i)).toBeInTheDocument()
  expect(screen.getByText(/every 2 workouts of an exercise/i)).toBeInTheDocument()
})

test('B1 the given level is the one selected, Medium when none is given', () => {
  const { unmount } = render(<Settings progressionLevel="hard" onProgressionLevelChange={() => {}} />)
  expect(screen.getByRole('radio', { name: /hard/i })).toBeChecked()
  expect(screen.getByRole('radio', { name: /medium/i })).not.toBeChecked()
  unmount()

  render(<Settings onProgressionLevelChange={() => {}} />)
  expect(screen.getByRole('radio', { name: /medium/i })).toBeChecked()
})

test('B1 choosing Light reports light', async () => {
  const onProgressionLevelChange = vi.fn()
  render(<Settings progressionLevel="medium" onProgressionLevelChange={onProgressionLevelChange} />)

  await userEvent.click(screen.getByRole('radio', { name: /light/i }))

  expect(onProgressionLevelChange).toHaveBeenCalledWith('light')
})
