// Spec T3 (Welle ttg-turnier): Turnier-Partie im Commander-Lifecounter. Reine Teile ohne DOM/Supabase:
// lokale Quelle (src/lib/tournament-game.js), Angriffsarten ohne Commander-Schaden (attack-ui kinds),
// Zähler-Sheet ohne Steuer (life-ui counterRows omit). Commander-Standardwerte bleiben unverändert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createTourGame, tourSeats, readTour, clearTour, sweepTour, tourKey, tourGameId, TOUR_LIFE, TOUR_LAYOUT,
} from '../../src/lib/tournament-game.js';
import { kinds } from '../../src/views/attack-ui.js';
import { counterRows, DEFAULT_PINS } from '../../src/views/life-ui.js';
import { act, isLethal, POISON_MAX } from '../../src/game/engine.js';

/** Speicher wie localStorage (getItem, setItem, removeItem, key, length). */
function memStore() {
  const m = new Map();
  return /** @type {any} */ ({
    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
    key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, _m: m,
  });
}
const NAMES = { A: 'Alex', B: 'Bea' };
const mk = (storage, over = {}) => createTourGame({ storage, matchId: 'm1', groupId: 'g1', a: 'A', b: 'B', names: NAMES, me: 'A', played: 0, now: 1000, ...over });

test('tourSeats: eigenes Mitglied unten (Sitz 1), sonst A unten', () => {
  assert.deepEqual(tourSeats('A', 'B', 'A'), [{ id: 'B', seat: 0 }, { id: 'A', seat: 1 }]);
  assert.deepEqual(tourSeats('A', 'B', 'B'), [{ id: 'A', seat: 0 }, { id: 'B', seat: 1 }]);
  assert.deepEqual(tourSeats('A', 'B', 'X'), [{ id: 'B', seat: 0 }, { id: 'A', seat: 1 }]);
  assert.deepEqual(tourSeats('A', 'B', null), [{ id: 'B', seat: 0 }, { id: 'A', seat: 1 }]);
});

test('loadGame: lokales live-Spiel, 2 Spieler, 20 Leben, gegenüber, ohne Decks', async () => {
  const st = memStore();
  const tg = mk(st);
  assert.equal(tg.id, tourGameId('m1'));
  const g = await tg.store.loadGame(tg.id);
  assert.equal(g.game.status, 'live');
  assert.equal(g.game.layout, TOUR_LAYOUT);
  assert.equal(g.game.playgroup_id, 'g1');
  assert.deepEqual(g.decks, {});
  assert.ok(g.players.every((p) => p.deck_id === null));
  assert.deepEqual(g.state.players.map((p) => [p.id, p.seat, p.life]), [['B', 0, TOUR_LIFE], ['A', 1, TOUR_LIFE]]);
  assert.equal(g.state.turn, 0);
  assert.equal(g.state.finished, false);
  assert.ok(st.getItem(tourKey('m1')), 'gleich beim Anlegen gespeichert');
});

test('recorder.push speichert sofort; Neuladen (gleiche Partiezahl) behält Leben und Zähler', async () => {
  const st = memStore();
  const tg = mk(st);
  let s = (await tg.store.loadGame(tg.id)).state;
  const rec = tg.store.recorder(tg.id);
  for (const a of [{ type: 'life', target: 'A', d: -3 }, { type: 'poison', target: 'B', d: 4 }, { type: 'attack', from: 'A', to: ['B'], kind: 'damage', amount: 5 }]) {
    const r = act(s, a); s = r.state; rec.push(r.events);
  }
  assert.equal(rec.status.state, 'saved');
  assert.equal(typeof rec.onStatus(() => {}), 'function');
  await rec.flush();
  const again = (await mk(st).store.loadGame('x')).state;
  assert.deepEqual(again.players.map((p) => [p.id, p.life, p.poison]), [['B', 15, 4], ['A', 17, 0]]);
  // Rückgängig über die Ereignisliste wie bei Commander
  const u = act(again, { type: 'undo' });
  assert.equal(u.state.players.find((p) => p.id === 'B').life, 20);
});

test('andere Partiezahl (anderes Handy hat eingetragen) ⇒ neue Partie mit 20', async () => {
  const st = memStore();
  const tg = mk(st);
  const s = (await tg.store.loadGame(tg.id)).state;
  const r = act(s, { type: 'life', target: 'A', d: -7 });
  tg.store.recorder(tg.id).push(r.events);
  assert.equal(readTour(st, 'm1', 1), null);
  const g = await mk(st, { played: 1 }).store.loadGame('x');
  assert.ok(g.state.players.every((p) => p.life === 20 && p.poison === 0));
});

test('newGame: alles zurück, Startspieler wählbar; restamp behält den Spielstand', async () => {
  const st = memStore();
  const tg = mk(st);
  let s = tg.state();
  const r = act(s, { type: 'counter', target: 'A', key: 'energy', d: 3 }); tg.store.recorder(tg.id).push(r.events);
  s = tg.newGame({ played: 1, first: 1, now: 5000 });
  assert.equal(s.turn, 1);
  assert.equal(s.turnStartedAt, 5000);
  assert.ok(s.players.every((p) => p.life === 20 && p.energy === 0 && p.poison === 0));
  assert.ok(readTour(st, 'm1', 1));
  const r2 = act(s, { type: 'life', target: 'B', d: -2 }); tg.store.recorder(tg.id).push(r2.events);
  tg.restamp(2);
  assert.equal(readTour(st, 'm1', 1), null);
  assert.equal(readTour(st, 'm1', 2)?.events.length, 1);
  assert.equal(tg.state().players.find((p) => p.id === 'B').life, 18);
});

test('Partie-Ende: K.O. per Leben, Gift oder Aufgabe ⇒ entschieden, Sieger Platz 1', () => {
  const s0 = mk(memStore()).state();
  const byLife = act(act(s0, { type: 'life', target: 'B', d: -20 }).state, { type: 'eliminate', target: 'B', by: 'A', at: 1 }).state;
  assert.ok(byLife.finished && byLife.players.find((p) => p.id === 'A').place === 1);
  const pois = act(s0, { type: 'poison', target: 'A', d: POISON_MAX }).state;
  assert.ok(isLethal(pois.players.find((p) => p.id === 'A')));
  const gaveUp = act(s0, { type: 'eliminate', target: 'A', by: null, at: 1 }).state;
  assert.ok(gaveUp.finished && gaveUp.players.find((p) => p.id === 'B').place === 1 && gaveUp.players.find((p) => p.id === 'A').outBy === null);
  // beide tödlich: A' K.O. abgebrochen, dann B raus ⇒ A „Sieger“ ist selbst tödlich (Ansicht bietet Unentschieden)
  const both = act(act(s0, { type: 'life', target: 'A', d: -20 }).state, { type: 'life', target: 'B', d: -20 }).state;
  const end = act(both, { type: 'eliminate', target: 'B', by: null, at: 1 }).state;
  const w = end.players.find((p) => !p.out && p.place === 1);
  assert.ok(end.finished && w.id === 'A' && isLethal(w));
});

test('Commander-Wege gibt es in der lokalen Quelle nicht (laut scheitern)', async () => {
  const tg = mk(memStore());
  await assert.rejects(() => tg.store.finishGame());
  await assert.rejects(() => tg.store.setCounterPins());
  assert.equal(typeof tg.store.subscribe('x', () => {}), 'function');
  assert.equal(tg.store.publish('x', {}), undefined);
});

test('clearTour löscht Partie und Layout-Merker; sweepTour räumt fertige und alte Matches', () => {
  const st = memStore();
  mk(st);
  st.setItem(`ttg.layout.${tourGameId('m1')}`, 'unten');
  clearTour(st, 'm1');
  assert.equal(st.getItem(tourKey('m1')), null);
  assert.equal(st.getItem(`ttg.layout.${tourGameId('m1')}`), null);
  const now = Date.now();
  mk(st, { matchId: 'm2', now }); mk(st, { matchId: 'm3', now }); mk(st, { matchId: 'm4', now });
  const old = JSON.parse(st.getItem(tourKey('m4'))); old.at = 0; st.setItem(tourKey('m4'), JSON.stringify(old));
  st.setItem('ttg.queue.c1', '[]'); // Commander-Warteschlange bleibt
  const n = sweepTour(st, { now: Date.now(), isDone: (id) => id === 'm2' });
  assert.equal(n, 2);
  assert.ok(st.getItem(tourKey('m3')));
  assert.equal(st.getItem(tourKey('m2')), null);
  assert.equal(st.getItem(tourKey('m4')), null);
  assert.equal(st.getItem('ttg.queue.c1'), '[]');
  assert.equal(sweepTour(null, { now: 1 }), 0);
});

test('Angriffsarten: Turnier ohne Commander-Schaden, Commander unverändert', () => {
  const L = { damage: 'Schaden', cmd: 'Commander', poison: 'Gift' };
  assert.deepEqual(kinds(L, null, { cmd: false }).map((k) => k.kind), ['damage', 'poison']);
  assert.deepEqual(kinds(L, ['X', 'Y'], { cmd: false }).map((k) => k.kind), ['damage', 'poison']);
  assert.deepEqual(kinds(L, null).map((k) => k.kind), ['damage', 'cmd', 'poison']);
  assert.deepEqual(kinds(L, ['X', 'Y']).map((k) => k.kind), ['damage', 'cmd', 'cmd2', 'poison']);
});

test('Zähler-Sheet: omit nimmt die Steuer heraus, ohne omit wie bisher', () => {
  const p = { poison: 0, tax: 2, tax2: 1, energy: 0 };
  const tour = counterRows(p, { partner: true, pins: ['poison'], omit: ['tax', 'tax2'] });
  assert.deepEqual(tour.top.map((r) => r.key), ['poison']);
  assert.ok(![...tour.top, ...tour.rest].some((r) => r.key === 'tax' || r.key === 'tax2'));
  const cmd = counterRows(p, { partner: true, pins: DEFAULT_PINS });
  assert.deepEqual(cmd.top.map((r) => r.key), ['tax', 'tax2', 'poison']);
});
