import type { Exercise, Program, Session } from '../types'
import { workingSets } from './setKind'

export type ProgressionLevel = 'light' | 'medium' | 'hard'
export type ProgressionOverride = ProgressionLevel | 'global'
export type ProgressionAnswer = 'weight' | 'reps' | 'dismiss'

export const PROGRESSION_LEVELS: readonly ProgressionLevel[] = ['light', 'medium', 'hard']
export const DEFAULT_PROGRESSION_LEVEL: ProgressionLevel = 'medium'
/** Finished workouts of an exercise between two progression prompts. */
export const WORKOUTS_PER_PROMPT: Record<ProgressionLevel, number> = { light: 8, medium: 4, hard: 2 }

export type ProgressionState = {
  /** Epoch ms the feature started counting. */
  baseline: number
  /** exerciseId -> epoch ms of the last answer or dismissal. */
  since: Record<string, number>
  /** exerciseId -> the session a pending "more weight" follows. */
  raises: Record<string, string>
}

export type ProgressionSettings = {
  level: ProgressionLevel
  overrides: Record<string, ProgressionLevel>
  state: ProgressionState
}

export function emptyProgressionSettings(baseline: number): ProgressionSettings {
  return { level: DEFAULT_PROGRESSION_LEVEL, overrides: {}, state: { baseline, since: {}, raises: {} } }
}

export function levelFor(s: ProgressionSettings, exerciseId: string): ProgressionLevel {
  return s.overrides[exerciseId] ?? s.level
}

/** Whether `session` is a finished, kept, non-deload one with a working Set of `exerciseId`. */
function counts(session: Session, exerciseId: string): boolean {
  return (
    session.finishedAt !== null &&
    session.deletedAt === undefined &&
    !session.deload &&
    workingSets(session.entries).some((entry) => entry.exerciseId === exerciseId)
  )
}

/** Finished workouts of `exerciseId` since its last answer (or the baseline). */
export function workoutsSincePrompt(sessions: Session[], exerciseId: string, s: ProgressionSettings): number {
  const from = s.state.since[exerciseId] ?? s.state.baseline
  return sessions.filter((session) => counts(session, exerciseId) && (session.finishedAt ?? 0) > from).length
}

/** The ids of `exerciseIds` due a prompt, in input order. */
export function dueExerciseIds(sessions: Session[], exerciseIds: string[], s: ProgressionSettings): string[] {
  return exerciseIds.filter(
    (id) => workoutsSincePrompt(sessions, id, s) >= WORKOUTS_PER_PROMPT[levelFor(s, id)],
  )
}

/** The exercise's weight step while a "more weight" answer is pending, else 0. */
export function raiseStepFor(exercise: Exercise, sessions: Session[], s: ProgressionSettings): number {
  const answered = s.state.raises[exercise.id]
  if (answered === undefined) return 0
  const newest = sessions
    .filter((session) => counts(session, exercise.id))
    .sort((a, b) => b.startedAt - a.startedAt)[0]
  return newest?.id === answered ? exercise.weightStep : 0
}

/** `program` with every plan of `exerciseId` moved one rep up at both ends of its range. */
export function raiseRepRange(program: Program, exerciseId: string): Program {
  return {
    ...program,
    workouts: program.workouts.map((workout) => ({
      ...workout,
      exercises: workout.exercises.map((plan) =>
        plan.exerciseId === exerciseId
          ? { ...plan, repRange: [plan.repRange[0] + 1, plan.repRange[1] + 1] as [number, number] }
          : plan,
      ),
    })),
  }
}
