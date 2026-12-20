// Gnomageddon's leaderboard: talks to the Cloudflare Worker in /leaderboard,
// or keeps scores in this browser if no LEADERBOARD_URL is set (see config.js).
//
// A score row: { id, initials, score, wpm, acc, secs, series, place, device, at }
//
// Two separate leaderboards: 'desktop' (a real keyboard) and 'mobile' (a phone or
// tablet's on-screen keyboard). Every call takes the device and only sees that board.
import { LEADERBOARD_URL } from './config.js';
import { MOBILE } from '../ui.js';

// Speed and accuracy in one number: WPM x accuracy squared.
// 80 WPM at 95% scores 72; 80 WPM at 85% only 58. Mistakes hurt.
// (The Worker works this out again itself, so keep the two in step.)
export function scoreOf(wpm, acc) {
  return Math.round(wpm * (acc / 100) ** 2);
}
export const LENGTHS = [30, 60, 120];
export const DEVICES = ['desktop', 'mobile'];
export const MY_DEVICE = MOBILE ? 'mobile' : 'desktop'; // which board this browser's races go on
const deviceOf = (r) => r.device || 'desktop';            // scores from before the split were all on keyboards
export const cleanInitials = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);

const base = () => LEADERBOARD_URL.replace(/\/+$/, '');
export const online = () => !!base();

async function api(path, opts = {}) {
  const res = await fetch(base() + path, { ...opts, headers: { 'content-type': 'application/json' } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Leaderboard said ${res.status}`);
  return body;
}

// ---------- scores that couldn't be sent (offline): kept and sent next time ----------
const PENDING = 'pocketGnome.rage.pending.v1';
const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };
async function flushPending() {
  const list = readJSON(PENDING, []);
  if (!list.length) return;
  const split = await hasDevices();
  const left = [];
  for (const e of list) {
    if (deviceOf(e) !== 'desktop' && !split) { left.push(e); continue; } // wait for the phone board to be switched on
    try { await api('/api/scores', { method: 'POST', body: JSON.stringify(e) }); } catch { left.push(e); }
  }
  writeJSON(PENDING, left);
}

// Does the Worker keep phone scores apart yet? (Versions from before the split say nothing about devices,
// and would mix phone races into the keyboard board, so phone races wait until it does.)
let devicesCheck = null;
export function hasDevices() {
  if (!online()) return Promise.resolve(true);
  devicesCheck ??= api('/').then((r) => Array.isArray(r.devices) && r.devices.includes('mobile'))
    .catch(() => { devicesCheck = null; return false; });
  return devicesCheck;
}
// Use the shared board for this device, or this browser's own if the Worker can't keep it apart yet.
const useShared = async (device) => online() && (device === 'desktop' || await hasDevices());
export const pendingCount = () => readJSON(PENDING, []).length;

// ---------- this-browser-only board ----------
const LOCAL = 'pocketGnome.rage.scores.v1';
const local = {
  all: () => readJSON(LOCAL, []),
  submit(e) {
    const rows = this.all();
    const mine = rows.filter((r) => r.initials === e.initials && r.secs === e.secs && deviceOf(r) === e.device);
    const prevBest = mine.reduce((b, r) => (!b || r.score > b.score ? r : b), null);
    const entry = { ...e, id: (rows.at(-1)?.id || 0) + 1, at: Date.now() };
    rows.push(entry);
    writeJSON(LOCAL, rows);
    const same = rows.filter((r) => r.secs === e.secs && deviceOf(r) === e.device);
    return { entry, rank: same.filter((r) => r.score > entry.score).length + 1, of: same.length, prevBest, isBest: !prevBest || entry.score > prevBest.score };
  },
  top(secs, limit, device) {
    return { rows: this.all().filter((r) => (!secs || r.secs === secs) && deviceOf(r) === device).sort((a, b) => b.score - a.score || b.wpm - a.wpm || a.at - b.at).slice(0, limit) };
  },
  history(initials, limit, device) {
    const rows = this.all().filter((r) => r.initials === initials && deviceOf(r) === device).sort((a, b) => b.at - a.at);
    return { initials, rows: rows.slice(0, limit), stats: statsOf(rows) };
  },
};
function statsOf(rows) {
  const best = {};
  for (const r of rows) if (!best[r.secs] || r.score > best[r.secs].score) best[r.secs] = r;
  return { races: rows.length, best };
}

// ---------- the API the game uses ----------
// Post a finished race. Resolves { entry, rank, of, prevBest, isBest }, or { queued: true } if offline,
// or { ...this browser's result, waiting: true } for a phone race the Worker can't keep apart yet.
export async function submitScore({ initials, wpm, acc, secs, series, place, device = MY_DEVICE }) {
  const e = { initials: cleanInitials(initials), wpm, acc, secs, series, place, device, score: scoreOf(wpm, acc) };
  if (!online()) return local.submit(e);
  if (!(await useShared(device))) {
    writeJSON(PENDING, [...readJSON(PENDING, []), e]);
    return { ...local.submit(e), waiting: true };
  }
  await flushPending();
  try {
    return await api('/api/scores', { method: 'POST', body: JSON.stringify(e) });
  } catch (err) {
    if (err instanceof TypeError) { // network trouble: keep it for later
      writeJSON(PENDING, [...readJSON(PENDING, []), e]);
      return { queued: true, entry: e };
    }
    throw err;
  }
}
// The best races on one device's board. secs = 0 for every length.
export async function topScores(secs = 0, limit = 15, device = MY_DEVICE) {
  if (!(await useShared(device))) return local.top(secs, limit, device);
  return api(`/api/top?secs=${secs}&limit=${limit}&device=${device}`);
}
// Everything one set of initials has done on one device's board, newest first, plus their bests per race length.
export async function history(initials, limit = 30, device = MY_DEVICE) {
  const i = cleanInitials(initials);
  if (!(await useShared(device))) return local.history(i, limit, device);
  return api(`/api/history?initials=${encodeURIComponent(i)}&limit=${limit}&device=${device}`);
}
