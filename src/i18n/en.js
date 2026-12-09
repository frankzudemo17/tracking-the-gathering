// Namespaces of the game packages (seam from P7): one file per package, only imported here.
import setup from './en-setup.js';
import life from './en-life.js';
import dice from './en-dice.js';
import attack from './en-attack.js';
import ko from './en-ko.js';
import intro from './en-intro.js';
// Namespaces of the wave ttg-live-feinschliff-decks (seam from P3): decklist = P5, live = P6, table = P7.
import decklist from './en-decklist.js';
import live from './en-live.js';
import table from './en-table.js';
// Namespace of wave ttg-turnier (T2): tournament mode.
import tournament from './en-tournament.js';

export default {
  app: 'Tracking the Gathering',
  tagline: 'Your Commander nights. Every game, every salty moment, every rematch.',

  nav: { start: 'Home', play: 'Play', history: 'History', board: 'Rankings', me: 'Profile' },

  auth: {
    email: 'Email', password: 'Password', name: 'Display name', namePh: 'How your group sees you',
    login: 'Sign in', register: 'Create account', forgot: 'Forgot password', haveAccount: 'I already have an account',
    noAccount: 'No account yet?', haveAccountQ: 'Already have an account?', showPw: 'Show password', hidePw: 'Hide password',
    pwHint: 'At least 8 characters.',
    registerTitle: 'Create account', registerSub: 'With your group’s invite code you are in right away.',
    inviteCode: 'Invite code', inviteCodeHint: 'Your group gives you the code.', joining: 'You are joining “{name}”.',
    forgotTitle: 'Forgot password', forgotSub: 'We will send you a link to set a new password.',
    sendLink: 'Send link', linkSent: 'If an account with this address exists, the link is on its way.',
    newPwTitle: 'New password', newPwSave: 'Save password', newPwDone: 'Password changed.',
    checkMail: 'Almost there: please confirm your email address using the link we sent you.',
    confirmTitle: 'Confirm your email',
    confirmText: 'We sent an email to {email}. Open the link in it to confirm your account.',
    confirmHint: 'No email? Check your spam folder too. If you already have an account, just sign in.',
    resend: 'Send email again', resendLogin: 'Resend confirmation email', resendWait: 'Send again in {s} s',
    resendSent: 'If this address is waiting for confirmation, a new email is on its way.', toLogin: 'Go to sign in',
    pendingCode: 'After signing in, code {code} will be redeemed.',
    errors: {
      'Invalid login credentials': 'Email or password is wrong.',
      'User already registered': 'An account with this email already exists.',
      'Email not confirmed': 'Please confirm your email address first.',
      weak: 'The password needs at least 8 characters.',
      name: 'Please enter a name with 1 to 40 characters.',
      rate: 'Too many attempts. Please wait a moment.',
      generic: 'That did not work. Please try again.',
      offline: 'No connection. Please check your internet.',
      'A user with this email address has already been registered': 'An account with this email already exists.',
      // Keywords from the P9 contract (database)
      superadmin_only: 'Only the operator of the app may do this.',
      superadmin_cannot_delete: 'The admin account of the app cannot be deleted.',
      not_group_admin: 'Only the admins of this group may do this.',
      max_accounts_range: 'Please enter a whole number from 1 to 1000.',
      signup_code_required: 'Please enter your group’s invite code.',
      signup_code_invalid: 'We don’t know this code (anymore). Please ask your group for a new one.',
      signup_full: 'All places are taken at the moment.',
      signup_anonymous_disabled: 'This app needs an account. Please sign up with an invite code.',
      // Keywords from P10 (members)
      member_removed: 'This player was removed from the group and can no longer play.',
      // keyword from T1 addendum 2 (claim_member with tournament history)
      claim_tournament_conflict: 'You and this placeholder played in the same tournament, so the takeover is not possible.',
      member_has_account: 'Members with an account come back via the invite link.',
      member_state_changed: 'Something changed in the meantime. Please check again.',
      member_files_pending: 'The profile picture could not be deleted. Please try again.',
      group_not_found: 'This group does not exist (anymore).',
      member_is_admin: 'Admins cannot be removed. Revoke their admin rights first.',
      member_is_self: 'To remove yourself, use “Leave group”.',
      last_admin: 'You are the only admin. Make someone else an admin first.',
      unavailable: 'Not available yet. Please try again later.',
    },
  },

  welcome: {
    title: 'Hi {name}', sub: 'You need an invite link from your group.',
    create: 'Create playgroup', join: 'Enter code',
  },

  home: {
    newRound: 'Ready for the next round?', newRoundSub: 'Pick players, assign decks, roll for who starts.',
    players: 'Your table', addShort: 'Add',
    newGame: 'New game', joinGame: 'Join game', joinSoon: 'Live mode arrives in stage 6.',
    leaderboard: 'Rankings', recent: 'Recently played', all: 'See all',
    noGames: 'No games yet', noGamesSub: 'After your first game, this shows who is ahead.',
    switchGroup: 'Switch playgroup',
  },

  soon: {
    play: { title: 'Life counter coming soon', sub: 'Setup, seating, life counter with drag-to-attack and the dice table arrive in stage 3.' },
    history: { title: 'History coming soon', sub: 'Saved games grouped by game night arrive in stage 4.' },
    board: { title: 'Rankings coming soon', sub: 'Points, decks and salt rankings arrive in stage 5.' },
  },
  result, history, board, recap, stats, // Etappe 4/5 (Naht P13)
  badges, // P4 Abzeichen (Welle ttg-features)
  guide, // P7 Anleitung (Welle ttg-features)

  groups: {
    title: 'Playgroups', newGroup: 'New playgroup', groupName: 'Playgroup name', groupNamePh: 'e.g. Kitchen table',
    create: 'Create', created: 'Playgroup created.',
    enterCode: 'Enter code', codeLabel: 'Invite or player code', codePh: 'TTG-XXXXXX', redeem: 'Redeem',
    codeHint: 'Invite codes start with TTG-. With a personal code (e.g. TIM-…) you take over your profile including its history.',
    invite: 'Invite', copy: 'Copy', copyLink: 'Copy link', copied: 'Copied.', shareText: 'Join our playgroup “{name}” on Tracking the Gathering:',
    inviteHint: 'Share the code or link. Whoever redeems it becomes a member of this playgroup.',
    members: 'Members', addPlaceholder: 'Add player without account',
    addPlaceholderHint: 'For people who do not want to sign up. They can take over their profile later with a code.',
    roles: { admin: 'Admin', member: 'Member', guest: 'No account' },
    membersCount: '{n} members', membersCountOne: '1 member', membersCountGuests: '{n} members · {g} without account',
    joined: 'Welcome to “{name}”.', claimed: 'Profile taken over. Your games are yours now.',
    codeWrong: 'We do not know this code. Please check it again.',
    dangerTitle: 'Delete group', dangerSub: 'Admins only. Deletes the playgroup for all members.', deleteGroup: 'Delete group',
    deleteTitle: 'Delete “{name}”?',
    deleteWarn: 'Deletes {games}, {members}, {guests} including decks and pictures. This cannot be undone.',
    deleteGames: '{n} games', deleteGamesOne: '1 game', deleteMembers: '{n} memberships', deleteMembersOne: '1 membership',
    deleteGuests: '{n} players without an account', deleteGuestsOne: '1 player without an account',
    deleteKept: 'Kept: the members’ accounts, their own decks and their other playgroups.',
    deleteType: 'Type the name of the group to confirm', deleteYes: 'Delete for good', deleted: '“{name}” was deleted.',
    deleteNameWrong: 'The name does not match.',
    deleteDeckElsewhere: 'Cannot delete: a deck of a player without an account from this group appears in games of another playgroup. Its history stays protected.',
    deleteMemberElsewhere: 'Cannot delete: games of another playgroup refer to members of this group. Their history stays protected.',
    joinLiveSoon: 'Joining live is coming soon', joinLiveSoonSub: 'Soon you will join a running game here with a code or link.',
    shareLink: 'Share link', qr: 'QR code', qrTitle: 'Invite to “{name}”', qrAlt: 'QR code with the invite link for “{name}”',
    qrHint: 'Scan with the phone camera. It leads to the same link as “Share link”.',
    renew: 'Renew link', renewTitle: 'Renew link?', renewText: 'The current link and QR code will stop working.',
    renewYes: 'Create new link', renewed: 'New link is active.',
    inviteAdminsOnly: 'The admins of this group can invite people.',
  },

  // P10: remove players, restore, leave group
  memberRemove: {
    button: 'Remove from group', title: 'Remove {name}?', chip: 'Removed',
    deleteText: '{name} has not played a game yet and will be deleted completely.',
    deleteTextAccount: '{name} has not played a game in this group yet and will be removed from the group. The account stays.',
    deleteDecks: '{n} decks will be deleted as well.', deleteDecksOne: '1 deck will be deleted as well.',
    markGames: '{name} is part of {n} games.', markGamesOne: '{name} is part of one game.',
    markGamesNone: '{name} appears in the history.',
    markRest: 'The games stay. {name} disappears from the member list, game setup and leaderboard. Undo under Group → Removed players.',
    markRestAccount: 'The games stay. {name} will no longer see the group and disappears from the member list, game setup and leaderboard.',
    accountBack: 'Removing is not a ban: with the invite link {name} can come back. To keep {name} out, renew the link afterwards.',
    live: 'A running game with {name} continues.',
    again: 'Something changed in the meantime. Please check again.',
    yesDelete: 'Delete for good', yesMark: 'Remove',
    deleted: '{name} was deleted.', marked: '{name} was removed.', already: '{name} is already removed.',
    removedTitle: 'Removed players', restore: 'Restore', restored: '{name} is back.',
    viaInvite: 'comes back via the invite link', accountDeleted: 'Account deleted',
    leave: 'Leave group', leaveSub: 'Your games stay in the history.', leaveTitle: 'Leave “{name}”?',
    leaveText: 'You are leaving “{name}”. Your games stay in the history; you will no longer see the group. You can enter it again under Admin → All groups.',
    leaveTextMember: 'You are leaving “{name}”. Your games stay in the history; you will no longer see the group. You can come back with an invite link.',
    leaveNoAdmin: 'The group will then have no admin: nobody but you can invite people or remove players. Make someone an admin first.',
    leaveYes: 'Leave', left: 'You left “{name}”.',
  },

  addPlayer: {
    title: 'Add player', name: 'Name', namePh: 'e.g. Max', create: 'Add player',
    noAccount: 'No account needed',
    noAccountText: 'The player gets their own profile with stats and decks. If they sign up later, give them the code from their profile. With it they take over everything, including the full history.',
    created: '{name} has been added.',
  },

  profile: {
    since: '{group} · member since {date}',
    stats: { games: 'Games', wins: 'Wins', points: 'Points', place: 'Avg place' },
    guestTitle: '{name} has no account yet',
    guestText: 'All games are still collected here. As soon as {name} signs up and enters this code, the profile and history belong to them.',
    decks: 'Decks', decksSoon: 'Decks with commander search arrive in stage 2.',
    settings: 'Settings', language: 'Language', look: 'Appearance', manageGroups: 'Manage playgroups',
    logout: 'Sign out', rename: 'Change name', save: 'Save', saved: 'Saved.',
    makeAdmin: 'Make admin', removeAdmin: 'Remove admin rights', roleChanged: 'Role changed.',
    notFound: 'This profile does not exist or is not visible to you.',
    looks: { nacht: 'Night', arktis: 'Arctic', lachs: 'Salmon' },
  },

  avatar: {
    title: 'Profile picture', take: 'Take photo', gallery: 'Choose from gallery', remove: 'Remove picture',
    hint: 'The picture is cropped square and stored small. Without a picture, initials are shown.',
    forWhom: 'for {name}', change: 'Change profile picture of {name}', view: 'View profile picture of {name} larger', alt: 'Profile picture of {name}', saved: 'Profile picture saved.', removed: 'Profile picture removed.',
    tooBig: 'The picture could not be read.',
  },

  decks: {
    add: 'Add commander', addFor: 'for {name}', search: 'Search commander', searchPh: 'Type a name, e.g. Atraxa',
    searchPartner: 'Search partner', noResults: 'No commander found.', searching: 'Searching …', searchError: 'Scryfall is not reachable right now. Please try again shortly.',
    typeMore: 'Type at least two letters.', change: 'Choose another', partnerTag: 'Partner',
    addPartner: 'Add partner', partnerHint: { partner: 'Has “Partner”: you can add a second commander with Partner.', with: 'Belongs together with {name}.', friends: 'Has “Friends forever”.', background: 'Can choose a Background.', doctor: 'Can add a Doctor’s companion.', companion: 'Can add a Doctor.' },
    removePartner: 'Remove partner', bracket: 'Bracket', bracketHint: 'How strong is the deck? 1 = Exhibition, 5 = cEDH.',
    link: 'Link to decklist', linkPh: 'moxfield.com/decks/…', linkHint: 'Optional. Moxfield and Archidekt are recognised.', linkBad: 'That does not look like a link.',
    save: 'Save deck', saved: 'Deck saved.', none: 'No deck yet.', noneOther: '{name} has no deck yet.',
    games: 'Games', wins: 'Wins', winrate: 'Win rate', place: 'Avg place', noGames: 'No games yet', list: 'Decklist',
    open: 'Open', editLink: 'Change link', addLink: 'Add link', noLink: 'No link to a decklist yet.',
    // P3 game-start intro: deck motto
    motto: { show: '“{text}”', add: 'Add motto', edit: 'Change motto', label: 'Motto',
      hint: 'Shown in the game-start intro. Empty = automatic line from the decklist.', count: '{n}/{max}', tooLong: 'At most {max} characters.' },
    changeBracket: 'Change bracket', remove: 'Remove deck', removed: 'Deck removed.', archived: 'Deck archived because it already appears in games.',
    removeConfirm: 'Really remove?', removeYes: 'Yes, remove', by: 'by {name}', notFound: 'This deck does not exist or is not visible to you.',
    art: 'Art: {artist} · Scryfall',
  },

  settings: {
    account: 'Account', accountSub: 'Password, email, delete account', about: 'About the app',
    legal: 'Legal & credits', legalSub: 'Fan content notice, imprint, licenses', privacy: 'Privacy', version: 'Version',
  },

  // Access (P9b): invitation, sign-up with code, administration
  access: {
    joinTitle: 'Invitation', enterTitle: 'Join a group', enterSub: 'Enter the code or link you got from your group.',
    codeLabel: 'Code or link', next: 'Continue',
    invited: 'You were invited to the group “{name}”', invitedNoName: 'You were invited to a group',
    invitedSub: 'Create an account or log in to join.',
    invalid: 'We don’t know this link (anymore). Please ask your group for a new one.',
    full: 'All places are taken at the moment.', fullSub: 'If you already have an account, you can still join.',
    adminTitle: 'Administration', adminSub: 'Account cap, create groups',
    accountsTitle: 'Accounts', accounts: '{n} of {max} accounts', unconfirmed: '{n} of them not confirmed yet',
    locked: 'New sign-ups are closed.',
    capLabel: 'Maximum number of accounts', capHint: '1 to 1000. Existing accounts stay.',
    capSave: 'Save', capSaved: 'Cap saved.',
    groupsTitle: 'Groups', createGroup: 'Create group', groupsHint: 'Invite links are on each group’s page.',
    allGroups: 'All groups', noAdmin: 'no admin', enter: 'Enter', entered: 'You are now in “{name}”.', allNone: 'No groups yet.',
  },

  account: {
    title: 'Account', signedInAs: 'Signed in as {email}',
    pwTitle: 'Change password', pwNew: 'New password', pwRepeat: 'Repeat new password', pwSave: 'Change password',
    pwDone: 'Password changed.', pwMismatch: 'The two passwords do not match.', pwSame: 'The new password must differ from the old one.',
    emailTitle: 'Change email', emailNew: 'New email address', emailSave: 'Send confirmation links',
    emailHint: 'We send a confirmation link to your old and to your new address. The new address applies once you have opened both links.',
    emailSent: 'Links are on their way. Please confirm in both inboxes.',
    emailBad: 'That does not look like an email address.', emailSame: 'That is already your address.',
    dangerTitle: 'Delete account', dangerSub: 'Permanent. Cannot be undone.', delete: 'Delete account',
    deleteTitle: 'Really delete your account?',
    deleteGone: 'Gone: your account, your profile and picture, and your decks that never appeared in a game.',
    deleteKept: 'Kept for your groups: shared games and statistics. You will appear there as “Ehemaliges Mitglied” (former member); played decks stay there, archived.',
    deleteSolo: 'Playgroups where nobody else has an account are deleted together with their games. If you are the last admin, the longest-standing member becomes admin.',
    deleteType: 'Type {word} to confirm', deleteYes: 'Delete permanently', deleted: 'Your account has been deleted.',
  },

  legal: {
    title: 'Legal & credits', pending: 'Details to follow',
    fanTitle: 'Fan content',
    fan: 'Tracking the Gathering is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.',
    fanLink: 'Read the Fan Content Policy',
    creditsTitle: 'Credits',
    scryfall: 'Card data and card images', icons: 'Icons', iconsLic: 'Phosphor Icons · MIT license',
    fonts: 'Fonts', fontsLic: 'Bricolage Grotesque, Geist, Unbounded · SIL Open Font License 1.1 · self-hosted',
    operator: 'Tracking the Gathering is a private, non-commercial hobby project for a fixed circle of friends. For contact and requests about your data, reach out via your group admin.',
    imprintTitle: 'Imprint', privacyLink: 'Privacy policy', version: 'App version {v}',
    membersOnly: 'Signed-in members can see the full provider details.',
  },

  privacy: {
    title: 'Privacy', updated: 'As of November 2026',
    intro: 'This page explains which data Tracking the Gathering processes, where it is stored and which rights you have.',
    controllerTitle: 'Controller',
    sections: [
      { h: 'What is stored', p: [
        'Account: email address, password (only as a hash, never in plain text), display name, language, appearance and optionally a profile picture.',
        'Group data: playgroups, members (including players without an account), decks, games, game events and ratings. Only members of the same playgroup can see this data.',
        'The sole purpose is running the app for you and your group (Art. 6(1)(b) GDPR).'] },
      { h: 'Supabase (servers in Frankfurt, EU)', p: [
        'Sign-in, database and image storage run at Supabase in the Frankfurt am Main region (EU). Supabase processes the data on our behalf.'] },
      { h: 'Email delivery: Brevo (EU)', p: [
        'When you request a new password, Supabase sends the email with the link through the email service Brevo (Sendinblue SAS, Paris, France). Brevo receives your email address and the content of that email and processes them on our behalf. The app sends no other emails, such as advertising.'] },
      { h: 'Commander Spellbook (bracket check)', p: [
        'When you run the bracket check for a deck, our server at Supabase sends the card list of the deck to Commander Spellbook (commanderspellbook.com) to find combos and game changers. Only card names are sent, no account, group or device data and not your IP address.'] },
      { h: 'Scryfall (USA)', p: [
        'Card images and the commander search come directly from Scryfall (scryfall.com). Your device sends your IP address and the search term to Scryfall in the USA. No account or group data goes to Scryfall.'] },
      { h: 'GitHub Pages and esm.sh (delivering the app)', p: [
        'The app files are hosted on GitHub Pages (GitHub Inc., USA). When you open the app, GitHub processes technically necessary data such as IP address and time.',
        'The sign-in library (supabase-js) is loaded from esm.sh at startup; this also transmits your IP address.',
        'Fonts are part of the app itself; there are no requests to Google Fonts.'] },
      { h: 'No trackers', p: [
        'No analytics, no ads, no third-party cookies. In your browser the app only stores what it needs to work: your sign-in, language, look, selected playgroup, game events not yet sent and the app files for offline use. For a fast start it also keeps the most recently loaded group data, profile pictures and computed statistics (e.g. badges) of your account on this device; signing out deletes them.'] },
      { h: 'Retention and deletion', p: [
        'Data is kept as long as your account exists. Under Settings → Account you can delete your account yourself at any time. Your account, profile, picture and unplayed decks are then gone. Shared games remain for the group; you appear there as “Ehemaliges Mitglied” (former member) without name or picture, and played decks stay there archived. Playgroups where nobody else has an account are deleted together with their games and photos.'] },
      { h: 'Your rights', p: [
        'You have the right of access, rectification, erasure, restriction of processing, data portability and objection. You may also lodge a complaint with a data protection supervisory authority. For requests, contact the controller named above.'] },
    ],
  },

  common: { back: 'Back', close: 'Close', cancel: 'Cancel', loading: 'Loading …', error: 'Something went wrong.', reload: 'Reload',
    stale: 'Not updated – as of {time}', // P12
    staleDate: 'Not updated – as of {date}, {time}' }, // P6: not from today

  setup, life, dice, attack, ko, intro, // intro: P3 Spielstart-Intro
  decklist, live, table, // seam P3 (wave ttg-live-feinschliff-decks)
  tournament, // T2 tournament mode (wave ttg-turnier)
};

// Namensräume Etappe 4/5 (Naht P13): je Paket eine eigene Datei, oben im Objekt nach `soon` eingebunden (Imports sind gehoben).
import result from './en-result.js';
import history from './en-history.js';
import board from './en-board.js';
import recap from './en-recap.js';
import stats from './en-stats.js';
import badges from './en-badges.js';
import guide from './en-guide.js';
