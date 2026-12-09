// Deck-Auswahl im Setup „Neues Spiel“ (Wunsch 09.12.2026): Tippen aufs Deck öffnet eine Liste statt
// reihum durchzuwechseln. Oben die eigenen Decks des Spielers, darunter „Leihdecks“ je Besitzer
// (Mitglieder-Reihenfolge), ganz unten „+ Commander“ (nur wer für den Spieler Decks anlegen darf).
// Decks, die schon ein anderer am Tisch gewählt hat, bleiben wählbar und tragen nur einen Hinweis.
import { html, $ } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { sheet } from '../lib/ui.js';
import { t } from '../i18n/index.js';

const cssUrl = (u) => `url('${String(u).replace(/'/g, '%27')}')`;

/**
 * Gruppen der Liste: zuerst die Decks des Spielers selbst, dann je anderem Mitglied dessen Decks.
 * Mitglieder ohne Decks fallen weg.
 * @param {string} mid
 * @param {{ id: string }[]} members  in Anzeige-Reihenfolge
 * @param {(memberId: string) => any[]} ownDecks
 * @returns {{ ownerId: string, own: boolean, decks: any[] }[]}
 */
export function deckGroups(mid, members, ownDecks) {
  const own = { ownerId: mid, own: true, decks: ownDecks(mid) };
  const others = members.filter((m) => m.id !== mid).map((m) => ({ ownerId: m.id, own: false, decks: ownDecks(m.id) }));
  return [own, ...others].filter((g) => g.decks.length > 0);
}

/** Commander-Bild klein, Partner geteilt. */
const thumb = (d) => html`<span class="dp-art">${[d.image_url, d.partner_image_url].filter(Boolean).map((u) => html`<i style="--img:${cssUrl(u)}"></i>`)}</span>`;

const pips = (d) => html`<span class="pips">${d.color_identity?.length
  ? d.color_identity.map((c) => html`<i class="pip ${c}"></i>`) : html`<i class="pip dp-colorless"></i>`}</span>`;

function optHtml(d, current, usedBy) {
  const on = d.id === current;
  const title = d.short_name || d.commander_name;
  const full = [d.commander_name, d.partner_name].filter(Boolean).join(' + ');
  const sub = [full !== title ? full : '', usedBy.has(d.id) ? t('setup.pick.inUse', { name: usedBy.get(d.id) }) : ''].filter(Boolean).join(' · ');
  return html`<button type="button" class="dp-opt" data-deck="${d.id}" aria-pressed="${String(on)}">
    ${thumb(d)}<span class="grow"><b>${title}</b>${sub ? html`<small>${sub}</small>` : ''}</span>${pips(d)}${on ? icon('check', 20) : ''}</button>`;
}

/**
 * Öffnet die Auswahl als Sheet.
 * @param {{
 *   playerName: string,
 *   groups: { ownerId: string, own: boolean, decks: any[] }[],
 *   current: string | null,
 *   usedBy: Map<string, string>,      Deck-ID → Name des anderen Spielers, der es gewählt hat
 *   nameOf: (memberId: string) => string,
 *   addHref: string | null,           „+ Commander“ (null = nicht erlaubt)
 *   onPick: (deckId: string) => void,
 *   onDetour: () => void,             vor dem Umweg zu „+ Commander“ (Entwurf sichern)
 * }} o
 */
export function openDeckPicker({ playerName, groups, current, usedBy, nameOf, addHref, onPick, onDetour }) {
  const own = groups.find((g) => g.own);
  const lent = groups.filter((g) => !g.own);
  const body = html`<div class="su-sheet dp">
    <div class="su-sh-head"><span class="t"><h3>${t('setup.pick.title')}</h3><small>${t('setup.pick.sub', { name: playerName })}</small></span></div>
    ${own ? html`<div class="dp-sec"><span class="su-eyebrow">${t('setup.pick.own')}</span>
      <div class="dp-list">${own.decks.map((d) => optHtml(d, current, usedBy))}</div></div>` : ''}
    ${lent.length ? html`<div class="dp-sec"><span class="su-eyebrow">${t('setup.pick.lent')}</span>
      ${lent.map((g) => html`<span class="dp-owner">${nameOf(g.ownerId)}</span>
        <div class="dp-list">${g.decks.map((d) => optHtml(d, current, usedBy))}</div>`)}</div>` : ''}
    ${!own && !lent.length ? html`<p class="su-mu su-small">${t('setup.pick.none')}</p>` : ''}
    ${addHref ? html`<a class="dp-add" href="${addHref}" data-detour>${icon('plus', 18)}${t('setup.pick.add')}</a>` : ''}
  </div>`;
  sheet(t('setup.pick.title'), body, (sh, close) => {
    sh.addEventListener('click', (e) => {
      const tgt = /** @type {HTMLElement} */ (e.target);
      if (tgt.closest('[data-detour]')) { onDetour(); return; } // Link folgt, Sheet schließt beim Routenwechsel
      const b = /** @type {HTMLElement | null} */ (tgt.closest('[data-deck]'));
      if (!b) return;
      close();
      if (b.dataset.deck !== current) onPick(b.dataset.deck);
    });
    // aktuelles Deck sichtbar, auch wenn die Liste lang ist
    requestAnimationFrame(() => $('.dp-opt[aria-pressed="true"]', sh)?.scrollIntoView({ block: 'nearest' }));
  });
}
