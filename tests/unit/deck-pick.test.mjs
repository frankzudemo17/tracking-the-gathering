// Deck-Auswahl im Setup (09.12.2026): deckGroups() ordnet die Liste — eigene Decks des Spielers zuerst,
// danach je anderem Mitglied (Mitglieder-Reihenfolge) dessen Decks; Mitglieder ohne Decks fallen weg.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckGroups } from '../../src/views/deck-pick.js';

const members = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
const byOwner = { a: [{ id: 'a1' }, { id: 'a2' }], b: [], c: [{ id: 'c1' }], d: [{ id: 'd1' }] };
const own = (mid) => byOwner[mid] || [];
const shape = (gs) => gs.map((g) => [g.ownerId, g.own, g.decks.map((d) => d.id)]);

test('eigene Decks zuerst, dann die anderen in Mitglieder-Reihenfolge', () => {
  assert.deepEqual(shape(deckGroups('c', members, own)), [['c', true, ['c1']], ['a', false, ['a1', 'a2']], ['d', false, ['d1']]]);
});

test('ohne eigene Decks nur Leihdecks, Mitglieder ohne Decks fallen weg', () => {
  assert.deepEqual(shape(deckGroups('b', members, own)), [['a', false, ['a1', 'a2']], ['c', false, ['c1']], ['d', false, ['d1']]]);
});

test('keine Decks in der Gruppe ⇒ leere Liste', () => {
  assert.deepEqual(deckGroups('a', members, () => []), []);
});
