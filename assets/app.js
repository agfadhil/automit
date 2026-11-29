import { dailyActivity, dateKey, formatDate, formatDuration, formatRunDate, formatTime, hasSucceededOnDate, nextSchedule, relativeTime, runState, safeURL, statusCopy, validateSnapshot } from './status.js';

const $ = (id) => document.getElementById(id);
const demoMode = new URLSearchParams(location.search).get('demo');
const isDemo = ['success', 'error', 'running', 'pending', 'waiting'].includes(demoMode);
let currentSnapshot = null;
let showAll = false;
let selectedDay = null;
let toastTimer;
let activeError = null;
let refreshing = false;
// What is currently on screen, so the 60s refresh only animates real changes.
let shownState = null;
let shownTitle = null;
let shownBars = null;
let shownDays = [];
let shownRuns = null;

const icons = {
  success: '<path d="m7 16 6 6L25 10"/>',
  failure: '<path d="m10 10 12 12M22 10 10 22"/>',
  running: '<path d="M16 6a10 10 0 1 0 10 10"/><path d="m21 6 5 1-1 5"/>',
  cancelled: '<path d="M12 10v12m8-12v12"/>',
  waiting: '<circle cx="16" cy="16" r="10"/><path d="M16 10v6l4 3"/>',
  pending: '<path d="M10 6h12M10 26h12"/><path d="M12 6v4c0 3 4 4.5 4 6s-4 3-4 6v4M20 6v4c0 3-4 4.5-4 6s4 3 4 6v4"/>',
};

// pathLength="1" lets CSS draw any stroke with a normalized dash offset.
function symbol(state) { return `<svg viewBox="0 0 32 32" aria-hidden="true">${(icons[state] || icons.waiting).replace(/<(path|circle)/g, '<$1 pathLength="1"')}</svg>`; }
// Restart a CSS animation by toggling its class across a forced reflow.
function replay(node, className) { node.classList.remove(className); void node.offsetWidth; node.classList.add(className); }
function element(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
function linkURL(node, value) { const url = safeURL(value); if (url) { node.href = url; node.hidden = false; } else { node.removeAttribute('href'); node.hidden = true; } }
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function toast(message) {
  clearTimeout(toastTimer);
  const node = $('toast');
  node.textContent = message; node.classList.remove('is-leaving'); node.hidden = false;
  // The exit animation is CSS; hide on a timer too, since reduced motion disables it.
  toastTimer = setTimeout(() => { node.classList.add('is-leaving'); toastTimer = setTimeout(() => { node.hidden = true; node.classList.remove('is-leaving'); }, 200); }, 3500);
}
// Swap a value with a short slide (old out upwards, new in from below). Unchanged text is left alone.
function setValue(node, text, animate) {
  if (node.textContent === text) return;
  if (!animate || reducedMotion() || !node.animate) { node.textContent = text; return; }
  const token = (node.valueToken || 0) + 1;
  node.valueToken = token;
  node.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 -.4em' }], { duration: 140, easing: 'ease-in' }).finished.then(() => {
    if (node.valueToken !== token) return;
    node.textContent = text;
    node.animate([{ opacity: 0, translate: '0 .4em' }, { opacity: 1, translate: '0 0' }], { duration: 320, easing: 'cubic-bezier(.22,1,.36,1)' });
  });
}

function renderHistory(snapshot, { expanding = false } = {}) {
  const history = $('history-list');
  history.replaceChildren();
  const runs = snapshot.runs;
  // Every known run (not just the visible ones), so expanding the list never counts as "new".
  const previous = shownRuns;
  shownRuns = new Map(runs.map((run) => [run.id, runState(run)]));
  $('empty-history').hidden = runs.length > 0;
  $('show-more').hidden = runs.length <= 3;
  $('show-more').textContent = showAll ? 'Tampilkan lebih sedikit' : `Lihat semua ${runs.length} eksekusi`;
  $('show-more').setAttribute('aria-expanded', String(showAll));
  for (const [index, run] of (showAll ? runs : runs.slice(0, 3)).entries()) {
    const state = runState(run);
    const row = element('article', 'history-row');
    const statusIcon = element('span', 'run-symbol');
    statusIcon.dataset.state = state;
    statusIcon.innerHTML = symbol(state);
    if (expanding && index >= 3) { row.dataset.enter = 'reveal'; row.style.setProperty('--i', Math.min(index - 3, 10)); }
    else if (previous && !previous.has(run.id)) row.dataset.enter = 'new';
    else if (previous && previous.get(run.id) !== state) statusIcon.dataset.changed = '';
    const copy = element('div', 'run-copy');
    const titles = { success: run.commitSha ? 'Commit harian berhasil' : 'Eksekusi harian berhasil', failure: 'Automasi harian gagal', running: 'Automasi sedang berjalan', cancelled: 'Eksekusi dibatalkan', waiting: 'Eksekusi dilewati' };
    copy.append(element('h3', '', titles[state]));
    const time = element('time', '', formatRunDate(run.startedAt));
    if (run.startedAt) time.dateTime = run.startedAt;
    copy.append(time);
    row.append(statusIcon, copy, element('span', 'run-duration', formatDuration(run.durationSeconds, true)));
    const canInspect = state === 'failure' && snapshot.error && Number(snapshot.error.runId) === Number(run.id);
    const action = element(canInspect ? 'button' : 'a', `run-link${state === 'failure' ? ' run-link--error' : ''}`);
    action.setAttribute('aria-label', `${state === 'failure' ? 'Lihat detail kegagalan' : 'Buka log'} run ${run.number}`);
    if (canInspect) {
      action.type = 'button';
      action.style.border = 'none';
      action.style.background = 'transparent';
      action.append(element('span', '', 'Lihat detail'));
      action.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5"/></svg>');
      action.addEventListener('click', () => {
        renderError(snapshot.error);
        $('error-details').open = true;
        const panel = $('error-panel');
        panel.focus({ preventScroll: true });
        panel.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center' });
        replay(panel, 'is-spotlit');
      });
    } else {
      if (state === 'failure') action.append(element('span', '', 'Lihat log'));
      action.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 15 15 5M5 5h10v10"/></svg>');
      action.target = '_blank'; action.rel = 'noopener noreferrer';
      linkURL(action, run.url);
    }
    row.append(action); history.append(row);
  }
}

function selectDay(day, button) {
  selectedDay = day.key;
  for (const bar of $('activity-bars').children) { bar.setAttribute('aria-pressed', String(bar === button)); bar.tabIndex = bar === button ? 0 : -1; }
  const successes = day.runs.filter((run) => runState(run) === 'success').length;
  const failed = day.runs.filter((run) => runState(run) === 'failure').length;
  const count = day.runs.length;
  const empty = day.state === 'failure' ? 'Tidak ada commit yang berhasil' : 'Belum ada eksekusi yang tercatat';
  $('activity-selected').textContent = `${formatDate(day.date)} · ${count ? `${count} eksekusi${successes ? `, ${successes} berhasil` : ''}${failed ? `, ${failed} gagal` : ''}` : empty}`;
  $('activity-selected').hidden = false;
}

function renderActivity(snapshot, now) {
  const days = dailyActivity(snapshot.runs, now);
  // The rebuild below would drop keyboard focus; remember which day had it.
  const focusedKey = $('activity-bars').contains(document.activeElement) ? document.activeElement.dataset.key : null;
  // Roving tabindex: the bars are one tab stop, entered on the selected day (or today).
  const tabKey = days.some((day) => day.key === selectedDay) ? selectedDay : days.at(-1).key;
  shownDays = days;
  $('activity-bars').replaceChildren();
  const labels = { success: 'Berhasil', failure: 'Tidak berhasil commit', waiting: 'Belum ada eksekusi', pending: 'Hari ini masih diproses', running: 'Sedang berjalan', cancelled: 'Dibatalkan' };
  const previous = shownBars;
  shownBars = new Map();
  for (const [index, day] of days.entries()) {
    const button = element('button', 'activity-bar');
    button.type = 'button'; button.dataset.state = day.state; button.dataset.key = day.key;
    button.tabIndex = day.key === tabKey ? 0 : -1;
    // Staggered grow-in on first render; afterwards only bars whose state changed.
    if (!previous) { button.dataset.enter = ''; button.style.setProperty('--i', index); }
    else if (previous.get(day.key) !== day.state) button.dataset.enter = '';
    shownBars.set(day.key, day.state);
    button.setAttribute('aria-label', `${formatDate(day.date)}: ${labels[day.state]}`);
    button.setAttribute('aria-pressed', String(selectedDay === day.key));
    button.title = `${formatDate(day.date)} · ${labels[day.state]}`;
    button.addEventListener('click', () => selectDay(day, button));
    $('activity-bars').append(button);
    if (selectedDay === day.key) selectDay(day, button);
    if (focusedKey === day.key) button.focus({ preventScroll: true });
  }
  $('chart-start').textContent = formatDate(days[0].date, { year: undefined });
  $('chart-end').textContent = 'Hari ini';
}

function renderError(error) {
  activeError = error;
  $('error-panel').hidden = !error;
  if (!error) return;
  $('error-step').textContent = [error.job, error.step].filter(Boolean).join(' / ');
  $('error-message').textContent = error.message || 'Eksekusi gagal. Buka log GitHub untuk informasi selengkapnya.';
  const details = Array.isArray(error.details) ? error.details.filter((line) => typeof line === 'string') : [];
  $('error-log').textContent = details.join('\n\n');
  $('error-details').hidden = details.length === 0;
  linkURL($('error-run-link'), error.url);
}

function render(snapshot, now = new Date()) {
  const { state, title, description, caption } = statusCopy(snapshot, now);
  const animate = shownState !== null; // the first render is covered by the entrance choreography
  $('status-title').textContent = title;
  $('status-description').textContent = description;
  $('status-caption').textContent = caption;
  if (state !== shownState) {
    shownState = state;
    $('status-symbol').dataset.state = state;
    $('status-symbol').querySelector('.status-orbit-inner').innerHTML = symbol(state);
    replay($('status-symbol'), 'is-arriving');
  }
  if (title !== shownTitle) { shownTitle = title; replay(document.querySelector('.hero'), 'is-updating'); }
  $('status-dot').dataset.state = state;
  const successAt = snapshot.lastSuccess?.completedAt || snapshot.lastSuccess?.startedAt;
  setValue($('last-date'), formatDate(successAt), animate);
  setValue($('last-time'), successAt ? formatTime(successAt) : 'Menunggu eksekusi pertama', animate);
  const succeededToday = hasSucceededOnDate(snapshot.runs, snapshot.lastSuccess, dateKey(now));
  const next = nextSchedule(now, snapshot.schedule, { succeededToday });
  setValue($('next-date'), next?.label || '—', animate);
  setValue($('duration'), formatDuration(snapshot.latestRun?.durationSeconds), animate);
  setValue($('run-number'), snapshot.latestRun ? `Run #${snapshot.latestRun.number}` : 'Belum ada eksekusi', animate);
  linkURL($('github-link'), snapshot.workflow?.url || snapshot.repository?.url || 'https://github.com');
  $('demo-notice').hidden = !isDemo;
  const generatedAt = snapshot.generatedAt && new Date(snapshot.generatedAt);
  $('updated-at').textContent = generatedAt ? `Data diperbarui ${relativeTime(generatedAt, now)} · Waktu dalam WIB` : 'Waktu ditampilkan dalam WIB';
  const stale = generatedAt && now - generatedAt > 36 * 3_600_000;
  $('data-notice').hidden = !stale;
  if (stale) $('data-notice').textContent = `Belum ada pembaruan data sejak ${formatRunDate(generatedAt)}. Status di bawah adalah hasil terakhir yang tercatat; periksa workflow pelapor di GitHub.`;
  renderActivity(snapshot, now);
  renderHistory(snapshot);
  // A missed day can show a failure state while the latest run succeeded; only show error details for a failed latest run.
  if (runState(snapshot.latestRun) === 'failure' && snapshot.error) renderError(snapshot.error);
  else if (activeError && snapshot.error && Number(activeError.runId) === Number(snapshot.error.runId)) renderError(snapshot.error);
  else renderError(null);
}

const refreshIcon = $('refresh-button').querySelector('svg');
const refreshPaths = refreshIcon.innerHTML;
let doneTimer;
// Briefly turn the refresh icon into a drawn check after a manual refresh succeeds.
function refreshDone() {
  const button = $('refresh-button');
  refreshIcon.innerHTML = '<path pathLength="1" d="m4.5 10.5 3.5 3.5 7.5-8"/>';
  replay(button, 'is-done');
  doneTimer = setTimeout(() => { refreshIcon.innerHTML = refreshPaths; button.classList.remove('is-done'); }, 1400);
}

async function refresh(manual = false) {
  if (refreshing) return;
  refreshing = true;
  const button = $('refresh-button');
  clearTimeout(doneTimer); refreshIcon.innerHTML = refreshPaths; button.classList.remove('is-done');
  button.disabled = true; button.setAttribute('aria-busy', 'true');
  // A fetch from Pages takes ~100ms; keep a manual spin long enough to be seen.
  const settle = manual ? new Promise((resolve) => setTimeout(resolve, 500)) : null;
  try {
    let snapshot;
    if (isDemo) {
      const { demoSnapshot } = await import('./demo.js');
      snapshot = demoSnapshot(demoMode);
    } else {
      const response = await fetch(`./data/status.json?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error('Data status belum dapat dimuat. Coba lagi sebentar.');
      snapshot = await response.json();
    }
    currentSnapshot = validateSnapshot(snapshot);
    await settle;
    render(currentSnapshot);
    if (manual) { refreshDone(); toast(isDemo ? 'Data demo diperbarui.' : 'Status terbaru berhasil dimuat.'); }
  } catch (error) {
    await settle;
    $('data-notice').hidden = false;
    $('data-notice').textContent = location.protocol === 'file:' ? 'Buka halaman melalui server lokal (npm run dev) atau GitHub Pages agar data status dapat dimuat.' : 'Data terbaru belum dapat dimuat. Periksa koneksi atau workflow pelapor. Status yang tampil tetap menggunakan data terakhir yang berhasil dimuat.';
    if (!currentSnapshot) $('status-caption').textContent = 'Data status belum tersedia';
    if (manual) toast(error.name === 'TimeoutError' ? 'Koneksi terlalu lama. Coba perbarui lagi.' : 'Belum dapat mengambil data terbaru.');
  } finally { refreshing = false; button.disabled = false; button.removeAttribute('aria-busy'); reveal(); }
}

// First render only: lift the boot hold set in index.html and play the entrance choreography.
function reveal() {
  const root = document.documentElement;
  if (!('boot' in root.dataset)) return;
  delete root.dataset.boot;
  replay(document.querySelector('.page-shell'), 'is-intro');
}

// Bars are ~7px wide on phones, far below a usable touch target. The whole chart area
// picks the nearest day instead, and dragging across it scrubs from day to day.
function scrubTo(x) {
  const bars = [...$('activity-bars').children];
  let index = -1;
  let distance = Infinity;
  bars.forEach((bar, i) => { const box = bar.getBoundingClientRect(); const d = Math.abs(x - (box.left + box.width / 2)); if (d < distance) { distance = d; index = i; } });
  if (index >= 0 && bars[index].getAttribute('aria-pressed') !== 'true' && shownDays[index]) selectDay(shownDays[index], bars[index]);
}
const chart = document.querySelector('.activity-chart');
chart.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  scrubTo(event.clientX);
  if (event.pointerType !== 'mouse') chart.setPointerCapture(event.pointerId);
});
chart.addEventListener('pointermove', (event) => { if (chart.hasPointerCapture(event.pointerId)) scrubTo(event.clientX); });
$('activity-bars').addEventListener('keydown', (event) => {
  const bars = [...$('activity-bars').children];
  const index = bars.indexOf(document.activeElement);
  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: bars.length - 1 }[event.key];
  if (index < 0 || next === undefined || !bars[next]) return;
  event.preventDefault();
  bars[next].focus();
  selectDay(shownDays[next], bars[next]);
});

$('refresh-button').addEventListener('click', () => refresh(true));
$('show-more').addEventListener('click', () => { showAll = !showAll; if (currentSnapshot) renderHistory(currentSnapshot, { expanding: showAll }); });
$('copy-error').addEventListener('click', async () => {
  if (!activeError) return;
  const text = [activeError.message, `${activeError.job || ''} / ${activeError.step || ''}`, ...(activeError.details || [])].join('\n\n');
  try { await navigator.clipboard.writeText(text); toast('Detail error disalin.'); }
  catch { toast('Penyalinan tidak tersedia. Pilih teks error untuk menyalinnya.'); }
});

await refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
