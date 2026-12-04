export const TIME_ZONE = 'Asia/Jakarta';
export const DEFAULT_SCHEDULE = {
  timezone: TIME_ZONE,
  hours: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23],
  minute: 7,
};
const DAY = 86_400_000;
const OFFSET = 7 * 60 * 60 * 1000;
const failures = new Set(['failure', 'timed_out', 'action_required', 'startup_failure', 'stale']);

export function validDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function dateKey(value) {
  const date = validDate(value);
  return date ? new Date(date.getTime() + OFFSET).toISOString().slice(0, 10) : null;
}

// Commit day: 07:00 WIB to 06:59 WIB the next morning, i.e. the UTC date that GitHub's
// contribution graph files a commit under. Runs before 07:00 WIB belong to the previous day.
export function dayKey(value) {
  const date = validDate(value);
  return date ? date.toISOString().slice(0, 10) : null;
}

// True between 00:00 and 07:00 WIB, while the previous calendar day's commit day is still open.
function catchingUp(now) {
  return dayKey(now) !== dateKey(now);
}

export function plural(count, word) { return `${count} ${word}${count === 1 ? '' : 's'}`; }

export function formatDate(value, options = {}) {
  const date = validDate(value);
  if (!date) return 'None yet';
  return new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, day: 'numeric', month: 'short', year: 'numeric', ...options }).format(date);
}

export function formatTime(value) {
  const date = validDate(value);
  if (!date) return '—';
  return `${new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date)} WIB`;
}

export function formatRunDate(value) {
  const date = validDate(value);
  if (!date) return 'Time unavailable';
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  return `${formatDate(date)}, ${time} WIB`;
}

export function relativeTime(value, now = new Date()) {
  const date = validDate(value);
  if (!date) return 'Never succeeded';
  const seconds = Math.max(0, Math.floor((now - date) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${plural(Math.floor(seconds / 60), 'minute')} ago`;
  if (seconds < DAY / 1000) return `${plural(Math.floor(seconds / 3600), 'hour')} ago`;
  return `${plural(Math.floor(seconds / (DAY / 1000)), 'day')} ago`;
}

export function formatDuration(value, short = false) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const seconds = Math.max(0, Math.round(Number(value)));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (short) return minutes ? `${minutes}m${rest ? ` ${rest}s` : ''}` : `${seconds}s`;
  if (seconds < 60) return plural(seconds, 'second');
  return `${plural(minutes, 'minute')}${rest ? ` ${plural(rest, 'second')}` : ''}`;
}

export function runState(run) {
  if (!run) return 'waiting';
  if (run.status !== 'completed') return 'running';
  if (run.conclusion === 'success') return 'success';
  if (failures.has(run.conclusion)) return 'failure';
  if (run.conclusion === 'cancelled') return 'cancelled';
  return 'waiting';
}

export function hasSucceededOnDate(runs = [], lastSuccess = null, targetDateKey) {
  if (!targetDateKey) return false;
  if (lastSuccess && runState(lastSuccess) === 'success' && dayKey(lastSuccess.startedAt || lastSuccess.completedAt) === targetDateKey) {
    return true;
  }
  return Array.isArray(runs) && runs.some((run) => runState(run) === 'success' && dayKey(run.startedAt) === targetDateKey);
}

export function nextSchedule(now = new Date(), schedule = DEFAULT_SCHEDULE, { succeededToday = false } = {}) {
  const key = dateKey(now);
  const midnight = Date.parse(`${key}T00:00:00+07:00`);
  const hours = (schedule?.hours?.length ? schedule.hours : DEFAULT_SCHEDULE.hours)
    .filter((hour) => Number.isInteger(hour) && hour >= 0 && hour < 24)
    .sort((a, b) => a - b);
  const minute = Number.isInteger(schedule?.minute) ? schedule.minute : DEFAULT_SCHEDULE.minute;
  // Once the current commit day has its commit, the next attempt that matters is in the
  // next commit day, which starts at 07:00 WIB (00:00 UTC).
  const after = succeededToday ? Date.parse(`${dayKey(now)}T00:00:00Z`) + DAY : now.getTime();
  for (let day = 0; day < 3; day += 1) {
    for (const hour of hours) {
      const time = new Date(midnight + day * DAY + hour * 3_600_000 + minute * 60_000);
      if (time > now && time.getTime() > after) {
        const clock = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
        const when = day === 0 ? 'Today' : (day === 1 ? 'Tomorrow' : formatDate(time, { year: undefined }));
        return { date: time, label: `${when}, ${clock}`, phrase: `${day < 2 ? when.toLowerCase() : `on ${when}`} at ${clock}` };
      }
    }
  }
  return null;
}

export function dailyActivity(runs, now = new Date(), count = 30) {
  const todayKey = dayKey(now);
  const today = Date.parse(`${todayKey}T12:00:00Z`);
  const byDay = new Map();
  let firstKey = null;
  for (const run of runs) {
    const key = dayKey(run.startedAt);
    if (!key) continue;
    if (!firstKey || key < firstKey) firstKey = key;
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(run);
  }
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(today - (count - 1 - index) * DAY);
    const key = dayKey(date);
    const dayRuns = (byDay.get(key) || []).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    // Once a retry succeeds on a given WIB day, the daily target (1x commit) is achieved.
    // A tracked commit day that has ended (past 07:00 WIB the next morning) without a success missed the target.
    const closed = key < todayKey;
    let state = dayRuns.some((run) => runState(run) === 'running') ? 'running'
      : dayRuns.some((run) => runState(run) === 'success') ? 'success'
      : dayRuns.some((run) => runState(run) === 'failure') || (closed && firstKey && key >= firstKey) ? 'failure'
      : dayRuns.length ? runState(dayRuns[0]) : 'waiting';
    // Today is still in progress until it succeeds or the WIB day ends, whatever earlier attempts did.
    if (key === todayKey && state !== 'success' && firstKey && key >= firstKey) state = 'pending';
    return { date, key, state, runs: dayRuns };
  });
}

export function validateSnapshot(value) {
  if (!value || value.schemaVersion !== 1 || !Array.isArray(value.runs)) {
    throw new Error('Unrecognized status data format. Try refreshing the page.');
  }
  const validRun = (run) => run && Number.isSafeInteger(run.id) && Number.isSafeInteger(run.number)
    && ['completed', 'in_progress', 'queued'].includes(run.status)
    && validDate(run.startedAt)
    && (run.completedAt == null || validDate(run.completedAt))
    && (run.durationSeconds == null || (typeof run.durationSeconds === 'number' && Number.isFinite(run.durationSeconds) && run.durationSeconds >= 0));
  if (value.runs.some((run) => !validRun(run)) || (value.latestRun && !validRun(value.latestRun))
    || (value.lastSuccess && (!validRun(value.lastSuccess) || value.lastSuccess.conclusion !== 'success'))
    || (value.generatedAt && !validDate(value.generatedAt))) throw new Error('Run data is incomplete.');
  if (value.schedule && (!Array.isArray(value.schedule.hours) || !value.schedule.hours.length
    || value.schedule.hours.some((hour) => !Number.isInteger(hour) || hour < 0 || hour > 23)
    || !Number.isInteger(value.schedule.minute) || value.schedule.minute < 0 || value.schedule.minute > 59
    || value.schedule.timezone !== TIME_ZONE)) throw new Error('Unrecognized status data format.');
  if (value.error && (!Array.isArray(value.error.details) || value.error.details.some((line) => typeof line !== 'string'))) {
    throw new Error('Unrecognized status data format.');
  }
  return value;
}

export function safeURL(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch { return null; }
}

// The previous commit day when it ended without a commit and the current one has not succeeded yet.
// Covers days where GitHub delayed or dropped every attempt.
export function missedDay(runs = [], now = new Date()) {
  const [yesterday, today] = dailyActivity(Array.isArray(runs) ? runs : [], now, 2);
  if (today.state === 'success') return null;
  return yesterday.state === 'failure' ? yesterday.key : null;
}

export function statusCopy(snapshot, now = new Date()) {
  const state = runState(snapshot.latestRun);
  const last = snapshot.lastSuccess?.completedAt || snapshot.lastSuccess?.startedAt;
  const missed = state === 'running' || state === 'failure' ? null : missedDay(snapshot.runs, now);
  if (missed) {
    return { state: 'failure', title: 'A daily commit was missed.', description: `No commit landed for ${formatDate(`${missed}T12:00:00Z`)}. Automit keeps trying every hour.`, caption: last ? `Last success ${relativeTime(last, now)}` : 'No successful runs yet' };
  }
  // Today has no successful commit yet: the day is still in progress (yellow), not a failure,
  // unless a missed earlier day keeps a failed latest run red.
  const todayKey = dayKey(now);
  if (['running', 'success', 'failure'].includes(state) && !hasSucceededOnDate(snapshot.runs, snapshot.lastSuccess, todayKey)
    && !(state === 'failure' && missedDay(snapshot.runs, now))) {
    const next = nextSchedule(now, snapshot.schedule);
    const nextText = next ? next.phrase : 'on schedule';
    if (state === 'running') {
      return { state: 'pending', title: 'Commit in progress.', description: 'Today’s commit is being made right now. Status updates the moment the run finishes.', caption: last ? `Last success ${relativeTime(last, now)}` : 'Preparing your first commit' };
    }
    const failedToday = state === 'failure' && dayKey(snapshot.latestRun.startedAt) === todayKey;
    // 00:00-07:00 WIB: the previous calendar day can still get its commit.
    const late = catchingUp(now);
    const lateNote = late ? ` GitHub still counts a commit for ${formatDate(`${todayKey}T12:00:00Z`)} until 07:00 WIB.` : '';
    return {
      state: 'pending',
      title: failedToday ? (late ? 'Yesterday’s attempt didn’t land yet.' : 'Today’s attempt didn’t land.') : (late ? 'Still catching up on yesterday’s commit.' : 'Waiting for today’s commit.'),
      description: `${failedToday ? `Next attempt ${nextText}. Failure details are below.` : `Next attempt ${nextText}.`}${lateNote}`,
      caption: last ? `Last success ${relativeTime(last, now)}` : 'No successful runs yet',
    };
  }
  const captions = {
    success: ['All systems go.', 'Today’s commit is locked in. See you tomorrow.', `Last success ${relativeTime(last, now)}`],
    failure: ['Something needs a look.', 'The latest run didn’t make it. Details are below.', last ? `Last success ${relativeTime(last, now)}` : 'No successful runs yet'],
    running: ['Commit in progress.', 'Today’s commit is being made right now. Status updates the moment the run finishes.', last ? `Last success ${relativeTime(last, now)}` : 'Preparing your first commit'],
    cancelled: ['Run cancelled.', 'The latest run stopped before it finished. The next scheduled run is still on.', last ? `Last success ${relativeTime(last, now)}` : 'No successful runs yet'],
    waiting: ['Waiting for the first run.', 'Status shows up here as soon as your automation runs for the first time.', 'No runs recorded yet'],
  };
  if (snapshot.latestRun?.conclusion === 'skipped' || snapshot.latestRun?.conclusion === 'neutral') {
    return { state, title: 'Latest run skipped.', description: 'GitHub didn’t run the commit step this time.', caption: last ? `Last success ${relativeTime(last, now)}` : 'No successful runs yet' };
  }
  const [title, description, caption] = captions[state];
  if (state === 'success' && catchingUp(now)) {
    return { state, title, description: 'Yesterday’s commit is locked in. The next day starts at 07:00 WIB.', caption };
  }
  return { state, title, description, caption };
}
