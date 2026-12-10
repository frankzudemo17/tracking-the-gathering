// Feldhintergrund „Profilbild“ (10.12.2026): field_mode 'avatar' über RPC und direkt erlaubt, vorher abgelehnt;
// Grants und übrige Prüfungen von set_deck_field_color unverändert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, tools, U } from './harness.mjs';

const FILE = '20261210000000_feld_profilbild.sql';

async function setup(opts) {
  const db = await freshDb(opts);
  const h = tools(db);
  await h.seedUser(U.A, { email: 'a@x.test' });
  await h.as(U.A);
  const [d] = await h.q(`insert into decks (owner_profile_id, commander_name, short_name) values ($1, 'Tymna', 'Tymna') returning id`, [U.A]);
  return { db, h, deck: d.id };
}

test('avatar per RPC und direkt erlaubt, Farbe darf mitkommen, art bleibt Standard', async () => {
  const { db, h, deck } = await setup();
  const [r] = await h.q(`select field_mode, field_color from set_deck_field_color($1, 'avatar')`, [deck]);
  assert.deepEqual([r.field_mode, r.field_color], ['avatar', null]);
  const [r2] = await h.q(`select field_mode, field_color from set_deck_field_color($1, 'avatar', '#2D6DB5')`, [deck]);
  assert.deepEqual([r2.field_mode, r2.field_color], ['avatar', '#2D6DB5']);
  assert.equal(await h.err(`update decks set field_mode = 'avatar' where id = $1`, [deck]), null);
  assert.match(await h.err(`select * from set_deck_field_color($1, 'profil')`, [deck]), /Ungültiger Modus/);
  const [n] = await h.q(`insert into decks (owner_profile_id, commander_name, short_name) values ($1, 'X', 'X') returning field_mode`, [U.A]);
  assert.equal(n.field_mode, 'art');
  await h.su();
  const g = await h.q(`select has_function_privilege('anon', 'public.set_deck_field_color(uuid, text, text)', 'execute') a,
    has_function_privilege('authenticated', 'public.set_deck_field_color(uuid, text, text)', 'execute') u`);
  assert.deepEqual([g[0].a, g[0].u], [false, true]);
  await db.close();
});

test('Gegenprobe: vor der Migration ist avatar ungültig', async () => {
  const { db, h, deck } = await setup({ until: FILE });
  assert.match(await h.err(`select * from set_deck_field_color($1, 'avatar')`, [deck]), /Ungültiger Modus/);
  assert.match(await h.err(`update decks set field_mode = 'avatar' where id = $1`, [deck]), /decks_field_mode_check/);
  await db.close();
});
