// Start, Router, Auth-Status
import { sb, configured } from './supabase.js';
import { state, loadMe, applyPrefs, pendingCode, clearCaches, prestartSession, bootState, hydrateCapped, seedFrom, isAdmin, isSuperadmin } from './state.js';
import { route, current, go } from './router.js';
import { html, mount, $ } from './lib/dom.js';
import { icon } from './lib/icons.js';
import { loading } from './lib/parts.js';
import { t } from './i18n/index.js';
import { applyDevicePrefs, onPrefs, keepAwake } from './lib/prefs.js';
import { setupSwUpdate } from './lib/sw-update.js';
import { pageCache } from './lib/cache.js';
import { startRefill } from './lib/refill.js';
import { activeTab } from './lib/nav-tab.js';

// ---------- Routen ----------
const v = (name) => () => import(`./views/${name}.js`);
route('/login', v('login'), { public: true, swap: true });
route('/registrieren', v('register'), { public: true });
route('/passwort-vergessen', v('forgot'), { public: true });
route('/passwort-neu', v('newpass'));
route('/code/:code', v('join'), { public: true });
route('/willkommen', v('welcome'));
// Spielende, Historie, Statistik (Etappe 4/5, Naht P13).
route('/historie', v('history'), { nav: 'history', group: true, arg: 'history', swap: true });
route('/rangliste', v('board'), { nav: 'board', group: true, arg: 'board', swap: true });
route('/partie/:id', v('game-detail'), { nav: 'history', group: true, arg: 'history' });
route('/abend/:id', v('recap'), { nav: 'history', group: true, arg: 'history' });
route('/spiel/:id/ende', v('result'), { group: true, arg: 'history' });
route('/start', v('start'), { nav: 'start', group: true, swap: true });
route('/spielen', v('setup'), { nav: 'play', group: true });
route('/profil', v('profile'), { nav: 'me', group: true, swap: true });
route('/profil/:memberId', v('profile'), { nav: 'me', group: true, swap: true });
route('/gruppen', v('groups'), { swap: true, rights: true });
route('/einstellungen', v('settings'), { nav: 'me', swap: true });
route('/einstellungen/konto', v('settings-account'), { nav: 'me' });
route('/einstellungen/anleitung', v('guide'), { nav: 'me' }); // P7 „So funktioniert’s“
route('/einstellungen/verwaltung', v('admin'), { nav: 'me', rights: true });
// Rechtliches und Datenschutz auch ohne Anmeldung lesbar (ohne Navigationsleiste)
route('/einstellungen/rechtliches', v('legal'), { public: true, swap: true });
route('/datenschutz', v('legal'), { public: true, arg: 'privacy', swap: true });
route('/spieler-neu', v('add-player'), { group: true });
route('/deck-neu/:memberId', v('add-deck'), { group: true });
route('/deck/:id', v('deck'), { nav: 'me', group: true });
// Spielen (Etappe 3, P8 schaltet frei): /spielen (Nav) und /spiel-neu zeigen das Setup, /spiel/:id den Lifecounter.
route('/spiel-neu', v('setup'), { group: true });
route('/spiel/:id', v('life'), { group: true });
route('/beitreten', v('join'), { public: true }); // Naht P3: Platzhalter, P6 ersetzt join.js (Live-Beitritt)
route('/beitreten/:code', v('join'), { public: true });
// Turniermodus (T2, Welle ttg-turnier): Reiter „Turnier“ auf Spielen (Tab play), Turnierhistorie (Tab history),
// 1-gegen-1-Zähler ohne Leiste. /turnier/neu und /turnier/spiel/… vor /turnier/:id.
route('/turnier', v('tournament-hub'), { nav: 'play', group: true });
route('/turnier/neu', v('tournament-new'), { nav: 'play', group: true });
route('/turnier/spiel/:matchId', v('tournament-play'), { group: true });
route('/turnier/:id', v('tournament'), { nav: 'play', group: true });
route('/historie/turniere', v('tournament-history'), { nav: 'history', group: true });

const NAV = [
  ['start', '#/start', 'home'], ['play', '#/spielen', 'play'], ['history', '#/historie', 'history'],
  ['board', '#/rangliste', 'trophy'], ['me', '#/profil', 'user'],
];
// Aktiver Tab zeigt das gefüllte Icon
// P12: Tab-Routen (Entscheid 10) und Routen, die sofort gemerkten Stand oder Gerüst zeichnen.
// Getrennt von den Routen-Optionen gehalten, damit der Naht-Block (Test K1) unverändert bleibt.
const TABS = new Set(['/start', '/spielen', '/historie', '/rangliste', '/profil']);
const SKELETON = new Set(['/start', '/historie', '/rangliste', '/profil']);
const bare = (/** @type {string} */ p) => p.replace(/\/$/, '') || '/';
// statt des Lade-Kreises (Entscheid 7) — der View meldet ein Scheitern des ersten Ladens über ctx.fail(e).

const app = $('#app');
let renderToken = 0;
// Passwort-Link aus der Mail: ?reset=1&code=… (synchron merken, bevor supabase-js die URL aufräumt)
const cameFromReset = new URLSearchParams(location.search).has('reset');

function navHtml(active) {
  return html`<nav class="nav" aria-label="Hauptnavigation">${NAV.map(([k, href, ic]) =>
    html`<a href="${href}" ${active === k ? html`aria-current="page"` : ''}>${icon(active === k ? ic + 'Fill' : ic, 23)}<span>${t(`nav.${k}`)}</span></a>`)}</nav>`;
}

/** P12: Leiste bleibt derselbe Knoten — nur aria-current, Icon und (nach Sprachwechsel) Beschriftung wechseln. */
function syncNav(nav, active) {
  const links = nav.querySelectorAll(':scope > a');
  NAV.forEach(([k, , ic], i) => {
    const a = links[i];
    if (!a) return;
    const on = active === k;
    if (on !== (a.getAttribute('aria-current') === 'page')) {
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      const tmp = document.createElement('span');
      mount(tmp, icon(on ? ic + 'Fill' : ic, 23));
      const svg = a.querySelector('svg');
      if (svg && tmp.firstElementChild) svg.replaceWith(tmp.firstElementChild);
    }
    const label = a.querySelector('span');
    if (label && label.textContent !== t(`nav.${k}`)) label.textContent = t(`nav.${k}`);
  });
}

/** P12 Entscheid 7: neuer #view je Seitenwechsel, die Leiste bleibt stehen. */
// P13: zuletzt heller Reiter (fremdes Profil/Deck behält ihn, statt „Profil“ zu markieren)
let lastNav = null;
function frame(r) {
  const active = activeTab(r, state.memberships.map((m) => m.id), lastNav);
  lastNav = active;
  const view = document.createElement('main');
  view.id = 'view';
  view.className = `screen ${r.opts.nav ? 'with-nav' : ''}`;
  if (SKELETON.has(bare(r.path))) view.setAttribute('aria-busy', 'true');
  else mount(view, loading());
  const old = app.querySelector(':scope > #view');
  let nav = r.opts.nav ? app.querySelector(':scope > nav.nav') : null;
  if (nav) syncNav(nav, active);
  else if (r.opts.nav) { const tmp = document.createElement('div'); mount(tmp, navHtml(active)); nav = tmp.firstElementChild; }
  for (const c of [...app.children]) if (c !== old && c !== nav) c.remove();
  if (old) old.replaceWith(view); else app.prepend(view);
  if (nav && nav.parentNode !== app) app.append(nav);
  return view;
}

/** Fehlerweg wie bisher: Fehlerblock in #view, Leiste bleibt. */
function showError(e) {
  const view = $('#view');
  if (!view) return;
  view.removeAttribute('aria-busy');
  mount(view, html`<div class="empty"><b>${t('common.error')}</b><span class="small">${e?.message || ''}</span>
        <button class="btn outline" type="button" data-reload>${t('common.reload')}</button></div>`);
  $('#view [data-reload]')?.addEventListener('click', () => location.reload());
}

// P12 Entscheid 10: page:*-Einträge überleben nur den Wechsel Tab-Route → andere Tab-Route.
let lastPath = null;
// P6: der erste Seitenaufruf nach dem Start gilt als „von einer Tab-Route“ — sonst verwürfe die Regel die eben aus dem
// Gerätespeicher gesäten page:*-Einträge (in P12 war der Speicher beim Start leer, dort ohne Wirkung).
let lastTab = true;
function tabRule(r) {
  const tab = TABS.has(bare(r.path));
  const keep = lastTab && tab && lastPath !== bare(r.path);
  lastPath = bare(r.path); lastTab = tab;
  // P6 Entscheid 8: nur Arbeitsspeicher — im Gerätespeicher erfüllt die Schreibmarke diesen Zweck genauer
  if (!keep) pageCache.drop((p) => p.name.startsWith('page:'), { keepStored: true });
}

// Ein View-Modul ließ sich nicht laden (Netz kurz weg oder neue Version mitten im Betrieb):
// einmal von selbst neu laden; passiert es binnen 30 s wieder, den Fehler zeigen (keine Schleife).
function reloadOnce() {
  try {
    const last = Number(sessionStorage.getItem('ttg.reload') || 0);
    if (Date.now() - last < 30000) return false;
    sessionStorage.setItem('ttg.reload', String(Date.now()));
  } catch { return false; }
  location.reload();
  return true;
}

export async function render() {
  const token = ++renderToken;
  const r = current();
  if (!r) return go('/start', { replace: true });

  // Zugriffsregeln
  if (!state.session && !r.opts.public) return go('/login', { replace: true });
  if (state.session && ['/login', '/registrieren'].includes(r.path)) return go('/start', { replace: true });
  if (state.session && r.opts.group && !state.groupId) return go('/willkommen', { replace: true });

  tabRule(r);
  frame(r);
  const isStale = () => token !== renderToken;
  const fail = (e) => { console.error(e); if (!isStale()) showError(e); };
  try {
    let mod;
    const sw = swNext(r.opts.swap === true); if (sw !== 'go' && (await sw) === 'reload') return; // P11: neue Version nur an ruhiger Stelle
    try { mod = await r.load(); } catch (e) { if (reloadOnce()) return; throw e; }
    if (token !== renderToken) return;
    const view = $('#view');
    await mod.default(view, { params: r.params, arg: r.opts.arg, isStale, fail });
    if (token === renderToken) { view.focus?.({ preventScroll: true }); window.scrollTo(0, 0); }
  } catch (e) {
    console.error(e);
    if (token === renderToken) showError(e);
  }
}

// ---------- Start ----------
async function boot() {
  applyPrefs(null);
  // Tisch-Einstellungen (P7): html[data-motion]/[data-turntime] und Wake Lock auf /spiel/…, je Gerät (src/lib/prefs.js)
  applyDevicePrefs();
  const awake = keepAwake(() => location.hash.startsWith('#/spiel/') || location.hash.startsWith('#/turnier/spiel/')); // T2: 1-gegen-1-Zähler
  onPrefs((p) => { applyDevicePrefs(p); awake.check(); });
  window.addEventListener('hashchange', awake.check);
  document.addEventListener('visibilitychange', awake.check);
  awake.check();
  if (!configured) { mount(app, html`<main class="screen"><p>Supabase ist noch nicht konfiguriert (src/config.js).</p></main>`); return; }

  // P6 Entscheid 5: Vorstart aus dem Gerätespeicher — erstes Bild vor der Netz-Bestätigung der Sitzung.
  // (d) keine Rückkehr aus einem Mail-Link, (e) Zielroute nicht öffentlich, (a)+(b) prestartSession, (c) bootState.
  // (f) Zielroute fragt beim Zeichnen keine Rechte am Server ab (rights: Verwaltung, Gruppen) — gespeicherte Rechte
  // können veraltet sein; diese Routen nehmen den heutigen Weg mit frischem loadMe().
  const q = new URLSearchParams(location.search);
  const fromLink = ['code', 'reset', 'error'].some((k) => q.has(k)) || /(^|[#&?])(error|error_code|access_token)=/.test(location.hash);
  const target = current();
  const stored = !fromLink && !(target?.opts.public) && !(target?.opts.rights) ? prestartSession() : null;
  if (stored) {
    // Hörer vor dem ersten await: ein Abmelden/Kontowechsel während des Vorstarts leert sofort.
    state.session = stored;
    sb.auth.onAuthStateChange(onAuth);
    if (await bootState(stored)) {
      startUi();
      confirmPrestart(stored.user.id);
      return;
    }
    // (c) nicht erfüllt oder Deckel gerissen ⇒ heutiger Weg (Hörer steht schon)
    const { data } = await sb.auth.getSession();
    state.session = data.session;
    await afterSession();
    startUi();
    return;
  }

  // Nach Klick auf einen Passwort-Link: ?code=… wird von supabase-js eingelöst
  const { data } = await sb.auth.getSession();
  state.session = data.session;
  await afterSession();

  sb.auth.onAuthStateChange(onAuth);
  startUi();
}

/** Heutiger Weg nach getSession(): loadMe() ∥ Gerätespeicher lesen (Deckel), dann säen — vor render(). */
async function afterSession() {
  const uid = state.session?.user?.id;
  if (!uid) return;
  const [, res] = await Promise.all([loadMe().catch((e) => console.error(e)), hydrateCapped(uid)]);
  if (res) await seedFrom(uid, res);
}

/**
 * Vorstart bestätigen (Entscheid 5, Nachtrag 1 O1): gleiche Konto-ID ⇒ frische Sitzung, loadMe() im Hintergrund;
 * keine Sitzung ohne Netzfehler ⇒ wie Abmelden; Netzfehler ⇒ Vorstart-Zustand bleibt; andere Konto-ID ⇒ wie Kontowechsel.
 * @param {string} uid
 */
async function confirmPrestart(uid) {
  const { data, error } = await sb.auth.getSession();
  const s = data?.session || null;
  if (state.session?.user?.id !== uid) return; // der Hörer hat schon gewechselt/abgemeldet
  if (s && s.user.id === uid) {
    state.session = s;
    // Gruppe und Rechte des gespeicherten Standes: ändert loadMe() eins davon (Gruppe weg, Admin/Superadmin entzogen
    // oder neu), zeichnet die Route neu — Zugriffsregeln und Weiterleitungen der Views greifen dann mit dem frischen Stand.
    const seen = () => `${state.groupId}|${isAdmin()}|${isSuperadmin()}`;
    const before = seen();
    await loadMe().catch((e) => console.error(e));
    if (state.session?.user?.id === uid && (seen() !== before || !state.groupId)) render();
    return;
  }
  if (!s && error && (error.name === 'AuthRetryableFetchError' || /** @type {any} */ (error).status === 0)) return;
  clearCaches();
  $('#view')?.replaceChildren();
  if (!s) { state.session = null; state.profile = null; state.memberships = []; state.groupId = null; go('/login', { replace: true }); return; }
  state.session = s; state.profile = null; state.memberships = []; state.groupId = null;
  await loadMe().catch((e) => console.error(e));
  go('/start', { replace: true });
}

/** @param {string} event @param {any} session */
function onAuth(event, session) {
  // P6: INITIAL_SESSION bestätigt nur, was getSession() schon liefert (Vorstart: dort ausgewertet, auch bei Netzfehler).
  if (event === 'INITIAL_SESSION') return;
  // P12 Entscheid 13: Abmelden (alle Wege inkl. Sitzungsablauf, zweiter Tab, Konto löschen) und Kontowechsel
  // leeren alles Gemerkte sofort — vor loadMe() und vor jedem Zeichnen des neuen Kontos.
  if (event === 'SIGNED_OUT' || (session && session.user.id !== state.session?.user?.id)) clearCaches();
  // Supabase empfiehlt: im Callback nichts awaiten, sonst blockiert der Client
  setTimeout(async () => {
    const was = state.session?.user?.id;
    // Direkter Kontowechsel (ohne Abmelden, z. B. zweiter Tab): Inhalt des alten Kontos sofort weg
    if (was && session && session.user.id !== was) $('#view')?.replaceChildren();
    state.session = session;
    if (event === 'PASSWORD_RECOVERY') { go('/passwort-neu'); return; }
    if (event === 'SIGNED_OUT') { state.profile = null; state.memberships = []; state.groupId = null; go('/login', { replace: true }); return; }
    if (session && session.user.id !== was) {
      await loadMe().catch((e) => console.error(e));
      const code = pendingCode.get();
      go(code ? `/code/${encodeURIComponent(code)}` : '/start', { replace: true });
    }
  }, 0);
}

/** Router, Gesten-Sperre, Nachfüllen, erstes Zeichnen. */
function startUi() {
  // Query-Parameter vom Mail-Link aufräumen (der #-Teil bleibt)
  if (location.search) history.replaceState(null, '', location.pathname + (cameFromReset && state.session ? '#/passwort-neu' : location.hash));

  window.addEventListener('hashchange', render);
  // iOS: Zwei-Finger-Zoom abfangen (Safari ignoriert user-scalable=no; die App soll sich nicht zoomen lassen)
  for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
  startRefill(); // P6 Entscheid 10
  render();
}

boot();

// Service Worker (P11 Tempo, src/lib/sw-update.js): registrieren (https; lokal nur mit localStorage['ttg.sw'] = 'on'),
// neue Version nur zwischen ruhigen Routen übernehmen. Steht nach boot(): render() läuft erst nach dessen erstem await.
const swNext = setupSwUpdate({
  container: navigator.serviceWorker, location, document,
  storage: () => sessionStorage, flag: () => localStorage.getItem('ttg.sw'),
});
