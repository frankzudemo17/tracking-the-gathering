// Turniermodus (T2): gemeinsamer Datenzugriff der Turnier-Views — eine Store-Instanz (Vertrag aus T1), Mitglieder der
// Gruppe (auch entfernte: ihre Namen stehen in alten Turnieren) und Bildadressen. Netz-Importe nur hier und in den Views.
import { sb, must, avatarUrls, avatarUrlsNow } from '../supabase.js';
import { createTournamentStore } from '../lib/tournament-store.js';
import { memberName, memberAvatarPath, pathAvatar } from '../lib/parts.js';
import { state, currentMembership, isAdmin } from '../state.js';
import { errText } from '../lib/ui.js';
import { MEMBER_SELECT } from './groups.js';
import { tournamentError } from './tournament-ui.js';

/** @type {ReturnType<typeof createTournamentStore> | null} */
let shared = null;
export const tstore = () => (shared ??= createTournamentStore(sb));

/** Alle Mitglieder der Gruppe in Beitritts-Reihenfolge (entfernte mit removed_at). */
export async function loadMembers(/** @type {string} */ gid) {
  return /** @type {any[]} */ (await sb.from('members').select(MEMBER_SELECT).eq('playgroup_id', gid).order('created_at').then(must));
}

/**
 * Namen und Avatare zu Mitglieds-Ids: { nameOf, avatarOf, member, urls } — urls füllt sich über `signed()`.
 * @param {any[]} members
 */
export function people(members) {
  const byId = new Map(members.map((m) => [m.id, m]));
  const paths = members.map(memberAvatarPath).filter(Boolean);
  const ctx = {
    byId,
    /** @type {Record<string, string|null>} */ urls: /** @type {any} */ (avatarUrlsNow(paths)),
    nameOf: (/** @type {string} */ id) => memberName(byId.get(id) || {}) || '?',
    avatarOf: (/** @type {string} */ id, size = 40, ring = false) => {
      const m = byId.get(id) || {};
      return pathAvatar({ name: memberName(m) || '?', path: memberAvatarPath(m), urls: ctx.urls, size, ring });
    },
    /** Bildadressen nachladen (Fehler still); true, wenn neue dazukamen. */
    signed: async () => {
      const u = await avatarUrls(paths).catch(() => ({}));
      const fresh = Object.keys(u).some((k) => u[k] && !ctx.urls[k]);
      ctx.urls = { ...ctx.urls, ...u };
      return fresh;
    },
  };
  return ctx;
}

/** Eigene Mitglieds-Id in der aktuellen Gruppe. */
export const myMember = () => currentMembership()?.id || null;

/** Leitung: Ersteller-Mitglied oder Gruppen-Admin (Ersatz-Leitung, wie der Server). */
export const isLead = (/** @type {any} */ tr) => !!tr && (tr.leadMember === myMember() || isAdmin());

/** Fehlertext eines Turnier-Aufrufs: Maschinenkürzel übersetzt, sonst der allgemeine Fehlertext. */
export const tErr = (/** @type {any} */ e) => tournamentError(e) || errText(e);

export { state };
