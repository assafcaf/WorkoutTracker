import { describe, expect, test } from 'vitest'
import {
  DEFAULT_PROGRESSION_LEVEL,
  dueExerciseIds,
  emptyProgressionSettings,
  levelFor,
  PROGRESSION_LEVELS,
  raiseRepRange,
  raiseStepFor,
  WORKOUTS_PER_PROMPT,
  workoutsSincePrompt,
  type ProgressionSettings,
} from './progressionPrompt'
import type { Exercise, Program, Session } from '../types'

// The spec's Bench Press: loaded, a 2.5 kg weight step, 6–8 reps, last Session at 60 kg.
const HOUR = 3_600_000
const BASELINE = 1_000 * HOUR

const bench: Exercise = {
  id: 'bench-press',
  name: 'Bench Press',
  weightStep: 2.5,
  startWeight: 40,
  bodyweight: false,
  libraryId: 'bench-press',
}

/** A finished Session `n` hours after the baseline holding 3 working Sets of each of `exerciseIds`. */
function workout(id: string, n: number, exerciseIds: string[] = ['bench-press'], extra: Partial<Session> = {}): Session {
  const startedAt = BASELINE + n * HOUR
  return {
    id,
    programId: 'p',
    workoutId: 'w',
    startedAt,
    finishedAt: startedAt + HOUR / 2,
    entries: exerciseIds.flatMap((exerciseId) =>
      [1, 2, 3].map((setIndex) => ({ exerciseId, setIndex, weightKg: 60, reps: 8, loggedAt: startedAt + setIndex })),
    ),
    ...extra,
  }
}

/** `count` Bench workouts, numbered 1.. after the baseline. */
const benchWorkouts = (count: number, from = 1): Session[] =>
  Array.from({ length: count }, (_, i) => workout(`b${from + i}`, from + i))

function settings(over: Partial<ProgressionSettings> = {}, state: Partial<ProgressionSettings['state']> = {}): ProgressionSettings {
  const empty = emptyProgressionSettings(BASELINE)
  return { ...empty, ...over, state: { ...empty.state, ...state } }
}

describe('B1 the progression levels', () => {
  test('B1 Light prompts every 8 workouts of an exercise, Medium every 4, Hard every 2', () => {
    expect(PROGRESSION_LEVELS).toEqual(['light', 'medium', 'hard'])
    expect(WORKOUTS_PER_PROMPT).toEqual({ light: 8, medium: 4, hard: 2 })
  })

  test('B1 the default level is Medium', () => {
    expect(DEFAULT_PROGRESSION_LEVEL).toBe('medium')
    expect(emptyProgressionSettings(BASELINE).level).toBe('medium')
    expect(emptyProgressionSettings(BASELINE).overrides).toEqual({})
  })
})

describe('B2 a per-exercise override', () => {
  test('B2 an exercise with no override uses the global level, one with an override uses it', () => {
    const s = settings({ level: 'medium', overrides: { squat: 'hard' } })
    expect(levelFor(s, 'squat')).toBe('hard')
    expect(levelFor(s, 'bench-press')).toBe('medium')
  })

  test('B2 global Medium with Squat on Hard: Squat is due after 2 Squat workouts, Bench (Use global) not until 4', () => {
    const s = settings({ level: 'medium', overrides: { squat: 'hard' } })
    const two = [workout('a', 1, ['bench-press', 'squat']), workout('b', 2, ['bench-press', 'squat'])]
    expect(dueExerciseIds(two, ['bench-press', 'squat'], s)).toEqual(['squat'])
    const four = [...two, workout('c', 3, ['bench-press']), workout('d', 4, ['bench-press'])]
    expect(dueExerciseIds(four, ['bench-press'], s)).toEqual(['bench-press'])
  })
})

describe('B3 the count alone decides', () => {
  test('B3 on Medium Bench workouts 1–3 are not due and workout 4 is', () => {
    for (const n of [1, 2, 3]) expect(dueExerciseIds(benchWorkouts(n), ['bench-press'], settings())).toEqual([])
    expect(dueExerciseIds(benchWorkouts(4), ['bench-press'], settings())).toEqual(['bench-press'])
  })

  test('B3 workout 4 is due even when it fell short of the rep range', () => {
    const short = benchWorkouts(4)
    short[3] = { ...short[3], entries: short[3].entries.map((entry) => ({ ...entry, reps: 5 })) }
    expect(dueExerciseIds(short, ['bench-press'], settings())).toEqual(['bench-press'])
  })

  test('B3 an unfinished, deleted or warm-up-only Session, or one without the exercise, does not count', () => {
    const warmUpOnly = workout('w', 3)
    warmUpOnly.entries = warmUpOnly.entries.map((entry) => ({ ...entry, kind: 'warmup' as const }))
    const sessions = [
      ...benchWorkouts(2),
      warmUpOnly,
      workout('open', 4, ['bench-press'], { finishedAt: null }),
      workout('gone', 5, ['bench-press'], { deletedAt: BASELINE + 6 * HOUR }),
      workout('squat', 6, ['squat']),
    ]
    expect(workoutsSincePrompt(sessions, 'bench-press', settings())).toBe(2)
  })
})

describe('B4 answering or dismissing restarts the count', () => {
  test('B4 dismissed after workout 4: workouts 5–7 are not due, workout 8 is', () => {
    const s = settings({}, { since: { 'bench-press': BASELINE + 4 * HOUR + HOUR / 2 } })
    for (const n of [5, 6, 7]) expect(dueExerciseIds(benchWorkouts(n), ['bench-press'], s)).toEqual([])
    expect(dueExerciseIds(benchWorkouts(8), ['bench-press'], s)).toEqual(['bench-press'])
  })
})

describe('B10 several exercises due in one Session', () => {
  test('B10 Bench and Squat both due are both returned, and restarting Bench leaves Squat due', () => {
    const sessions = Array.from({ length: 4 }, (_, i) => workout(`s${i}`, i + 1, ['bench-press', 'squat']))
    expect(dueExerciseIds(sessions, ['bench-press', 'squat'], settings())).toEqual(['bench-press', 'squat'])
    const answered = settings({}, { since: { 'bench-press': BASELINE + 5 * HOUR } })
    expect(dueExerciseIds(sessions, ['bench-press', 'squat'], answered)).toEqual(['squat'])
  })
})

describe('B11 changing the level keeps the count', () => {
  test('B11 5 Bench workouts on Light are not due; switched to Medium the 6th is', () => {
    expect(workoutsSincePrompt(benchWorkouts(5), 'bench-press', settings({ level: 'light' }))).toBe(5)
    expect(dueExerciseIds(benchWorkouts(5), ['bench-press'], settings({ level: 'light' }))).toEqual([])
    expect(dueExerciseIds(benchWorkouts(6), ['bench-press'], settings({ level: 'medium' }))).toEqual(['bench-press'])
  })

  test('B11 the same holds when the change is an override', () => {
    expect(dueExerciseIds(benchWorkouts(6), ['bench-press'], settings({ overrides: { 'bench-press': 'medium' }, level: 'light' }))).toEqual([
      'bench-press',
    ])
  })
})

describe('B13 existing history does not count', () => {
  test('B13 12 Bench Sessions before the baseline count for nothing; the 4th after it is due', () => {
    const history = Array.from({ length: 12 }, (_, i) => workout(`old${i}`, -100 + i))
    expect(workoutsSincePrompt(history, 'bench-press', settings())).toBe(0)
    expect(dueExerciseIds([...history, ...benchWorkouts(3)], ['bench-press'], settings())).toEqual([])
    expect(dueExerciseIds([...history, ...benchWorkouts(4)], ['bench-press'], settings())).toEqual(['bench-press'])
  })
})

describe('B14 deload Sessions do not count', () => {
  test('B14 workouts 1–3 normal, 4 a deload, 5 normal: due after workout 5, not after 4', () => {
    const throughDeload = [...benchWorkouts(3), workout('d4', 4, ['bench-press'], { deload: true })]
    expect(dueExerciseIds(throughDeload, ['bench-press'], settings())).toEqual([])
    expect(dueExerciseIds([...throughDeload, workout('b5', 5)], ['bench-press'], settings())).toEqual(['bench-press'])
  })
})

describe('B5 a "more weight" answer raises the next workout by one step', () => {
  test('B5 nothing is raised without a "more weight" answer', () => {
    expect(raiseStepFor(bench, benchWorkouts(4), settings())).toBe(0)
  })

  test('B5 after "more weight" on the newest Session the next workout opens one weight step up', () => {
    expect(raiseStepFor(bench, benchWorkouts(4), settings({}, { raises: { 'bench-press': 'b4' } }))).toBe(2.5)
  })

  test('B5 the raise is spent once the next workout of the exercise is done', () => {
    const s = settings({}, { raises: { 'bench-press': 'b4' } })
    expect(raiseStepFor(bench, benchWorkouts(5), s)).toBe(0)
  })

  test('B5 B14 a deload Session after "more weight" does not spend the raise', () => {
    const s = settings({}, { raises: { 'bench-press': 'b4' } })
    const withDeload = [...benchWorkouts(4), workout('d5', 5, ['bench-press'], { deload: true })]
    expect(raiseStepFor(bench, withDeload, s)).toBe(2.5)
  })
})

describe('B6 "more reps" raises the rep range', () => {
  const program: Program = {
    id: 'p',
    name: 'P',
    units: 'kg',
    sessionsPerWeek: 2,
    workouts: [
      {
        id: 'a',
        name: 'A',
        exercises: [
          { exerciseId: 'bench-press', sets: 3, repRange: [6, 8], restSeconds: 120 },
          { exerciseId: 'squat', sets: 5, repRange: [3, 5], restSeconds: 180 },
        ],
      },
      { id: 'b', name: 'B', exercises: [{ exerciseId: 'bench-press', sets: 4, repRange: [6, 8], restSeconds: 120, startWeightKg: 50 }] },
    ],
  }

  test('B6 6–8 becomes 7–9 in every plan of the exercise, its sets and weights unchanged', () => {
    const raised = raiseRepRange(program, 'bench-press')
    expect(raised.workouts[0].exercises[0]).toEqual({ exerciseId: 'bench-press', sets: 3, repRange: [7, 9], restSeconds: 120 })
    expect(raised.workouts[1].exercises[0]).toEqual({
      exerciseId: 'bench-press',
      sets: 4,
      repRange: [7, 9],
      restSeconds: 120,
      startWeightKg: 50,
    })
  })

  test('B6 other exercises keep their range and the given program is left as it was', () => {
    const raised = raiseRepRange(program, 'bench-press')
    expect(raised.workouts[0].exercises[1].repRange).toEqual([3, 5])
    expect(program.workouts[0].exercises[0].repRange).toEqual([6, 8])
  })
})
