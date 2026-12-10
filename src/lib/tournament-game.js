// Turniermodus (T3): lokale Quelle für den Commander-Lifecounter (life.js mit opts.tour).
// Gleiche Schnittstelle wie der Teil von game-store.js, den life.js nutzt (loadGame, recorder, publish, subscribe),
// aber ohne Server: keine Zeile in games/game_players/game_events, kein Realtime-Abo. Wahrheit ist die
// Ereignisliste der laufenden Partie im localStorage (`ttg.tour.<matchId>`), der Zustand ist replay(setup, events).
// Gestempelt mit der Zahl der schon eingetragenen Partien: passt sie nicht mehr (anderes Handy hat eingetragen),
// beginnt eine neue Partie. Kein Supabase-Import ⇒ in Node testbar.
import { createGame, replay } from '../game/engine.js';

export const TOUR_LIFE = 20;
export const TOUR_LAYOUT = 'gegenueber';
const PREFIX = 'ttg.tour.';
const MAX_AGE_MS = 7 * 24 * 3600 * 1000; // liegengebliebene Partien (Match nie zu Ende gespielt) räumt sweepTour weg

export const tourKey = (/** @type {string} */ matchId) => `${PREFIX}${matchId}`;
/** Spiel-ID der lokalen Partie (life.js: Layout-Merker `ttg.layout.<id>`, Klassen, Zeitgeber). */
export const tourGameId = (/** @type {string} */ matchId) => `t-${matchId}`;
const layoutKey = (/** @type {string} */ matchId) => `ttg.layout.${tourGameId(matchId)}`;

/**
 * Sitze für das Layout „gegenüber“ mit 2 Spielern: Sitz 0 = obere (gedrehte) Hälfte, Sitz 1 = untere (layouts.js).
 * Das eigene Mitglied sitzt unten; spielt es nicht mit, sitzt A unten.
 * @param {string} a @param {string} b @param {string|null} me
 */
export function tourSeats(a, b, me) {
  const bottom = me === b ? b : a;
  const top = bottom === a ? b : a;
  return [{ id: top, seat: 0 }, { id: bottom, seat: 1 }];
}

/** @param {Storage|null|undefined} storage @param {string} matchId @param {number} played */
export function readTour(storage, matchId, played) {
  try {
    const o = JSON.parse(storage?.getItem(tourKey(matchId)) || 'null');
    if (o && o.v === 1 && o.played === played && Array.isArray(o.seats) && o.seats.length === 2
      && Number.isInteger(o.first) && Number.isFinite(o.startedAt) && Array.isArray(o.events)) return o;
  } catch { /* privat oder kaputt */ }
  return null;
}

/** @param {Storage|null|undefined} storage @param {string} matchId @param {any} rec */
function writeTour(storage, matchId, rec) {
  try { storage?.setItem(tourKey(matchId), JSON.stringify(rec)); } catch { /* privat oder voll: Partie läuft im Speicher weiter */ }
}

/** Lokale Partie und Layout-Merker eines Matches löschen (Match fertig). */
export function clearTour(/** @type {Storage|null|undefined} */ storage, /** @type {string} */ matchId) {
  try { storage?.removeItem(tourKey(matchId)); storage?.removeItem(layoutKey(matchId)); } catch { /* privat */ }
}

/**
 * Liegengebliebene Partien wegräumen: Matches, die `isDone(matchId)` als fertig meldet, und alles älter als 7 Tage.
 * @param {Storage|null|undefined} storage @param {{ now: number, isDone?: (matchId: string) => boolean }} o
 * @returns {number} Zahl der gelöschten Partien
 */
export function sweepTour(storage, { now, isDone = () => false }) {
  const gone = [];
  try {
    for (let i = 0; i < (storage?.length ?? 0); i++) {
      const k = storage?.key(i);
      if (!k || !k.startsWith(PREFIX)) continue;
      const matchId = k.slice(PREFIX.length);
      let at = 0;
      try { at = Number(JSON.parse(storage?.getItem(k) || 'null')?.at) || 0; } catch { /* kaputt ⇒ weg */ }
      if (isDone(matchId) || !(now - at < MAX_AGE_MS)) gone.push(matchId);
    }
  } catch { /* gesperrt */ }
  for (const m of gone) clearTour(storage, m);
  return gone.length;
}

/**
 * Lokale Quelle für eine Turnier-Partie.
 * @param {{ storage: Storage|null|undefined, matchId: string, groupId: string|null, a: string, b: string,
 *   names: Record<string, string>, me: string|null, played: number, now: number }} o
 */
export function createTourGame({ storage, matchId, groupId, a, b, names, me, played, now }) {
  const id = tourGameId(matchId);
  /** @type {any} */
  let rec = readTour(storage, matchId, played);
  const fresh = (/** @type {number} */ p, /** @type {number} */ first, /** @type {number} */ at) => ({
    v: 1, played: p, seats: tourSeats(a, b, me), first: first === 1 ? 1 : 0, startedAt: at, at, events: /** @type {any[]} */ ([]),
  });
  if (!rec) { rec = fresh(played, 0, now); writeTour(storage, matchId, rec); }
  const save = () => { rec.at = Date.now(); writeTour(storage, matchId, rec); };
  const setup = () => createGame({
    players: rec.seats.map((/** @type {{ id: string, seat: number }} */ p) => ({ id: p.id, name: names[p.id] ?? '', seat: p.seat })),
    startingLife: TOUR_LIFE, firstSeat: rec.first, startedAt: rec.startedAt,
  });
  const state = () => replay(setup(), rec.events);

  const status = { state: 'saved', pending: 0 };
  // Wie game-store.recorder, aber sofort und synchron gespeichert (life.js onVis lädt nach dem Sperrbildschirm neu).
  const recorder = {
    get status() { return status; },
    onStatus(/** @type {Function} */ _fn) { return () => {}; },
    push(/** @type {any[]} */ evs) { rec.events.push(...evs); save(); },
    async flush() {},
    discard() {},
  };
  const store = {
    async loadGame(/** @type {string} */ _gid) {
      return {
        game: { id, playgroup_id: groupId, status: 'live', layout: TOUR_LAYOUT, starting_life: TOUR_LIFE, started_at: new Date(rec.startedAt).toISOString() },
        players: rec.seats.map((/** @type {{ id: string, seat: number }} */ p) => ({ member_id: p.id, name: names[p.id] ?? '', seat: p.seat, deck_id: null })),
        decks: {},
        state: state(),
      };
    },
    recorder: (/** @type {string} */ _gid) => recorder,
    publish() {},
    subscribe() { return () => {}; },
    // Commander-Wege gibt es im Turnier nicht: laut scheitern statt still etwas zu schreiben
    async finishGame() { throw new Error('finishGame gibt es im Turniermodus nicht'); },
    async setCounterPins() { throw new Error('setCounterPins gibt es im Turniermodus nicht'); },
  };

  return {
    id,
    store,
    state,
    /** Neue Partie (20 Leben, alle Zähler zurück) nach `played` eingetragenen Partien; `first` = Sitz am Zug. */
    newGame(/** @type {{ played: number, first: number, now: number }} */ { played: p, first, now: at }) {
      rec = fresh(p, first, at);
      save();
      return state();
    },
    /** Konflikt: Spielstand bleibt, gehört jetzt zum neuen Stand des Matches. */
    restamp(/** @type {number} */ p) { rec.played = p; save(); },
    clear() { clearTour(storage, matchId); },
  };
}
