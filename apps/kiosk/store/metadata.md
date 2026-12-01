<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Hubs Network — App Store & Google Play listing

The mobile app made from `apps/kiosk`, the community edition of Holons, served
at hubs.network. Every claim below is something the kiosk does today (checked
against `apps/kiosk/src` and `apps/kiosk/README.md`). Character counts are
given next to each limited field.

---

## App Store

### App name (≤ 30)

Hubs Network

(12 characters.) Alternative if the name is taken: `Hubs Network: Community Hub` (27).

### Subtitle (≤ 30)

Your community, organised

(25.) Alternative: `Tasks, calendar & sharing` (25).

### Promotional text (≤ 170, editable without review)

One shared board for your hub: a to-do wall of sticky notes, the calendar, needs and offers, a library of things, the pantry shelf and who owes whom.

(149.)

### Description (≤ 4000)

Hubs Network is a shared board for a community: a co-housing, an ecovillage, a makerspace, a food co-op, a neighbourhood group. Everyone sees the same life of the hub, on a phone, a tablet or a screen by the door, and anyone who signs in can pitch in.

A TO-DO WALL EVERYONE CAN READ
Every task is a sticky note. Tap one to see everything about it, join in, appreciate it with a heart, and mark it done. Sort by most loved, newest or by hand. Switch to a list, or to a graph that shows which tasks wait on which.

YOUR OWN DECK
Not sure where to start? Open Choose and the open tasks come one card at a time: swipe right for "I'm in", up to appreciate, left to skip. Everyone gets their own deck, in their own order.

THE HUB'S CALENDAR
Dinners, workdays, assemblies and recurring events, by day, week, month or year. Drag what has no date yet onto a day. Subscribe to the hub's calendar from any calendar app with its iCal feed.

NEEDS AND OFFERS
Ask for what you need and offer what you have: goods, skills, hours. Surplus on the hub's shelf can be offered automatically, and needs and offers reach the hubs you are linked with.

A LIBRARY OF THINGS
Drills, tents, a projector, the guest room. See what is in, who has what out and until when, and book it for the days you need it.

THE SHELF
Keep track of the pantry and the workshop: how much is left, what is running low, and what to restock. One tap records what came in or went out.

WHO OWES WHOM
Shared costs and hours are kept as mutual credit. See your own balance and everyone's, with the fewest transfers that square it, add an expense, and mark a debt paid. A flow chart shows where money and time came from and where they went.

ROLES, LISTS AND SHIFTS
Who holds which role. The shopping list, the assembly agenda and any checklist. The community shift rota, with who is on when.

HUBS THAT WORK TOGETHER
Link your hub with partner hubs and choose, lens by lens, what you receive from them and what you share. Their tasks, things and offers fold into your board, each marked with where it came from.

SPEAK TO IT
Hold the microphone and ask, or dictate a new task. Changes the voice assistant proposes wait in a review drawer until you apply them.

OPEN AND YOURS
Sign in with Telegram, a Nostr key or an Ethereum wallet. Every change is signed and published as open Nostr events, so your hub's data is not locked in one app. Free software under the AGPL.

Also: English, Italiano, Español · light and dark themes that follow sunset · works offline once loaded.

Hubs Network. Your community, organised together.

### Keywords (≤ 100 bytes, comma-separated, no spaces)

community,cohousing,ecovillage,coop,tasks,sharing,library,neighbours,volunteer,shifts,nostr,commons

(99 bytes.)

### What's New (1.0)

The first release of Hubs Network: your hub's tasks, calendar, needs and offers, library of things, shelf and balances, on your phone.

### URLs

- Marketing URL: https://hubs.network
- Support URL: TODO (for example https://hubs.network/support or a contact email page; Apple requires a working page)
- Privacy Policy URL: TODO (required; for example https://hubs.network/privacy; must describe the data below)

### Category

Primary: Productivity · Secondary: Social Networking (alternative: Lifestyle)

### Age rating notes

Expected 12+ in the current questionnaire, driven by user-generated content (TODO: confirm when filling it in):

- Unrestricted web access: No (TODO confirm: the app opens external links, such as a hub's dashboard, OpenCollective, or Telegram, in the system browser).
- User-generated content: Yes. Members post tasks, events, offers, needs and free text visible to their hub and to linked hubs. The app has the safeguards Apple asks for: report a card, block a person, filtering, and a published contact (see the Review notes for where each one lives).
- No violence, gambling, medical or mature themes.
- Messaging: tasks have a chat (`TaskChat`). TODO confirm that it counts as user-to-user communication in the questionnaire.

### App Privacy (nutrition label) — to declare

TODO: review with whoever writes the privacy policy.

- Identifiers (User ID): the member's public key / Telegram user id (linked to the user, used for app functionality).
- Name: first name and last-name initial shown to the hub (from Telegram or the profile); linked, app functionality.
- Photos: pictures a member chooses to upload (an item, a hub logo), hosted on the hub's media server; linked, app functionality.
- Other user content: tasks, events, offers, expenses (published as Nostr events to public relays; describe this plainly); linked, app functionality.
- Audio: voice input is sent to a speech-to-text service only while the microphone is held, and not kept; spoken replies come from a text-to-speech service. Declared as audio data, not linked to the user.
- Location (coarse): optional. The theme's sunset time and "near me" on the map stay on the device; a place a member puts on the map (an offer, a hub) is published as a map cell. Declared as coarse location, linked, app functionality.
- The same list is in the iOS privacy manifest (`ios/App/App/PrivacyInfo.xcprivacy`); change both together.
- No tracking, no ads.

### Copyright

TODO: confirm the holder and year, e.g. `© 2026 Roberto Valenti` (see LICENSING.md for the commercial operator).

### Review notes (for App Review)

- The app is a client for open community boards. A reviewer can browse a hub without an account: TODO name a real, tidy demo hub (for example a `hubs.network/<label>` that is kept stocked with sample content) and give its address here.
- To try editing: TODO provide a demo login. Options that work without a phone number: "Nostr key" with a demo nsec created for review (paste it on the login card); the app offers no passkey sign-in. Telegram login requires the reviewer's own Telegram account.
- Voice and AI features need the deployment's server keys; if they are not enabled on the review build their buttons are hidden.
- All data shown in the screenshots and videos is fictional (the "Sunfield Commons" demo hub).
- User-generated content safeguards (Guideline 1.2):
  - **Report:** open any card (task, event or library thing) and tap **Report** (flag icon) in the card's tool row. Pick a reason (spam, bullying/hate, sexual content, violence, something illegal, something else), add an optional note, and tap **Send report**. The report goes to the ambassadors (admins) of the hub the card belongs to, and the card disappears from the reporter's screens straight away.
  - **Block:** on any card written by someone else, tap **Block** in the same row; or in the dock's People view, tap a person and choose **Block {name}**. You can also tick "Also block" while reporting. Everything that person posts, and their face on other cards and in task chats, leaves the blocker's screens at once; the blocked person is not told. **Settings → Safety → Blocked people** lists them, with **Unblock**.
  - **Filtering / moderation:** a hub's ambassadors see **Settings → Safety → Reports**, with **Keep it**, **Remove card** and **Remove and unseat author** for each report. Hubs can also hide a linked hub's card from their board.
  - **Contact:** **Contact us / Report a problem** in the account menu and in **Settings → Safety** opens an email to support@holons.io (TODO-confirm the address; the constant `SUPPORT_EMAIL` in `src/lib/moderation.ts`).

---

## Google Play

### App name (≤ 30)

Hubs Network

### Short description (≤ 80)

Your community's shared board: tasks, calendar, needs & offers, things to borrow

(80.)

### Full description (≤ 4000)

Use the App Store description above unchanged; it is plain text and under 4000 characters (Play also renders it as plain text). Keep the section titles in capitals.

### Category and tags

Category: Productivity · Tags (pick up to 5 in Play Console): Community, Task management, Calendar, Social, Sharing economy (TODO: choose from Play's offered tag list).

### Contact details

- Website: https://hubs.network
- Email: support@holons.io (TODO-confirm; must match `SUPPORT_EMAIL` in `src/lib/moderation.ts`)
- Privacy policy: TODO (same URL as the App Store)

### Content rating (IARC questionnaire)

User interaction: users can interact and share user-generated content; no purchases of digital goods; shares location only if the member chooses to place something on the map (TODO confirm). Expected rating: Everyone / PEGI 3 with "Users Interact" descriptor (TODO confirm in the questionnaire).

### Data safety form

Mirror the App Privacy section above. Data is encrypted in transit (TLS to relays); hub records are public Nostr events unless a lens is made private (sealed with NIP-44). TODO: describe deletion (a member can delete their own records; relays may retain copies).

### Graphics

- Hi-res icon 512×512: `brand/play-icon-512.png`
- Feature graphic 1024×500: `screenshots/play-feature-graphic-1024x500.png`
- Phone screenshots 1080×1920: `screenshots/play-phone/*.png`
- Promo video: Play takes a YouTube URL. Upload `video/hubsnetwork-promo-1920x1080.mp4` to YouTube (TODO) and paste the link.

---

## Asset map

| Store slot                              | File                                                           |
| --------------------------------------- | -------------------------------------------------------------- |
| App Store icon 1024 (no alpha)          | `brand/AppIcon-1024.png`                                       |
| iOS dark / tinted icon                  | `brand/AppIcon-dark-1024.png`, `brand/AppIcon-tinted-1024.png` |
| iPhone 6.9" screenshots ×8              | `screenshots/iphone-6.9/`                                      |
| iPad 13" screenshots ×4                 | `screenshots/ipad-13/`                                         |
| App preview (iPhone 6.9", 25 s)         | `video/hubsnetwork-app-preview-886x1920.mp4`                   |
| Promo, vertical (35 s)                  | `video/hubsnetwork-promo-1080x1920.mp4`                        |
| Promo, landscape (35 s, YouTube / Play) | `video/hubsnetwork-promo-1920x1080.mp4`                        |

## Before you submit — checklist

- [ ] Support URL, privacy policy URL, contact email (all TODO above)
- [ ] A demo hub and a demo login for App Review
- [x] UGC safeguards Apple asks for (report, block, filtering, contact) — see Review notes
- [ ] Confirm the support address (`SUPPORT_EMAIL`) is a monitored mailbox, and that someone answers reports quickly (Apple expects action within 24 hours)
- [ ] Age rating and App Privacy / Data safety questionnaires
- [ ] Copyright line
- [ ] The app preview is accepted for the 6.9" slot at 886×1920; for other slots, Apple scales it or asks for its own size
- [ ] Android: upload the landscape promo to YouTube for the Play listing
