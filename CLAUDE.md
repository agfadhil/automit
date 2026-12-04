# CLAUDE.md

Guidance for working in this repository.

## What this is

Automit makes one automatic GitHub commit per day (a commit day runs 07:00–06:59 WIB, `Asia/Jakarta`, UTC+7) via GitHub Actions, and publishes a static status page to GitHub Pages showing run history, last success, and last-failure details.

- Plain HTML/CSS/ES modules, Node >= 22 (CI uses Node 24). **No dependencies** — not even dev dependencies. Don't add any without a strong reason.
- Tests use the built-in `node:test` runner.
- Everything is in **English**: UI copy, log messages, workflow step names, error messages, code comments and the README. Keep UI copy short, friendly and confident. Dates use `en-GB` formatting (`29 Nov 2026`, `16:07 WIB`).

## Commands

```sh
npm run dev      # static server at http://127.0.0.1:4173 (PORT overrides)
npm test         # node --test tests/*.test.mjs
npm run check    # node --check on the three browser modules
node --test tests/automation.test.mjs   # just the script tests
```

Demo UI with sample data: `?demo=success`, `?demo=error`, `?demo=pending`, `?demo=running`, `?demo=waiting`.

## Layout

```
.github/workflows/
  daily-commit.yml      "Daily Auto Commit" — cron + push + manual; runs scripts/daily-commit.mjs
  publish-status.yml    "Publish Automation Status" — on workflow_run of the above (and pushes to UI files); builds dist/ and deploys Pages
scripts/
  daily-commit.mjs      writes data/activity.json, commits, pushes (retries 3x)
  build-status.mjs      queries GitHub API → status snapshot → dist/
  serve.mjs             local dev server (only serves /index.html, /assets/*, /data/*)
assets/
  app.js                DOM rendering, fetch/refresh loop (60s while tab visible)
  status.js             pure logic: commit-day and WIB date keys, formatting, run state, schedule, snapshot validation
  demo.js               demo snapshots, dynamically imported only in ?demo= mode
  styles.css            minified single-file stylesheet
data/
  activity.json         the file the daily commit touches (date, runId, runUrl, baseSha)
  status.json           committed empty placeholder snapshot; the real one is generated into dist/ only
tests/
  automation.test.mjs   build-status + daily-commit (uses temp bare git repos)
  frontend.test.mjs     assets/status.js
```

## How the pieces connect

1. **daily-commit.mjs** (in Actions only — it throws unless `GITHUB_ACTIONS=true`, because it does `git reset --hard`):
   - Idempotent per commit day (`commitDay()`): if `data/activity.json` already has the current commit day's `date`, it exits successfully with no commit. A run before 07:00 WIB belongs to the previous calendar day and fills it if it has no commit yet.
   - Commit message is `chore: daily activity YYYY-MM-DD` with a body trailer `Automit-Run: <run id>` plus the run URL. **build-status.mjs parses that trailer** to map runs to pushed commit SHAs — don't change the format on one side only.
   - Commit identity: `COMMIT_AUTHOR_NAME`/`COMMIT_AUTHOR_EMAIL` repo variables, falling back to `<actor_id>+<actor>@users.noreply.github.com`.
   - On push rejection: fetch, hard reset to `origin/<branch>`, regenerate, retry (3 attempts). Never force-push.
2. **build-status.mjs** (publish workflow): reads the daily workflow's runs on the default branch plus commits touching `data/activity.json`, then builds a `schemaVersion: 1` snapshot. Notable behaviour:
   - Prefers the `workflow_run` event payload over a lagging run list, but only for the same repo/branch and never over a newer attempt.
   - Pages through every run created in the last `HISTORY_DAYS` (hourly slots make far more than 100 runs a month).
   - Drops redundant same-commit-day successful runs that made no commit (later slots after the day's commit), and no-commit scheduled successes before 07:00 WIB (`isEarlyNoOpRun()`, which also covers runs from before the commit-day model, when those hours were skipped).
   - Failure details come from check-run annotations, run through `sanitizeMessage()` (redacts tokens, auth headers, URL creds, `key=value` secrets). Private repos don't publish annotations unless `PUBLISH_ERROR_DETAILS=true`; `false` disables them for public repos too.
   - Output: `dist/` = `index.html` + `assets/` + generated `data/status.json` + `.nojekyll`.
3. **Frontend** fetches `./data/status.json`, validates it with `validateSnapshot()`, and renders. Only `https:` URLs are linked (`safeURL`). Build DOM with `textContent`/`element()`; `innerHTML` is only used for static SVG icon markup.

## Invariants and gotchas

- **Days are commit days.** A commit day runs from 07:00 WIB to 06:59 WIB the next morning, which is exactly the UTC date: GitHub's contribution graph files commits by UTC date, so this keeps the page, `data/activity.json` and the graph in step. Use `commitDay()` (daily-commit.mjs), `commitDayKey()` (build-status.mjs) and `dayKey()` (status.js) for anything that groups by day; keep all three in step. Times shown to people stay in WIB (`dateKey`, `formatTime`, `nextSchedule` labels use the WIB calendar).
- **The schedule is duplicated** and must be changed together:
  - cron in `daily-commit.yml` (`7 * * * *` = every hour at :07, around the clock; hourly because GitHub delays scheduled runs by hours and drops many of them)
  - `DEFAULT_SCHEDULE` in `scripts/build-status.mjs` and `assets/status.js`
  - `assets/demo.js`, `data/status.json`, footer text in `index.html`, the README, and tests in both test files
  - A tracked commit day that ends (07:00 WIB the next morning) without a success shows as failed in the activity chart (`dailyActivity()`) and then on the status card (`missedDay()`). Between 00:00 and 07:00 WIB the status card says it is still catching up on yesterday's commit
- The workflow names `Daily Auto Commit` and file `daily-commit.yml` are hard-coded in `publish-status.yml` and `build-status.mjs`.
- Failure conclusions (`failure`, `timed_out`, `action_required`, `startup_failure`, `stale`) are defined in both `build-status.mjs` and `status.js`.
- Security posture of `publish-status.yml` is deliberate: read-only token in build, `persist-credentials: false`, only the default branch is checked out, nothing from the triggering run is downloaded or executed. The GitHub client only fetches constructed API paths (a check-run id is extracted from the URL rather than following it). Preserve these.
- The big status icon follows the commit day, not just the latest run: green `success` once today has a commit, yellow hourglass `pending` while today has none yet (including after a failed attempt with retries left, and while a run is in progress), red `failure` only after a day ended without a commit or when the latest run failed on top of a missed day (`statusCopy()`/`dailyActivity()` in `status.js`). The same `pending` state colors today's bar in the activity chart.
- **Motion only on change.** `render()` rebuilds the chart/history every 60s, so `app.js` tracks what is on screen (`shownState`, `shownTitle`, `shownBars`) and only re-triggers animations (`replay()`) when something actually changed. An inline script in `index.html` sets `html[data-boot]`, which hides `.page-shell` until the first refresh settles (`reveal()`); a 4s CSS fallback shows it anyway if the module fails, and the hold is skipped under `prefers-reduced-motion`. The status orb is the deliberate exception: after its arrival it keeps gentle infinite idle loops (breathing rings, floating core, soft ripple, plus per-state icon motion). `prefers-reduced-motion` still turns all of it off.
- The page must never show a fake success: missing/initial snapshots render a "waiting" state, and demo data is only loaded with an explicit `?demo=` param and is labelled as such.
- Don't hand-edit `data/activity.json`; the daily workflow owns it. Commits titled `chore: daily activity …` in history are automated.
- New scripts follow the existing pattern: export pure functions taking injectable `env`/`cwd`/`now`/`fetchImpl`/`get`, and run only when invoked as the entry point, so tests can import them.

## Commits

History uses Conventional Commits (`feat(schedule): …`, `docs: …`, `chore: …`).
