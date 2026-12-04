import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { db } from '../../storage/db'
import { putSessions } from '../../storage/sessionStore'
import { createServices, type Services } from '../../services'
import type { Session } from '../../types'
import { ServicesProvider } from '../ServicesProvider'
import { WorkoutFeature } from './WorkoutFeature'
import { finishWorkout, showAll } from '../../test/live'

// User-chosen progression across the Workout tab, the preference service, the domain and the
// program store, all real over fake-indexeddb (src/test/setup.ts). The network is a signed-out
// phone. A/B Split's Back squat is 4 × 8–10 with a 2.5 kg step; every Session logs it at
// 60 × 10, the top of its range, so any weight added on its own would show.

const HOUR = 3_600_000
const START = 1_700_000_000_000
const SETTLE = { timeout: 3000 }
const PROMPT = 'Back squat: more reps or more weight?'
const signedOutFetch = (async () => new Response(null, { status: 401 })) as typeof fetch

let clock = START

beforeEach(async () => {
  clock = START
  await db.open()
  await db.sessions.clear()
  await db.settings.clear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** Services on A/B Split whose progression count starts at START (B13). */
async function servicesCountingFromStart(): Promise<Services> {
  const services = createServices({ now: () => clock, storageAvailable: true, fetch: signedOutFetch })
  await services.programs.setActive('assaf-ab-2026')
  await services.preferences.progression()
  return services
}

/** `count` finished Workout A Sessions of Back squat at 60 × 10, one an hour from START. */
async function squatWorkouts(count: number): Promise<void> {
  const sessions: Session[] = Array.from({ length: count }, (_, i) => {
    const startedAt = START + (i + 1) * HOUR
    return {
      id: `done-${i + 1}`,
      programId: 'assaf-ab-2026',
      workoutId: 'workout-a',
      startedAt,
      finishedAt: startedAt + HOUR / 2,
      entries: [1, 2, 3, 4].map((setIndex) => ({
        exerciseId: 'back-squat',
        setIndex,
        weightKg: 60,
        reps: 10,
        loggedAt: startedAt + setIndex,
      })),
    }
  })
  await putSessions(sessions)
  clock = START + (count + 1) * HOUR
}

/** Starts Workout A, logs Back squat at 60 × 10 and finishes it on the Workout tab; the summary. */
async function finishSquatWorkout(services: Services): Promise<{ summary: HTMLElement; user: ReturnType<typeof userEvent.setup> }> {
  const started = await services.sessions.start('assaf-ab-2026', 'workout-a')
  for (const setIndex of [1, 2, 3, 4]) {
    clock += 1
    await services.sessions.logSet(started.id, { exerciseId: 'back-squat', setIndex, weightKg: 60, reps: 10, loggedAt: clock })
  }
  clock += HOUR / 2
  const user = userEvent.setup()
  render(
    <ServicesProvider services={services}>
      <WorkoutFeature navigate={vi.fn()} onInSession={vi.fn()} />
    </ServicesProvider>,
  )
  await screen.findByRole('radio', { name: 'All' }, SETTLE)
  await finishWorkout(user)
  const summary = await screen.findByRole('dialog', { name: 'Session summary' }, SETTLE)
  return { summary, user }
}

/** Opens the next Workout A live, and the label of Back squat's first Set (`Set 1 · 60 × 10`). */
async function nextSquatSet1(services: Services): Promise<string> {
  cleanup()
  clock += HOUR
  await services.sessions.start('assaf-ab-2026', 'workout-a')
  const user = userEvent.setup()
  render(
    <ServicesProvider services={services}>
      <WorkoutFeature navigate={vi.fn()} onInSession={vi.fn()} />
    </ServicesProvider>,
  )
  await showAll(user)
  const squat = (await screen.findAllByText('Back squat', {}, SETTLE))[0].closest('li') as HTMLElement
  const set1 = await within(squat).findByRole('button', { name: /^Set 1 · / }, SETTLE)
  return set1.getAttribute('aria-label') ?? set1.textContent ?? ''
}

async function squatRange(services: Services): Promise<[number, number] | undefined> {
  const { programs } = await services.programs.load()
  return programs
    .find((p) => p.id === 'assaf-ab-2026')
    ?.workouts.find((w) => w.id === 'workout-a')
    ?.exercises.find((e) => e.exerciseId === 'back-squat')?.repRange
}

test('B3 on Medium finishing the 3rd Back squat workout asks nothing', async () => {
  const services = await servicesCountingFromStart()
  await squatWorkouts(2)

  const { summary } = await finishSquatWorkout(services)

  await waitFor(() => expect(within(summary).getByRole('button', { name: 'Done' })).toBeVisible(), SETTLE)
  expect(within(summary).queryByText(PROMPT)).toBeNull()
})

test('B3 B5 the 4th Back squat workout asks; "More weight" opens the next one a step up, the range unchanged', async () => {
  const services = await servicesCountingFromStart()
  await squatWorkouts(3)

  const { summary, user } = await finishSquatWorkout(services)
  expect(await within(summary).findByText(PROMPT, {}, SETTLE)).toBeVisible()
  await user.click(within(summary).getByRole('button', { name: 'More weight' }))
  await waitFor(() => expect(within(summary).queryByText(PROMPT)).toBeNull(), SETTLE)
  await waitFor(async () => expect(Object.keys((await services.preferences.progression()).state.raises)).toEqual(['back-squat']), SETTLE)

  expect(await nextSquatSet1(services)).toMatch(/^Set 1 · 62\.5 × /)
  expect(await squatRange(services)).toEqual([8, 10])
})

test('B6 "More reps" raises Back squat to 9–11 in the program and the next workout opens on 60', async () => {
  const services = await servicesCountingFromStart()
  await squatWorkouts(3)

  const { summary, user } = await finishSquatWorkout(services)
  await user.click(await within(summary).findByRole('button', { name: 'More reps' }, SETTLE))

  await waitFor(async () => expect(await squatRange(services)).toEqual([9, 11]), SETTLE)
  expect(await nextSquatSet1(services)).toMatch(/^Set 1 · 60 × /)
})

test('B4 B7 "Dismiss" leaves weight and range alone and restarts the count', async () => {
  const services = await servicesCountingFromStart()
  await squatWorkouts(3)

  const { summary, user } = await finishSquatWorkout(services)
  await user.click(await within(summary).findByRole('button', { name: 'Dismiss' }, SETTLE))
  await waitFor(async () => expect((await services.preferences.progression()).state.since['back-squat']).toBeDefined(), SETTLE)

  expect(await squatRange(services)).toEqual([8, 10])
  expect(await nextSquatSet1(services)).toMatch(/^Set 1 · 60 × /)
})

test('B8 with no prompt due the next workout repeats the last weight after filling the range', async () => {
  const services = await servicesCountingFromStart()
  await squatWorkouts(3)

  expect(await nextSquatSet1(services)).toMatch(/^Set 1 · 60 × /)
})
