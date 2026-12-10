// E2E Feldhintergrund „Profilbild“ (Franco 10.12.2026): Option im Feldfarbe-Fenster nur mit Profilbild des Spielers;
// Feld zeigt das Profilbild des Spielers am Platz (nicht des Deck-Besitzers), ohne Profilbild das Commander-Bild.
// A = 'a' „Franco Test“ (Deck Tymna), B = 'b' „Luka Test“ (leiht Tymna). A bekommt ein Profilbild, B nicht.
// Aufräumen: Tymna zurück auf 'art', A ohne Profilbild (Grundzustand räumt Bilder ohnehin).
import { ok, ctx, waitHash, login, prepare, testImage } from './harness.mjs';

export default async function feldProfilbildE2e({ browser, base: BASE }) {
  await prepare({ members: ['b', 'c'], decks: [['a', 'tymna']] });
  console.log('\nFeld Profilbild: Anmelden als A (Franco Test)');
  const IMG = await testImage(browser);
  const P = await ctx(browser, 'FP');
  await P.goto(BASE);
  await waitHash(P, '#/login');
  await login(P, 'a');
  await waitHash(P, '#/start');
  const db = (fn, arg) => P.evaluate(async ([src, a]) => {
    const { sb } = await import('/src/supabase.js');
    const { state } = await import('/src/state.js');
    // eslint-disable-next-line no-new-func
    return new Function('sb', 'state', 'a', `return (async () => { ${src} })()`)(sb, state, a);
  }, [fn, arg]);
  const tymna = await db("const r = await sb.from('decks').select('id').ilike('commander_name', 'Tymna%').eq('archived', false).limit(1); if (r.error) throw r.error; return r.data[0]?.id;");
  ok('Deck Tymna vorhanden', !!tymna);

  try {
    // ------------------------------------------------ ohne Profilbild: keine Option
    await P.goto(BASE + '#/spiel-neu');
    await P.waitForSelector('.su-row');
    const A = await db('return state.memberships.find((m) => m.playgroup_id === state.groupId)?.id;');
    await P.click(`[data-act="color"][data-mid="${A}"]`);
    await P.waitForSelector('.su-preview');
    ok('Ohne Profilbild: keine Option „Profilbild“', (await P.locator('.su-opt[data-mode="avatar"]').count()) === 0);
    await P.click('[data-act="done"]');

    // ------------------------------------------------ Profilbild für A setzen
    await P.goto(BASE + '#/profil');
    await P.waitForSelector('[data-act="photo"]');
    await P.click('[data-act="photo"]');
    await P.setInputFiles('.sheet input[type=file]:not([capture])', IMG);
    await P.waitForSelector('.sheet-wrap', { state: 'detached', timeout: 20000 });
    await P.waitForSelector('.prof-head .avatar[style*="background-image"]', { timeout: 15000 });
    ok('A hat ein Profilbild', true);

    // ------------------------------------------------ Option wählen, gespeichert
    await P.goto(BASE + '#/spiel-neu');
    await P.waitForSelector('.su-row');
    await P.click(`[data-act="color"][data-mid="${A}"]`);
    await P.waitForSelector('.su-opt[data-mode="avatar"]', { timeout: 15000 });
    await P.click('.su-opt[data-mode="avatar"]');
    await P.waitForSelector('.su-opt[data-mode="avatar"][aria-pressed="true"]');
    const end = Date.now() + 10000; let mode;
    do { mode = await db("const r = await sb.from('decks').select('field_mode').eq('id', a).single(); return r.data?.field_mode;", tymna); if (mode === 'avatar') break; await P.waitForTimeout(300); } while (Date.now() < end);
    ok("Option „Profilbild“ ⇒ decks.field_mode = 'avatar'", mode === 'avatar', String(mode));
    ok('Vorschau zeigt das Profilbild (kein Scryfall-Bild)', await P.evaluate(() => {
      const i = document.querySelector('.su-preview .su-art i'); const v = i ? getComputedStyle(i).getPropertyValue('--img') : '';
      return !!v && !/scryfall/.test(v) && document.querySelectorAll('.su-preview .su-art i').length === 1;
    }));
    await P.shot('feld-profilbild-fenster');
    await P.click('[data-act="done"]');

    // ------------------------------------------------ B leiht Tymna (B ohne Profilbild ⇒ Commander-Bild), Spiel starten
    const B = await db("const r = await sb.from('members').select('id, profiles!members_profile_id_fkey(display_name)').eq('playgroup_id', state.groupId); return r.data.find((m) => m.profiles?.display_name === 'Luka Test')?.id;");
    if ((await P.getAttribute(`[data-act="member"][data-id="${B}"]`, 'aria-pressed')) !== 'true') await P.click(`[data-act="member"][data-id="${B}"]`);
    if ((await P.locator(`.su-row[data-mid="${B}"] .su-deckbtn`).count()) === 0) {
      await P.click(`.su-row[data-mid="${B}"] [data-act="pick"]`);
      await P.click('.dp-opt[aria-pressed="false"]');
    }
    await P.click('[data-act="start"]');
    await P.waitForFunction(() => /^#\/spiel\/[^/]+$/.test(location.hash), null, { timeout: 20000 });
    await P.waitForSelector('.lc-field', { timeout: 20000 });
    // Intro/Hinweise wegtippen, falls da
    await P.evaluate(() => document.querySelector('[data-intro-skip], .intro')?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const arts = async () => P.evaluate(([a, b]) => {
      const img = (id) => [...document.querySelectorAll(`.lc-field[data-pid="${id}"] .lc-art i`)].map((i) => getComputedStyle(i).getPropertyValue('--img'));
      return { a: img(a), b: img(b) };
    }, [A, B]);
    let got; const end2 = Date.now() + 15000;
    do { got = await arts(); if (got.a.length === 1 && !/scryfall/.test(got.a[0])) break; await P.waitForTimeout(300); } while (Date.now() < end2);
    ok('Lifecounter: Feld von A zeigt sein Profilbild', got.a.length === 1 && !!got.a[0] && !/scryfall/.test(got.a[0]), JSON.stringify(got));
    ok('Lifecounter: Feld von B (gleiches Deck, ohne Profilbild) zeigt das Commander-Bild', got.b.length >= 1 && got.b.every((u) => /scryfall/.test(u)), JSON.stringify(got));
    await P.waitForTimeout(800);
    await P.shot('feld-profilbild-lifecounter');

    // ------------------------------------------------ Turnier: Profilbild automatisch als Hintergrund (A ja, B nein)
    const tid = await db(`
      const { createTournamentStore } = await import('/src/lib/tournament-store.js');
      const T = await import('/src/game/tournament.js');
      const ts = createTournamentStore(sb);
      const old = await ts.running(state.groupId); if (old) await ts.remove(old.t.id);
      const ms = (await sb.from('members').select('id, removed_at').eq('playgroup_id', state.groupId)).data.filter((m) => !m.removed_at).map((m) => m.id);
      const me = state.memberships.find((m) => m.playgroup_id === state.groupId).id;
      const pick = [me, ...ms.filter((x) => x !== me)].slice(0, 3);
      const cfg = { ...T.recommend(3), boPrelim: 1, boKo: 1 };
      const t = await ts.create(state.groupId, 'draft', cfg, pick, () => 0.5);
      return t.id || t.t?.id;`);
    ok('Turnier für den Profilbild-Test angelegt', !!tid, String(tid));
    const match = await db(`const { createTournamentStore } = await import('/src/lib/tournament-store.js');
      const d = await createTournamentStore(sb).get(a); const me = state.memberships.find((m) => m.playgroup_id === state.groupId).id;
      const m = d.matches.find((x) => (x.a === me || x.b === me) && x.status === 'open'); return m ? { id: m.id, other: m.a === me ? m.b : m.a } : null;`, tid);
    await P.goto(BASE + '#/turnier/spiel/' + match.id);
    await P.waitForSelector('.lc-field', { timeout: 20000 });
    let tg; const end3 = Date.now() + 15000;
    do {
      tg = await P.evaluate(([a, b]) => ({
        a: [...document.querySelectorAll(`.lc-field[data-pid="${a}"] .lc-art i`)].map((i) => getComputedStyle(i).getPropertyValue('--img')),
        b: document.querySelectorAll(`.lc-field[data-pid="${b}"] .lc-art i`).length,
      }), [A, match.other]);
      if (tg.a.length === 1) break; await P.waitForTimeout(300);
    } while (Date.now() < end3);
    ok('Turnier: Feld von A zeigt sein Profilbild, Gegner ohne Profilbild bleibt neutral', tg.a.length === 1 && !/scryfall/.test(tg.a[0]) && tg.b === 0, JSON.stringify(tg));
    await P.waitForTimeout(600);
    await P.shot('feld-profilbild-turnier');
    await db(`const { createTournamentStore } = await import('/src/lib/tournament-store.js'); await createTournamentStore(sb).remove(a); return true;`, tid).catch(() => {});
  } finally {
    await db("await sb.rpc('set_deck_field_color', { p_deck: a, p_mode: 'art', p_color: null }); return true;", tymna).catch(() => {});
  }
}
