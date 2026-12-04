import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dailyActivity,
  dateKey,
  dayKey,
  DEFAULT_SCHEDULE,
  formatDate,
  formatDuration,
  formatRunDate,
  formatTime,
  hasSucceededOnDate,
  nextSchedule,
  plural,
  relativeTime,
  runState,
  safeURL,
  statusCopy,
  validateSnapshot,
} from '../assets/status.js';

const now = new Date('2026-10-20T07:00:00Z');
const schedule = DEFAULT_SCHEDULE;
const makeRun = (overrides = {}) => ({
  id: 20,
  number: 20,
  status: 'completed',
  conclusion: 'success',
  startedAt: '2026-10-20T00:00:00Z',
  completedAt: '2026-10-20T00:00:25Z',
  durationSeconds: 25,
  ...overrides,
});
const makeSnapshot = (overrides = {}) => ({
  schemaVersion: 1,
  runs: [],
  latestRun: null,
  lastSuccess: null,
  schedule,
  ...overrides,
});

test('date keys change at WIB midnight and reject invalid timestamps', () => {
  assert.equal(dateKey('2026-10-20T16:59:59.999Z'), '2026-10-20');
  assert.equal(dateKey('2026-10-20T17:00:00.000Z'), '2026-10-21');
  assert.equal(dateKey('2026-12-31T17:00:00.000Z'), '2027-01-01');
  assert.equal(dateKey('2026-10-21T00:00:00+07:00'), '2026-10-21');
  assert.equal(dateKey('invalid timestamp'), null);
  assert.equal(dateKey(null), null);
});

test('commit day keys change at 07:00 WIB, the UTC date GitHub contributions use', () => {
  assert.equal(dayKey('2026-10-20T23:59:59.999Z'), '2026-10-20'); // 06:59 WIB on 21 Oct
  assert.equal(dayKey('2026-10-21T00:00:00.000Z'), '2026-10-21'); // 07:00 WIB on 21 Oct
  assert.equal(dayKey('2026-12-03T04:21:00+07:00'), '2026-12-02');
  assert.equal(dayKey('invalid timestamp'), null);
});

test('next schedule advances every hour at :07 WIB, around the clock', () => {
  const cases = [
    ['2026-10-19T23:59:59.999Z', '2026-10-20T00:07:00.000Z', 'Today, 07:07'],
    ['2026-10-20T00:07:00.000Z', '2026-10-20T01:07:00.000Z', 'Today, 08:07'],
    ['2026-10-20T03:06:59.999Z', '2026-10-20T03:07:00.000Z', 'Today, 10:07'],
    ['2026-10-20T16:06:59.999Z', '2026-10-20T16:07:00.000Z', 'Today, 23:07'],
    ['2026-10-20T16:07:00.000Z', '2026-10-20T17:07:00.000Z', 'Tomorrow, 00:07'],
    ['2026-10-20T17:07:00.000Z', '2026-10-20T18:07:00.000Z', 'Today, 01:07'],
    ['2026-10-20T23:07:00.000Z', '2026-10-21T00:07:00.000Z', 'Today, 07:07'],
  ];
  for (const [timestamp, expectedDate, expectedLabel] of cases) {
    const next = nextSchedule(new Date(timestamp), schedule);
    assert.equal(next.date.toISOString(), expectedDate, timestamp);
    assert.equal(next.label, expectedLabel, timestamp);
  }
});

test('next schedule jumps to tomorrow 07:07 once today has already succeeded', () => {
  const afterMorningSuccess = nextSchedule(new Date('2026-10-20T00:05:00.000Z'), schedule, { succeededToday: true });
  assert.equal(afterMorningSuccess.date.toISOString(), '2026-10-21T00:07:00.000Z');
  assert.equal(afterMorningSuccess.label, 'Tomorrow, 07:07');

  // 03:00 WIB on 21 Oct after 20 Oct's commit landed: the next commit day starts at 07:00 WIB.
  const afterNightSuccess = nextSchedule(new Date('2026-10-20T20:00:00.000Z'), schedule, { succeededToday: true });
  assert.equal(afterNightSuccess.date.toISOString(), '2026-10-21T00:07:00.000Z');
  assert.equal(afterNightSuccess.label, 'Today, 07:07');

  const todaySuccessRun = makeRun({ startedAt: '2026-10-20T03:00:00Z', completedAt: '2026-10-20T03:00:20Z' });
  assert.equal(hasSucceededOnDate([todaySuccessRun], todaySuccessRun, '2026-10-20'), true);
  assert.equal(hasSucceededOnDate([], null, '2026-10-20'), false);
});

test('next schedule uses the Jakarta calendar across midnight and year rollover', () => {
  const atMidnight = nextSchedule(new Date('2026-10-19T17:00:00Z'), schedule);
  assert.equal(atMidnight.date.toISOString(), '2026-10-19T17:07:00.000Z');
  assert.equal(atMidnight.label, 'Today, 00:07');

  const nextYear = nextSchedule(new Date('2026-12-31T16:07:00Z'), schedule);
  assert.equal(nextYear.date.toISOString(), '2026-12-31T17:07:00.000Z');
  assert.equal(nextYear.label, 'Tomorrow, 00:07');
});

test('a failed latest run preserves the actual previous success time', () => {
  const lastSuccess = makeRun();
  const failed = makeRun({
    id: 21,
    conclusion: 'failure',
    startedAt: '2026-10-20T03:00:00Z',
    completedAt: '2026-10-20T03:00:30Z',
  });
  const snapshot = makeSnapshot({ latestRun: failed, lastSuccess, runs: [failed, lastSuccess] });
  const copy = statusCopy(snapshot, now);
  assert.equal(copy.state, 'failure');
  assert.equal(copy.title, 'Something needs a look.');
  assert.equal(copy.caption, 'Last success 6 hours ago');
  assert.equal(snapshot.lastSuccess, lastSuccess);
});

test('pending and initial snapshots never claim that a commit succeeded', () => {
  for (const status of ['queued', 'in_progress', 'waiting']) {
    const latestRun = makeRun({ status, conclusion: null, completedAt: null, durationSeconds: null });
    const copy = statusCopy(makeSnapshot({ latestRun, runs: [latestRun] }), now);
    assert.equal(runState(latestRun), 'running');
    assert.equal(copy.state, 'pending');
    assert.equal(copy.title, 'Commit in progress.');
    assert.equal(copy.caption, 'Preparing your first commit');
    assert.doesNotMatch(copy.description, /locked in|succeeded|landed/i);
  }
  const initial = statusCopy(makeSnapshot(), now);
  assert.equal(initial.state, 'waiting');
  assert.equal(initial.title, 'Waiting for the first run.');
  assert.equal(initial.caption, 'No runs recorded yet');
});

test('status card is pending (yellow) while today has no success, and turns success once it does', () => {
  const yesterday = makeRun({ id: 19, startedAt: '2026-10-19T03:07:00Z', completedAt: '2026-10-19T03:07:20Z' });
  const base = { latestRun: yesterday, lastSuccess: yesterday, runs: [yesterday] };

  // 06.00 WIB on 20 Oct: 19 Oct's commit day is still open and already has its commit.
  const beforeSeven = statusCopy(makeSnapshot(base), new Date('2026-10-19T23:00:00Z'));
  assert.equal(beforeSeven.state, 'success');
  assert.match(beforeSeven.description, /Yesterday’s commit is locked in/);

  // 07.01 WIB: a new commit day, first attempt (07.07) has not started yet.
  const morning = statusCopy(makeSnapshot(base), new Date('2026-10-20T00:01:00Z'));
  assert.equal(morning.state, 'pending');
  assert.equal(morning.title, 'Waiting for today’s commit.');
  assert.match(morning.description, /today at 07:07/);

  // 07.07 attempt failed, retry at 08.07 is still ahead.
  const failedToday = makeRun({ id: 20, conclusion: 'failure', startedAt: '2026-10-20T00:07:00Z', completedAt: '2026-10-20T00:07:20Z' });
  const afterFailure = statusCopy(makeSnapshot({ latestRun: failedToday, lastSuccess: yesterday, runs: [failedToday, yesterday] }), new Date('2026-10-20T01:00:00Z'));
  assert.equal(afterFailure.state, 'pending');
  assert.equal(afterFailure.title, 'Today’s attempt didn’t land.');
  assert.match(afterFailure.description, /today at 08:07/);

  // Retry running now.
  const running = makeRun({ id: 21, status: 'in_progress', conclusion: null, completedAt: null, durationSeconds: null, startedAt: '2026-10-20T03:07:00Z' });
  assert.equal(statusCopy(makeSnapshot({ latestRun: running, lastSuccess: yesterday, runs: [running, failedToday, yesterday] }), new Date('2026-10-20T03:08:00Z')).state, 'pending');

  // Retry succeeded: green.
  const succeeded = makeRun({ id: 21, startedAt: '2026-10-20T03:07:00Z', completedAt: '2026-10-20T03:07:20Z' });
  const done = statusCopy(makeSnapshot({ latestRun: succeeded, lastSuccess: succeeded, runs: [succeeded, failedToday, yesterday] }), new Date('2026-10-20T03:10:00Z'));
  assert.equal(done.state, 'success');
  assert.equal(done.title, 'All systems go.');

  // With no run history at all the card still waits for the first run instead of implying progress.
  assert.equal(statusCopy(makeSnapshot(), new Date('2026-10-20T01:00:00Z')).state, 'waiting');
});

test('a failed latest run stays red when an earlier day already ended without a commit', () => {
  const failedToday = makeRun({ id: 20, conclusion: 'failure', startedAt: '2026-10-20T00:07:00Z', completedAt: '2026-10-20T00:07:20Z' });
  const twoDaysAgo = makeRun({ id: 18, startedAt: '2026-10-18T03:07:00Z', completedAt: '2026-10-18T03:07:20Z' });
  const copy = statusCopy(makeSnapshot({ latestRun: failedToday, lastSuccess: twoDaysAgo, runs: [failedToday, twoDaysAgo] }), new Date('2026-10-20T01:00:00Z'));
  assert.equal(copy.state, 'failure');
  assert.equal(copy.title, 'Something needs a look.');
});

test('status card reports a missed day instead of the previous day success', () => {
  const daySuccess = makeRun({ id: 19, startedAt: '2026-10-19T00:07:00Z', completedAt: '2026-10-19T00:07:20Z' });
  const snapshot = makeSnapshot({ latestRun: daySuccess, lastSuccess: daySuccess, runs: [daySuccess] });

  // 2026-10-20 until 23.59 WIB: today is still in progress, not a failure.
  const inProgress = statusCopy(snapshot, new Date('2026-10-20T16:59:59Z'));
  assert.equal(inProgress.state, 'pending');
  assert.equal(inProgress.title, 'Waiting for today’s commit.');

  // 00.00-07.00 WIB on 21 Oct: GitHub still counts a commit for 20 Oct, so keep trying.
  const afterMidnight = statusCopy(snapshot, new Date('2026-10-20T17:00:00Z'));
  assert.equal(afterMidnight.state, 'pending');
  assert.equal(afterMidnight.title, 'Still catching up on yesterday’s commit.');
  assert.match(afterMidnight.description, /Next attempt today at 00:07\. GitHub still counts a commit for 20 Oct 2026 until 07:00 WIB\./);

  // 07.00 WIB on 21 Oct: 20 Oct ended without a commit.
  const missed = statusCopy(snapshot, new Date('2026-10-21T00:00:00Z'));
  assert.equal(missed.state, 'failure');
  assert.equal(missed.title, 'A daily commit was missed.');
  assert.match(missed.description, /No commit landed for 20 Oct 2026/);

  const recovered = makeRun({ id: 21, startedAt: '2026-10-21T02:07:00Z', completedAt: '2026-10-21T02:07:20Z' });
  const afterRecovery = makeSnapshot({ latestRun: recovered, lastSuccess: recovered, runs: [recovered, daySuccess] });
  assert.equal(statusCopy(afterRecovery, new Date('2026-10-21T03:00:00Z')).state, 'success');
});

test('cancelled and skipped executions retain distinct, accurate labels', () => {
  const lastSuccess = makeRun();
  const cancelled = makeRun({ conclusion: 'cancelled' });
  const cancelledCopy = statusCopy(makeSnapshot({ latestRun: cancelled, lastSuccess }), now);
  assert.equal(runState(cancelled), 'cancelled');
  assert.equal(cancelledCopy.state, 'cancelled');
  assert.equal(cancelledCopy.title, 'Run cancelled.');
  assert.equal(cancelledCopy.caption, 'Last success 6 hours ago');

  for (const conclusion of ['skipped', 'neutral']) {
    const skipped = makeRun({ conclusion });
    const copy = statusCopy(makeSnapshot({ latestRun: skipped }), now);
    assert.equal(copy.state, 'waiting');
    assert.equal(copy.title, 'Latest run skipped.');
    assert.equal(copy.description, 'GitHub didn’t run the commit step this time.');
    assert.equal(copy.caption, 'No successful runs yet');
  }
});

test('daily activity marks day as success once a retry succeeds while preserving run history', () => {
  const failedAt7 = makeRun({ id: 19, conclusion: 'failure', startedAt: '2026-10-20T00:00:00Z' });
  const succeededAt10 = makeRun({ id: 20, conclusion: 'success', startedAt: '2026-10-20T03:00:00Z' });
  const failedYesterday = makeRun({ id: 18, conclusion: 'failure', startedAt: '2026-10-19T00:00:00Z' });
  const days = dailyActivity([failedAt7, succeededAt10, failedYesterday], now, 3);

  assert.deepEqual(days.map((day) => [day.key, day.state]), [
    ['2026-10-18', 'waiting'],
    ['2026-10-19', 'failure'],
    ['2026-10-20', 'success'],
  ]);
  assert.deepEqual(days.at(-1).runs.map((run) => run.id), [20, 19]);
});

test('a tracked day that ended at 07:00 WIB the next morning without success is a failure, not waiting', () => {
  const succeeded = makeRun({ id: 17, startedAt: '2026-10-17T00:07:00Z' });
  const cancelled = makeRun({ id: 18, conclusion: 'cancelled', startedAt: '2026-10-18T00:07:00Z' });
  const evening = new Date('2026-10-20T16:59:59Z');
  assert.deepEqual(dailyActivity([cancelled, succeeded], evening, 5).map((day) => [day.key, day.state]), [
    ['2026-10-16', 'waiting'],
    ['2026-10-17', 'success'],
    ['2026-10-18', 'failure'],
    ['2026-10-19', 'failure'],
    ['2026-10-20', 'pending'],
  ]);
  const midnight = dailyActivity([succeeded], new Date('2026-10-20T17:00:00Z'), 2);
  assert.deepEqual(midnight.map((day) => [day.key, day.state]), [['2026-10-19', 'failure'], ['2026-10-20', 'pending']]);
  const seven = dailyActivity([succeeded], new Date('2026-10-21T00:00:00Z'), 2);
  assert.deepEqual(seven.map((day) => [day.key, day.state]), [['2026-10-20', 'failure'], ['2026-10-21', 'pending']]);
});

test('daily activity groups runs by commit day: a run before 07:00 WIB fills the previous day', () => {
  const lateFill = makeRun({ id: 18, startedAt: '2026-10-19T23:59:59Z' }); // 06:59 WIB on 20 Oct
  const currentDay = makeRun({ id: 19, conclusion: 'failure', startedAt: '2026-10-20T00:00:00Z' }); // 07:00 WIB
  const days = dailyActivity([lateFill, currentDay], now, 2);
  assert.deepEqual(days.map((day) => [day.key, day.state, day.runs.map((run) => run.id)]), [
    ['2026-10-19', 'success', [18]],
    ['2026-10-20', 'pending', [19]],
  ]);
});

test('safe URL links allow HTTPS and reject executable or insecure schemes', () => {
  assert.equal(safeURL('https://github.com/owner/repo/actions/runs/123'), 'https://github.com/owner/repo/actions/runs/123');
  for (const value of [
    'javascript:alert(document.cookie)',
    'http://github.com/owner/repo',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    '//github.com/owner/repo',
    '/relative/path',
    '',
    null,
    undefined,
  ]) {
    assert.equal(safeURL(value), null, String(value));
  }
});

test('snapshot validation rejects unsupported formats and incomplete latest runs', () => {
  for (const value of [
    null,
    undefined,
    [],
    {},
    { schemaVersion: 2, runs: [] },
    { schemaVersion: '1', runs: [] },
    { schemaVersion: 1 },
    { schemaVersion: 1, runs: {} },
    makeSnapshot({ latestRun: { id: 1, status: 'completed' } }),
    makeSnapshot({ runs: [null] }),
    makeSnapshot({ runs: [makeRun({ startedAt: 'invalid' })] }),
    makeSnapshot({ latestRun: makeRun({ durationSeconds: -1 }) }),
    makeSnapshot({ lastSuccess: makeRun({ conclusion: 'failure' }) }),
  ]) {
    assert.throws(() => validateSnapshot(value), /Unrecognized status data format|Run data is incomplete/);
  }
  const empty = makeSnapshot();
  assert.equal(validateSnapshot(empty), empty);
  const populated = makeSnapshot({ latestRun: makeRun(), runs: [makeRun()] });
  assert.equal(validateSnapshot(populated), populated);
});

test('English formatting: WIB dates and times, durations, relative times and plurals', () => {
  // 17:30 UTC is 00:30 WIB on the next calendar day.
  assert.equal(formatDate('2026-10-20T17:30:00Z'), '21 Oct 2026');
  assert.equal(formatTime('2026-10-20T17:30:05Z'), '00:30:05 WIB');
  assert.equal(formatRunDate('2026-10-20T09:07:00Z'), '20 Oct 2026, 16:07 WIB');
  assert.equal(formatDate(null), 'None yet');
  assert.equal(formatDuration(1), '1 second');
  assert.equal(formatDuration(12), '12 seconds');
  assert.equal(formatDuration(65), '1 minute 5 seconds');
  assert.equal(formatDuration(120), '2 minutes');
  assert.equal(formatDuration(65, true), '1m 5s');
  assert.equal(formatDuration(9, true), '9s');
  assert.equal(formatDuration(null), '—');
  assert.equal(relativeTime(new Date(now - 30_000), now), 'just now');
  assert.equal(relativeTime(new Date(now - 60_000), now), '1 minute ago');
  assert.equal(relativeTime(new Date(now - 6 * 3_600_000), now), '6 hours ago');
  assert.equal(relativeTime(new Date(now - 86_400_000), now), '1 day ago');
  assert.equal(plural(1, 'run'), '1 run');
  assert.equal(plural(0, 'run'), '0 runs');
  assert.equal(nextSchedule(new Date('2026-10-20T00:00:00Z'), schedule).phrase, 'today at 07:07');
});
