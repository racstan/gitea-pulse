<!-- Copied from C:/Programming/design-md/designs/product/nertiakit/DESIGN.md (github.com/racstan/design-md, commit d323559) for the gitea-pulse dashboard. gitea-pulse takes its colours, type, spacing, components and interaction; the stack notes inside do not apply (the dashboard is plain HTML, CSS and JavaScript served by the CLI). -->

---
# Design tokens (format: google-labs-code/design.md). House defaults: muted greys, one accent,
# semantic colours, an AI colour. Replace the colours with this project's palette; keep the rules below.
# In a shadcn/Tailwind app these map 1:1 to the CSS variables in resources/css/app.css
# (--background, --foreground, --primary, --muted-foreground, --border, --destructive, --ai ...).
name: "NertiaKit"  # FILL: the product name
colors:
  light:
    background: "#FAFAF9"
    surface: "#FFFFFF"
    surface-2: "#F2F2F0"
    border: "#E2E2DF"
    border-strong: "#C4C4C0"
    text: "#111111"
    text-muted: "#52524E"
    primary: "#1D4ED8"
    on-primary: "#FFFFFF"
    ai: "#2563EB"
    success: "#15803D"
    warning: "#B45309"
    danger: "#B91C1C"
  dark:
    background: "#0B0B0C"
    surface: "#141416"
    surface-2: "#1C1C1F"
    border: "#2A2A2E"
    border-strong: "#3F3F45"
    text: "#F2F2F0"
    text-muted: "#A8A8A3"
    primary: "#60A5FA"
    on-primary: "#0B0B0C"
    ai: "#93C5FD"
    success: "#4ADE80"
    warning: "#FBBF24"
    danger: "#F87171"
typography:
  font-sans: "Figtree, system-ui, -apple-system, 'Segoe UI', sans-serif"
  font-mono: "'JetBrains Mono', ui-monospace, Consolas, monospace"
  sizes: { xs: 12px, sm: 14px, base: 16px, lg: 20px, xl: 24px, 2xl: 32px }
  line-height: { tight: 1.25, body: 1.5 }
  weights: { regular: 400, medium: 500, semibold: 600 }
spacing: { 1: 4px, 2: 8px, 3: 12px, 4: 16px, 5: 24px, 6: 32px, 7: 48px }
rounded: { sm: 6px, md: 10px, lg: 12px, full: 9999px }
layout:
  mobile-breakpoint: 768px
  header-height: 56px
  sidebar: { expanded: 224px, mobile: 288px, icon-rail: 48px }
  ai-panel: 380px
  touch-target: 44px
motion:
  duration: { fast: 150ms, base: 200ms }
  easing: "cubic-bezier(0.2, 0.7, 0.2, 1)"
---

# Design

**User interface and experience come first.** When a choice is between less work and a better experience, the experience wins, and a feature isn't done while it feels rough. Every screen is designed in all its states, works by keyboard, touch and screen reader, and is tried by hand before it ships.

Restrained and calm: muted greys, one accent colour, colour used for meaning rather than decoration. Medium density. A well-made tool, not a landing page. Delight goes into the moments that matter (a goal reached, a first success), never into the way of the work.

The house stack for web apps is Laravel + Inertia + React + TypeScript + Tailwind + shadcn/ui (Radix) + lucide icons + sonner toasts. Web apps start from a clone of NertiaKit, which already has this stack and the app shell below (`TASTE.md` § Code). They run on Windows and Linux with `dev.ps1` / `dev.sh` for development, and in Docker for handing over to the team (`TASTE.md` § Product). Use shadcn primitives as they are before building your own, and never a clickable `div` where a button or link belongs. The patterns below come from Bindery, ForgedEdge, rachitgo and winorater, and apply to any stack.

## Colour and themes

- Three choices: Light, Dark, System. The switcher is an icon button at the right of the header that opens a menu with a check mark on the current choice.
- The theme class is set on `<html>` by a tiny inline script before first paint, so there is no flash. Two `theme-color` meta tags, one per scheme.
- The choice is saved per user on the server, with a local copy so it applies instantly. Saving is optimistic: if the server refuses, switch back and toast "Couldn't save your theme. Try again." Guests keep it locally only.
- Turn off transitions while the theme changes, so the page doesn't shimmer.
- Every colour is a token. Components never use raw hex. Every text colour passes WCAG AA on its surface (4.5:1 text, 3:1 meaningful icons and borders); keep a separate text-strength variant when a colour is too light for text.
- State is never shown by colour alone: pair it with an icon, a word or a change of weight.
- The `ai` colour marks anything the AI made or suggested (`text-ai`, `bg-ai/5 border-ai/20`), so the user can always tell AI from their own work.

## App shell

One authenticated layout and one guest layout, kept as persistent layouts so the shell doesn't re-mount on navigation.

- **Sidebar** (left): collapses to an icon rail; Ctrl/⌘+B toggles it; the state is remembered. Below 768px it becomes a sheet that closes when a link is clicked. Nav is grouped under small labels ("Workspace", "Account"); the user menu (name, settings, sign out) sits in the sidebar footer. Badges show unread counts. The app's logo and name sit at the top and hide in rail mode.
- **Header** (56px, bottom border): left has the sidebar trigger, a divider and breadcrumbs (on phones, only the last one or two, truncated with the full name in `title`). Right has search / "Jump to… ⌘K", notifications, the AI panel toggle and the theme switcher.
- **Content:** full viewport height (`h-dvh`) with its own scroll area that returns to the top on navigation. `<main id="main-content" tabindex="-1">` with a "Skip to content" link before the shell. Each page sets its own max width; reading pages stay narrow.
- **Page header:** every page starts with the same component: an h1, an optional icon, a one-line description (max ~42rem), and actions on the right that stack below on phones.
- **Page title:** "Page · App".
- **Errors:** an error boundary around each page and around side panels, so one crash doesn't blank the app.

## Guest pages

Split screen: the form column (max ~24rem) with a title and one line of description; a picture or quiet video panel from large screens up (with a pause control, and paused under reduced motion). Auth pages: sign in, sign up, forgot password, reset password, verify email, confirm password; passkeys where the stack allows.

## Accounts and roles

- **User and admin share one app shell.** Admin pages are an "Admin" group in the sidebar behind a divider, visible only to admins; admins can still use the user side.
- Routes are split by who can reach them: public, auth, user, admin. Admin routes sit under `/admin` and need the admin role. `/dashboard` sends each role to its own home.
- A user who reaches a page they can't use sees a branded error page (403, 404, 429, 500, 503) in plain words with a way back. An expired session sends them back with "Your session expired. Please try again."
- **Admin areas** are one sidebar entry each (People, AI, Billing, Feedback, Support, Legal, System…), with the area's pages as tabs and a one-line description under each tab. Typical pages: users (search, filters, detail, change role, suspend), roles, plans, AI providers and keys, prompts, AI usage per user, errors, storage, settings.
- **Impersonation:** a banner across the top of the shell says whose account you are in and who you really are, with a "Leave" button. Sensitive actions (password, keys, billing, deleting) are blocked while impersonating.
- **Settings:** tabs driven by the URL (Profile, Security, Appearance, Notifications, AI, Billing, Privacy & legal, Help), scrolling sideways on phones. Help holds the FAQ, Contact support, Send feedback and What's new (`PRODUCT.md` § Help and support).
- **Workspaces** (`PRODUCT.md` § Accounts, workspaces and teams): a switcher at the top of the sidebar shows the current workspace and lists the others, with "Create workspace". The workspace is part of the URL, so links open in the right one. Workspace settings are their own tabs (General, Members, Billing, API & webhooks, Audit log), separate from the user's own settings, and each tab is shown only to the roles that may use it.
- **Members:** a table of people (name, email, role, last active) with an "Invite people" button that opens a dialog (emails, role, and a copyable invite link). Pending invites are listed with "Withdraw". Changing a role or removing someone asks once, naming the person.
- **Billing** (owners only): the plan and its limits as progress bars, next charge, invoices, "Change plan" and "Cancel plan". A failed payment shows a banner across the shell for owners with "Update payment".
- **Deleting an account or workspace:** a dialog that names what will be deleted and asks for the password (or the workspace name typed out). Afterwards the user is signed out with a screen that says "Your account will be deleted on 16 Dec 2026. Sign in before then to restore it." Signing in during the 30 days shows "Restore my account" first.
- **Admin → Insights:** the product numbers from `PRODUCT.md` § Product usage analytics as simple charts (line charts over time, cohort table for retention), with a date range and a comparison with the period before.
- A short welcome tour points at real parts of the screen and can be skipped. It comes after the terms (see Terms and consent).

## Terms and consent

The rules behind this are in `SECURITY.md` § Terms of use. Here is how it looks.

**First use**
- Public pages, the landing page and a demo need no acceptance. The terms are asked for at the first real use: signing up, or the first launch of a desktop app. That happens before anything is saved, sent to an AI provider or charged.
- On sign-up: an unticked checkbox "I agree to the Terms and the Privacy Policy", both links right next to it and opening in a new tab, and the main button disabled until it is ticked. An age line ("I'm of legal age where I live") sits beside it, ticked separately.
- Optional consents come right after, each its own switch, all off, each with one line saying what it allows: "Product news by email", "Keep my AI chats for 30 days so support can look into problems". There is never a choice to let the AI train on their data, because it never does. "Continue" works with all of them off.
- Desktop and local apps: a first-launch screen with a short plain summary, the full text one click away, and "Agree and start" / "Quit".

**When the terms change**
- **Before the date** (30 days by default): a quiet banner at the top of the shell: "Our terms change on 1 March. See what's changing." It can be dismissed, and comes back once a week until the date. The team's email setup sends the same notice (`PRODUCT.md` § Notifications).
- **On the date**, at the next visit: a dialog that can't be dismissed without choosing. Title "We've updated our terms". Three to five plain bullets on what changed and why, links to the full new text and to a side-by-side comparison with the version they accepted. An unticked "I've read and agree" checkbox, then "Agree and continue". The other way out is a quiet link: "Don't agree? Export your data or close your account", which still lets them export.
- **A small fix** (typo, address): a toast or banner only, no dialog.
- The same flow applies to the privacy policy and to any separate AI terms.

**Afterwards**
- Settings → Privacy & legal shows the versions accepted and when, every old version, each optional consent as a switch the user can turn off at any time, and the export and delete buttons.
- Cookie choice (only if non-essential cookies exist): a small bar with "Accept all", "Reject all" and "Choose", the first two equal in size and weight. The choice can be changed from the footer link "Cookie settings".
- No tricks: no pre-ticked boxes, no "No, I don't care about privacy" style buttons, no hiding the reject choice, no repeated asking after a no.
- **Admin side:** Admin → Legal publishes a new version: the text, the effective date, the plain summary, and whether it is material (needs re-acceptance) or minor (notice only). It shows how many users have accepted each version.

## AI in the interface

- **Where it lives:** a chat panel on the right (380px) that can be pinned (pushes the content) or floating (an overlay with a focus trap; Esc closes). It has its own toggle in the header and a keyboard shortcut. Pages can tell the panel what they are about, and offer quick prompts for that page. AI may also work inline where the user is writing.
- **The conversation:** replies stream in. While waiting, show "Thinking…" and, while tools run, "Working…". A Stop button (Esc) is always there while it runs; a stopped reply says "Stopped". Each message has Copy, Retry (after an error), Regenerate and Edit, shown on hover and on focus. Replies render Markdown, with a copy button on code blocks. The message list is `aria-live="polite"`.
- **The AI proposes; the user decides.** Changes the AI wants to make to the user's data appear as a proposal (old text struck through, new text beside it) with Accept and Reject, and an Undo toast (about 10 seconds) after accepting. Nothing is changed silently.
- **Errors in plain words:** "The AI couldn't reply. Try again." with a Try again button and `role="alert"`. Busy: "Wait for the reply to finish first." The rest of the app keeps working when AI is down.
- **The user stays in control:** AI can be switched off for the whole account or per feature. Users can bring their own key ("Your own AI key"); keys are never shown again after saving.
- **Admin side:** the admin picks the provider and model for each job, manages provider keys, and sees usage per user.
- **Usage:** a page with daily, weekly and monthly use as progress bars (or "Unlimited"), and use by feature, built on the telemetry in `PRODUCT.md` § AI usage telemetry.
- **Feedback on every AI output:** thumbs up and down under each reply, suggestion or generated item (shown on hover and focus on desktop, always on touch), the selected one filled; after a thumbs down, a small popover with reason chips and a text box that can be ignored. Rules in `PRODUCT.md` § Feedback.
- **Honest failure:** never fake an answer (no canned "offline" replies). Say it failed, offer Try again, and a way to reach a person.
- **Modes:** the admin's AI page shows which mode is on (Normal, OpenCode, Pi; `AGENTS.md`) as a badge, so a test mode is never mistaken for the real one.

## Feedback and dialogs

- **Toasts** (sonner, with close button): short, past tense for things that finished ("Copied.", "Saved."), "Couldn't X. Try again." for failures. Server flash messages (success, error, warning, undo) become toasts automatically. An undo toast carries an "Undo" action.
- **Inline messages** for problems the user fixes next to the field; the error sits under the field.
- **Confirm before destroying:** a shared confirm dialog, focus starts on Cancel, the confirm button is red and names the action ("Delete book"). An async confirm stays open until it finishes. Change the screen only after the server agrees, or roll back.
- **Every view has all its states designed:** empty (an icon, a title, one line on what to do, one action), loading (skeletons shaped like the content), failed to load (what happened, Try again), and very long content.
- **Forms:** autosave where it makes sense, with a quiet "Saving… / Saved" indicator; warn before leaving with unsaved changes. Password fields can be shown.
- **Tables and lists:** a search box (debounced) and filters that live in the URL, so a filtered view can be shared and survives a refresh; simple Previous / Next pagination.
- **Realtime:** notifications and long-running jobs update live through the user's private channel; a bell in the header shows unread items. In-app and system notifications follow `PRODUCT.md` § Notifications.
- **Times** show in the user's own time zone, relative when recent, exact on hover (`PRODUCT.md` § Time).

## Details that make it feel good

Patterns from rachitgo and winorater that every project uses where they fit.

**Never lose work**
- Work in progress survives a refresh: an AI reply or job that is running reappears with what it has so far and carries on live; one that finished while the user was away is simply there (`PRODUCT.md` § Background work). Never a blank page or a lost reply.
- Autosave as the user types (text debounced about 400 ms, choices saved at once) into a draft that later server updates never overwrite. Leaving the screen or closing the app saves what is pending.
- Reversible actions (archive, hide, move) happen at once with an "Undo" bar (about 5 seconds, announced to screen readers) instead of a confirm dialog. Only what can't be undone asks first.
- Archive before delete: archived items move to a collapsed "Archived · N" section, with an "Unarchive" banner when one is opened.
- Version history with word-level differences, Restore, and "start a new copy from here" for anything the user writes.

**Remember where they were**
- Reopen each place in the view the user last used (the tab, the branch, the filter), and keep the list's scroll position when they come back from a detail.
- Back goes back through what they looked at, not only between pages; Back and Escape close overlays.
- State worth sharing lives in the URL, so a copied link opens the same view.
- Settings open on the part that belongs to where they were opened from, with one line saying where the rest is.

**Fast, and feels fast**
- Change the screen at once and confirm with the server in the background; roll back with a plain toast if it fails.
- Load each page's code when it's needed, split big content into chunks, and load search indexes only when search opens.
- Skeletons shaped like the content, never a spinner in the middle of an empty page.
- Animations pause when off screen, when the tab is hidden and when the app is in the background.

**Moments**
- A first-run tour of two or three short pages with simple drawn illustrations, then the terms (§ Terms and consent), then straight into the work.
- A celebration for a real win (a goal reached, a first book exported): a short one-off animation (under 2 s, nothing to click away), and only the message under reduced motion. Never for routine actions.
- Haptics on phones for meaningful moments only (see § Android apps).
- Playful extras (tilt, drag, ambient backgrounds, physics) are optional, run only on a fine pointer without reduced motion, and are replaced by plain content on phones.
- Theme changes cross-fade with the View Transitions API, skipped under reduced motion.

**Robust**
- Every read and write of browser storage is wrapped so blocked storage only loses the memory, never breaks the page.
- Errors show the cause in the user's words, a Try again button and a way to reach a person (Help).
- A lost connection shows a quiet "Reconnecting…" bar instead of errors everywhere; work typed meanwhile is kept and sent when it's back.
- Smooth: no layout jumps, no frozen screen while waiting on the server, and nothing slow done in the request (`TASTE.md` § Product).

## Keyboard

- Ctrl/⌘+K (and `/`) opens a command palette: go to any page, run any action, and search the user's own content (full text, the index loaded when the palette opens). Pages add their own commands. An empty search says so. Closing returns focus to where it was. `?` lists every shortcut in a dialog.
- Single-key shortcuts (G then a letter to go somewhere, or one letter per area) may be added, but can be switched off in the palette and in the shortcuts dialog (WCAG 2.1.4); Ctrl/⌘+K always works. Space, the arrow keys and Tab keep their usual jobs.
- Shortcut labels match the platform (⌘ on Mac, Ctrl elsewhere). Shortcuts are ignored while typing in a field.
- Everything works by keyboard alone, with a visible `:focus-visible` ring.

## Phones and touch

- Mobile below 768px. Sidebar and AI panel become sheets; edge swipes may open them.
- Touch targets at least 44px; respect safe areas on notched phones.
- Actions shown on hover also show on focus and on touch screens (`touch` / `can-hover` variants or `@media (hover: none)`).
- 16px side gutter, no sideways scrolling.

## Type, icons and motion

- Figtree for the interface, falling back to the system font; JetBrains Mono for code. Hierarchy comes from size and weight first, colour last.
- Spacing only from the scale. Rounded cards (`lg`) with a 1px border; shadows soft and rare.
- lucide icons, one stroke weight. No emoji in the interface: they look different on every system. Icon-only buttons have an accessible name.
- Motion is short (150 to 200 ms), ease-out, and animates only `transform` and `opacity`: a thin progress bar on navigation, a quick fade between pages. Every animation has a `prefers-reduced-motion` version without movement.
- Lint for accessibility (`eslint-plugin-jsx-a11y`).

## Android apps

From winorater. Android apps follow Material 3 and the platform, not the web tokens above; the rules on states, words, AI, feedback, help, terms and access still apply.

**Stack:** Kotlin, Jetpack Compose with Material 3, one activity, Navigation 3, Hilt, Room (with KSP), WorkManager for anything scheduled. MVVM: each ViewModel exposes one `StateFlow` of UI state, and screens are stateless composables that take ids and callbacks. Every version lives in `gradle/libs.versions.toml`; Compose comes from the BOM. Logic that a web version could share goes in Kotlin Multiplatform modules from the start, and pure logic (trees, scheduling, gestures) lives in plain Kotlin with unit tests. All text lives in string resources with numbered placeholders and plurals. The version number comes from git.

**Look**
- The app's own palette, built from one tone table per palette so every palette has the same colour roles. Settings → Display offers several palettes, including a Plain one (pure white, or pure black for OLED), and System / Light / Dark. Wallpaper (dynamic) colour is offered but off by default.
- One colour is kept for wins only (gold in winorater: completed rings, "Goal reached"). Red is for errors and deleting, never for a hard-but-fine outcome.
- Decluttered and spacious: 24dp screen edges, about 40dp between sections, small uppercase section labels, space instead of lines and borders. Content capped at about 720dp and centred on tablets and Chromebooks; cards two to a row from about 560dp.
- Edge-to-edge, with system bar insets handled on every screen. Icons are vector drawables. Fonts are bundled.

**Motion** (all specs from one motion object in the design system, matching Material 3 Expressive; no one-off durations)
- Shared elements from a list item into its detail, predictive back (the previous screen peeks while the back gesture is held), `AnimatedContent` for state changes, `animateItem()` in lists, a staggered rise-in when a screen first appears.
- An optional ambient background (slow light patches), capped at 30 fps, stopped when the app is in the background, and checked so text contrast only goes up.
- When the system's animations are off, decorative motion stops: illustrations appear fully drawn, celebrations show only their message.
- A debug-only Motion showcase screen holds every animated component, for tuning them in one place.

**Touch and haptics**
- Touch targets at least 48dp. Swipes always have buttons that do the same (and keys on a keyboard), and an Undo.
- Haptics with one meaning each: a light tick for choosing a status or a tab, a firmer confirm for creating or completing, a reject for a failure or dead end, small ticks on slider steps, on/off for switches. Never two for one action.

**Privacy on the phone**
- Optional app lock with the phone's fingerprint, face or screen lock (no separate PIN), after 30 seconds in the background; the lock screen covers the app without losing its state.
- Optional "Hide content": no screenshots and a blank preview in recent apps.
- The database is encrypted by default (SQLCipher). Android's cloud backup is off; backups are an encrypted file the user saves where they choose, with a password.
- Only the modules that need the network declare it. Notifications show nothing private on the lock screen.

**Access**
- Screen titles and section labels are headings; anything shown by colour alone has a description; screens stay usable at 200% font size, with must-see buttons (like "Agree and continue") kept outside the scrolling part.

## Native desktop apps

For Qt/KDE, GTK, WinUI and similar apps, use the platform's own theme, components and spacing (Kirigami and Breeze on KDE) instead of the tokens and shell above. The rules on states, words, AI, keyboard, motion and access still apply.

## This project

<!-- FILL: what is different here: its palette and fonts (e.g. Bindery's paper and gilt with a serif for headings), extra themes (e.g. a sepia reader theme), domain colours (e.g. profit/loss), a bottom nav on phones, or "no admin side". Delete if nothing. -->

NertiaKit itself: `resources/css/app.css` still uses shadcn's zinc palette (HSL variables, near-black primary, `--radius: 0.75rem`), not the house colours in the tokens above, and has no `--ai` colour yet. Until that changes, the CSS is what the app shows; a product sets its own palette there and in the tokens.
