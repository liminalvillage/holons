# Holons: App Store and Google Play listing

The mobile app is the dashboard in `apps/web`, the Business edition
(dashboard.holons.io). Every claim below is something that edition does
today. Modules marked _optional_ are off by default in the Business edition,
and an organisation admin switches them on (Admin → Modules).

---

## App Store

### App name (≤ 30)

Holons: Team Coordination

### Subtitle (≤ 30)

Tasks, roles and shared money

### Promotional text (≤ 170, editable without review)

One place for the work your team shares: tasks, the schedule, who holds which role, shared costs and where value flows. Records encrypted by default.

### Description (≤ 4000)

Holons is a workspace for teams that run themselves: co-operatives, studios, community organisations and companies that share the work and share the money.

Everyone sees the same tasks, the same schedule and the same accounts, so nobody has to chase a spreadsheet or ask who is doing what.

TASKS, OWNED
Create tasks and quests with priorities, due dates, categories and the people working on them. Switch between a list, a board and a canvas. Filter by person or category, and see at a glance what is open, unassigned or done. Completing a task credits the people who did it, and others can add their appreciation.

ONE SCHEDULE FOR EVERYONE
Day, week and month views of every meeting and event, with who is coming and where. Drag to reschedule, and import external iCal calendars.

CLEAR ROLES
Define the roles your organisation needs, from facilitator to treasurer, and see who holds each one. Plan who covers a role on each day of the week, and link a checklist to it.

SHARED COSTS, FAIRLY SPLIT
Log an expense, say who it was for, and Holons keeps the balance. A credit matrix shows who owes whom in every currency, and you can record settlements.

VALUE FLOWS
See where your organisation's value comes from, where it goes and how it is shared out: the movement over time, a diagram of who gave what to whom, and everyone's balance. All of it is read from the records you already keep.

STATUS AND RECOGNITION (optional)
Contributions are scored by a value equation your organisation sets. You decide how much a completed task, an initiative or a received appreciation is worth. The share distribution and rankings follow from that.

LISTS AND CHECKLISTS
A shared shopping list the whole team ticks off, plus checklists and meeting agendas, on their own or attached to a task or a role.

STOCK
Keep track of what your organisation keeps, in quantity: the shelf, what needs reordering, and what moved in and out.

LIBRARY (optional)
Share tools, rooms and equipment. Members book them by the day and return them, and every booking shows on the calendar.

OFFERS AND NEEDS (optional)
Put resources on the table and match them to what is needed, inside your organisation and with your partners.

BUILT FOR ORGANISATIONS
• Organisations, teams, departments and circles in one tree
• Member roles and invitations, managed by your admins
• Modules your admins switch on and off
• Federation: link with partner organisations and choose what each side shares, when your admin enables it
• Records are encrypted by default, and members' signing keys stay in your organisation's signer, never on the device
• Sign in with your work account (single sign-on) or an email link

Holons is open source (AGPL-3.0) and built on open protocols, so your data is not locked into one vendor.

### Keywords (≤ 100 bytes, comma-separated, no spaces)

team,tasks,coop,cooperative,roles,expenses,split,schedule,calendar,organization,workspace,shared

### What's New (1.0)

The first release of Holons on iPhone and iPad: tasks, schedule, roles, shared expenses and value flows for your whole team.

### URLs

- Marketing URL: https://holons.io (TODO: confirm the page that describes the app)
- Support URL: TODO: e.g. https://holons.io/support (Apple requires a page with contact details)
- Privacy Policy URL: TODO: e.g. https://holons.io/privacy (required by both stores)

### Category

Primary: Business. Secondary: Productivity.

### Age rating (App Store questionnaire)

Expected rating 4+. Suggested answers (TODO: a human confirms):

- No violence, sexual content, profanity, gambling, horror, drugs, or medical content.
- Unrestricted web access: No (the app shows the organisation's own records).
- User-generated content: Yes. Members write tasks, comments and names that other members of the same organisation see. It is not public. Every card from someone else can be reported and its author blocked, and the organisation's ambassadors (admins) answer reports and can remove the content and its author (see App Review notes).
- Messaging between users: the in-app feedback button opens Telegram outside the app (TODO: confirm it stays in the iOS build).
- Contests, location: none, apart from optional map and place fields.

### App Review notes

- Holons is a workspace for organisations, so most of the app needs a signed-in member of an organisation.
- Sign-in: "Email me a sign-in link" sends a one-time link. TODO: create a review organisation with sample data on the production tenant and a reviewer account, and give Apple the sign-in route that works without a real inbox (for example a reviewer email address whose inbox the team monitors and forwards, or a test single-sign-on account). Never reuse a real member's account.
- Objectionable content (guideline 1.2), all in the app:
  - Report: open any card someone else wrote (a task or event, an item in the Library, an offer or request, an announcement) and tap "Report". Pick a reason (spam, harassment or hate, sexual content, violence, something illegal, something else), add an optional note, and send. The card disappears from the reporter's view at once and a confirmation shows. Your own cards have no Report button.
  - Block: "Block person" sits next to Report on every card and in a member's profile. After a plain confirmation ("You won't see their posts … They won't know"), everything that person wrote, and their face on other cards, leaves the blocker's views immediately. Blocked people are listed under Settings → General → "Blocked people", each with "Unblock". The list is kept in the person's own space, not shared.
  - Acting on reports: Admin → "Reports" lists the open reports of the organisation (reason, note, the card's title with a link, who reported, when), with "Dismiss", "Remove content" and "Remove and block author". Only an ambassador's (admin's) answer counts; for everyone else the buttons are greyed out with the reason. "Show settled reports" shows the history. TODO: commit to a response time (Apple expects reports to be acted on within 24 hours) and name who on the team watches it.
  - Contact: Settings → General → "Contact / Report a problem" opens an email to the support address (TODO: confirm the address in `src/lib/support.ts`, currently support@holons.io).
- Sample data in the screenshots and videos is fictional ("Northwind Commons", invented members). It was captured from a local instance that is not production.
- No in-app purchases. TODO: if Business plans are sold, state how billing works (outside the app, for organisations) and check guideline 3.1.3.
- Encryption: the app uses standard encryption (TLS, NIP-44 record sealing). TODO: answer the export compliance question. It is usually "exempt: standard encryption", but confirm it.

### App Privacy (App Store) and Data safety (Google Play): TODO, a human completes

Collected and linked to the user, for app functionality only: email address (sign-in), name and profile (shown to members), user content (tasks, expenses, roles, lists), identifiers (a public key per member), photos (uploaded only when a member attaches one), coarse location (only when a member places a holon on the map). Collected and not linked: audio, sent to a speech service only while the voice assistant is on, and not kept. Not used for tracking, no ads. Records are encrypted in transit and sealed at rest on the organisation's relay.

The same list is in the iOS privacy manifest (`ios/App/App/PrivacyInfo.xcprivacy`); change both together. The app offers no passkey sign-in (see the passkey note in `src/lib/auth/passkey.ts`).

### Screenshots (store/screenshots)

- iPhone 6.9" (1320×2868): 01-tasks, 02-roles, 03-expenses, 04-between, 05-balances, 06-status, 07-library, 08-shopping
- iPad 13" (2064×2752): 01-calendar, 02-tasks, 03-expenses, 04-movement, 05-status, 06-roles
- App previews (store/video): holons-app-preview-886x1920.mp4 (iPhone, 25 s), holons-ipad-preview-1200x1600.mp4 (iPad, 25 s)

---

## Google Play

### App name (≤ 30)

Holons: Team Coordination

### Short description (≤ 80)

Tasks, schedule, roles and shared costs for teams that run themselves.

### Full description (≤ 4000)

Use the App Store description above unchanged; it has no Apple-specific wording. Two changes for Play: replace "iPhone and iPad" in What's New with "Android", and leave out the keywords field, which Play does not have.

### Category and tags

Category: Business. Tags (choose in Play Console): Productivity, Team collaboration, Task management.

### Graphics (store/screenshots, store/brand)

- App icon 512×512: brand/play-icon-512.png
- Feature graphic 1024×500: screenshots/play-feature-1024x500.png
- Phone screenshots (1080×1920): screenshots/play-phone/01–08
- Promo video: Play takes a YouTube URL. Upload video/holons-promo-1080x1920.mp4 (TODO: the channel and the URL).

### Content rating (IARC questionnaire)

Expected: Everyone / PEGI 3. Same answers as the App Store: user-generated content shared inside an organisation, no public sharing, no purchases.

### Data safety

See App Privacy above. Also state: data is encrypted in transit; members can ask for deletion (TODO: the deletion URL or process, which Play requires); no data is shared with third parties for advertising.

---

## Before you submit: checklist

- [ ] Privacy policy, support and marketing URLs (TODO above)
- [ ] Reviewer account and sign-in route on production, with a fictional review organisation
- [ ] App Privacy and Data safety forms, account-deletion URL (Play)
- [ ] Age and content rating questionnaires
- [ ] Export compliance (encryption)
- [ ] Copyright line: TODO. Rights are held personally by Roberto Valenti and licensed to Rigenerativa SRL (see LICENSING.md); confirm the line and the seller name.
- [ ] Bundle ID / package name, version and build number from the Capacitor project
- [ ] Optional modules (library, offers, scoring) appear in the screenshots switched on; keep the "(optional)" wording in the description
- [ ] "Android" is named in the promo video outro. Remove it if the Play release is not ready.
