# Development record

Why the code is the way it is, one decision at a time. Working specs are not committed. What
outlives them is here: the decisions a future reader of the code would otherwise have to
reverse-engineer, and what each epic actually delivered.

`/spec` writes an entry when a spec settles a durable decision, and `/batch-implement` appends the Outcome
when the epic lands. Add one by hand whenever you make such a decision outside that flow.

## Format

`NNNN-<slug>.md`, numbered in order and never renumbered. Keep each under a page.

```markdown
# NNNN. <Decision, stated as a sentence>

Date: yyyy-mm-dd · Status: accepted | superseded by NNNN · Tracker: <epic key>

## Context
What forced a decision. Facts, not the whole spec.

## Decision
What we chose, precisely enough to check the code against.

## Alternatives rejected
- <alternative>: <why not>

## Consequences
What this makes easy, what it makes hard, what to watch for.

## Outcome
Added when the work lands: what was built (PR link), and where it departed from the decision
above, and why.
```

To change a decision, write a new entry and mark the old one `superseded by NNNN`. Don't
rewrite history.

## Entries

- [0001](0001-lean-agent-harness.md): a lean agent harness, with outcome-tested parallel delivery
- [0002](0002-pwa-local-first-workout-tracker.md): a local-first installable PWA, built with React, TypeScript and Vitest
- [0003](0003-installable-offline-and-backups.md): installs from a project base path, precaches everything, and backs up as one file
- [0004](0004-one-palette-one-shell-audited-as-data.md): one palette, one shell, and stylesheets audited as data
- [0005](0005-bundled-exercise-library-swaps-and-muscle-maps.md): a bundled exercise library, certain-match videos, swaps and muscle maps
- [0006](0006-progress-by-exercise-kind-with-a-working-weight-rule.md): progress per exercise kind against the last session's heaviest weight, suggested and never applied
- [0007](0007-cloudflare-hosting-access-login-and-sync.md): hosted on Cloudflare behind Access, each user's log synced to D1
- [0009](0009-court-a-light-mellow-sport-design-language.md): one light "Court" palette — ivory, court green, clay, four muscle-family tints and a display face for numbers
- [0010](0010-user-programs-are-one-synced-setting.md): user Programs are one synced setting, and a new user starts with no Program
- [0011](0011-layered-client-services.md): the client is layered — domain, storage, services, screen groups — and the lint enforces it
- [0012](0012-deleted-sessions-are-marked-documents.md): a deleted Session is a marked document (`deletedAt`), and every Session reader skips it
- [0013](0013-rest-is-stored-on-the-set-and-is-session-wide.md): a changed rest is stored on the Set that starts it, rest follows the Session's latest Set, and a PR is what `recordsFor` changes
- [0014](0014-set-kind-effort-load-and-notes-are-optional-fields.md): a Set's kind, effort and load and the notes are optional fields, and only warm-ups leave the stats
- [0015](0015-plate-inventory-is-a-synced-setting-and-the-warm-up-ramp-is-not-stored.md): the Plate inventory is one synced setting, and the Warm-up ramp and Warm-up rest are derived, not stored
- [0016](0016-bodyweight-is-a-per-exercise-setting-and-load-is-signed.md): Bodyweight is a per-Exercise synced setting, a higher signed Load is better (`invertProgress` gone), and one Dial serves weight and Load
- [0017](0017-stats-are-verdicts-from-tested-rules.md): stats are verdicts from tested rules in `src/domain/stats/` (one record per lift per Session, ladders on a calendar axis, muscles against the plan) in a Progress tab
- [0018](0018-custom-exercises-session-additions-and-the-trainees-week.md): custom Exercises and Session additions are synced data saved back to the Program on request, search forgives, the week starts on the trainee's day, and the screen stays awake during rest
- [0019](0019-a-versioned-contract-and-a-layered-worker.md): a versioned contract in `src/contract/` checks both sides (no header means v1, outside v1..v2 is `426`), and the Worker is routes → handlers → services → repositories
- [0020](0020-effort-aware-steps-and-planned-deloads.md): the next step reads Effort (2 steps, hold), "last time" skips deloads, and a deload is planned a week at a time (extends 0006)
- [0021](0021-bodyweight-counts-in-volume.md): Bodyweight Sets count (bodyweight + Load) x reps in kg volume at the latest weigh-in, reps only before one (amends 0017)
- [0022](0022-imports-append-and-sets-export-as-csv.md): imports of Strong/Hevy history append (duplicates skipped, nothing written before Import) and the sets export as a BOM-prefixed CSV that does not stamp `lastExportedAt`
- [0023](0023-web-push-rest-alarms-and-reminders.md): Web Push from the Worker (RFC 8291/8292, VAPID key a secret): a Durable Object alarm per user sends "Rest over", a minute cron sends at most one reminder a day; subscriptions in D1 (extends 0007, 0019)
- [0027](0027-progress-photos-sync-to-the-account.md): progress photos sync to the account through a D1 `photos` table and four `/api/photos` routes, with tombstones for deletes (supersedes 0026's phone-only storage)
