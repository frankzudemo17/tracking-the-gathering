// Schnitt (Punktequote, Franco 10.12.2026): je Spiel placePoints(n, Platz) / n, Mittel über die Spiele;
// gewertet ab AVG_MIN_GAMES, darunter „pending“ mit fehlender Spielzahl. Sollwerte von Hand gerechnet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playerAvgTable, deckAvgTable, playerTable, AVG_MIN_GAMES } from '../../src/lib/stats.js';

/** Gruppe aus Spielen [[memberId, place], …] je Spiel; ein Deck je Mitglied (d-<id>). */
function group(games, { removed = [] } = {}) {
  const ids = [...new Set(games.flat().map(([m]) => m))];
  return {
    members: ids.map((id) => ({ id, name: id.toUpperCase(), removed: removed.includes(id) })),
    decks: ids.map((id) => ({ id: `d-${id}`, shortName: `Deck ${id}` })),
    games: games.map((_, i) => ({ id: `g${i}`, status: 'finished', startedAt: `2026-11-${String(i + 1).padStart(2, '0')}T20:00:00Z` })),
    players: games.flatMap((g, i) => g.map(([memberId, place], seat) => ({ gameId: `g${i}`, memberId, deckId: `d-${memberId}`, place, seat }))),
    sessions: [], ratings: [], deckSalt: [], potg: [], turns: [],
  };
}
const quota = (rows, id) => rows.find((r) => r.memberId === id)?.quota;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test('Mindestzahl ist 5', () => assert.equal(AVG_MIN_GAMES, 5));

test('Quote je Tischgröße: 4er 100/50/25/0 %, 5er 100/60/40/20/0 %', () => {
  const four = [['a', 1], ['b', 2], ['c', 3], ['d', 4]];
  const five = [['a', 1], ['b', 2], ['c', 3], ['d', 4], ['e', 5]];
  const { ranked } = playerAvgTable(group([four]), { min: 1 });
  [['a', 1], ['b', 0.5], ['c', 0.25], ['d', 0]].forEach(([id, v]) => close(quota(ranked, id), v));
  const r5 = playerAvgTable(group([five]), { min: 1 }).ranked;
  [['a', 1], ['b', 0.6], ['c', 0.4], ['d', 0.2], ['e', 0]].forEach(([id, v]) => close(quota(r5, id), v));
});

test('Viel spielen hebt nicht: Vielspieler mit schwachen Plätzen liegt im Schnitt hinten', () => {
  // v spielt 6× (1 Sieg, 5× Platz 3 am 4er-Tisch), s spielt 5× (3 Siege, 2× Platz 2)
  const games = [];
  games.push([['v', 1], ['x', 2], ['y', 3], ['z', 4]]);
  for (let i = 0; i < 5; i++) games.push([['x', 1], ['y', 2], ['v', 3], ['z', 4]]);
  for (let i = 0; i < 3; i++) games.push([['s', 1], ['x', 2], ['y', 3], ['z', 4]]);
  for (let i = 0; i < 2; i++) games.push([['x', 1], ['s', 2], ['y', 3], ['z', 4]]);
  const d = group(games);
  const games_ = Object.fromEntries(playerTable(d).map((r) => [r.memberId, r.games]));
  assert.ok(games_.v > games_.s, 'v hat mehr Spiele');
  const { ranked } = playerAvgTable(d);
  close(quota(ranked, 'v'), (1 + 5 * 0.25) / 6); // 37,5 %
  close(quota(ranked, 's'), (3 * 1 + 2 * 0.5) / 5); // 80 %
  const pos = (id) => ranked.findIndex((r) => r.memberId === id);
  assert.ok(pos('s') < pos('v'));
});

test('Unter der Mindestzahl: pending mit fehlender Spielzahl, ohne Rang', () => {
  const g = [['a', 1], ['b', 2]];
  const games = [g, g, g, [['a', 2], ['b', 1]], g, [['a', 1], ['c', 2]]];
  const { ranked, pending } = playerAvgTable(group(games));
  assert.deepEqual(ranked.map((r) => [r.memberId, r.rank]), [['a', 1], ['b', 2]]);
  assert.deepEqual(pending.map((r) => [r.memberId, r.missing]), [['c', 4]]);
  close(quota(ranked, 'a'), 5 / 6);
});

test('Gleiche Quote ⇒ mehr Spiele vorn, gleicher Rang nur bei völligem Gleichstand', () => {
  const g = (w, l) => [[w, 1], [l, 2]];
  const games = [g('a', 'b'), g('b', 'a'), g('a', 'b'), g('b', 'a'), g('a', 'b'), g('b', 'a'), g('c', 'd'), g('d', 'c'), g('c', 'd'), g('d', 'c')];
  const { ranked } = playerAvgTable(group(games), { min: 4 });
  // a, b: 6 Spiele je 50 %; c, d: 4 Spiele je 50 % ⇒ a/b vor c/d, a und b teilen Rang 1
  assert.deepEqual(ranked.map((r) => [r.memberId, r.rank]), [['a', 1], ['b', 1], ['c', 3], ['d', 3]]);
});

test('Entfernte Mitglieder fallen weg, Decks gehen genauso', () => {
  const g = [['a', 1], ['b', 2], ['c', 3]];
  const d = group([g, g, g, g, g], { removed: ['c'] });
  assert.deepEqual(playerAvgTable(d).ranked.map((r) => r.memberId), ['a', 'b']);
  const decks = deckAvgTable(d).ranked;
  assert.equal(decks.length, 3);
  close(decks.find((r) => r.deckId === 'd-b').quota, 1 / 3);
});
