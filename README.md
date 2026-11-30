# Antiview

A Chrome extension (Manifest V3) that blocks ads and **completely stops new-tab
popups/popunders** on free anime streaming sites.

## Install (Windows, Chrome or Edge)

1. Download **[Antiview-Setup.cmd](https://github.com/iooioioioi/antiview/releases/latest/download/Antiview-Setup.cmd)**
   and double-click it. (If Windows asks, click **More info → Run anyway**.)
   It puts Antiview in `Documents\Antiview`, sets up automatic updates and
   opens a browser window.
2. In that window press **Ctrl+V** and **Enter** (the extensions page address is
   already copied).
3. Turn on **Developer mode** (top right; in Edge on the left).
4. Click **Load unpacked**, open **Documents**, click **Antiview**, **Select Folder**.

Pin the icon from the puzzle-piece menu. The badge shows how many things were
blocked on the current site. Chrome only allows a true one-click install for
extensions in the Chrome Web Store; steps 2 to 4 are the part it won't let a
script do.

Without the setup file: download the repo zip, unzip it, and do steps 2 to 4
with that folder. Then double-click `update.cmd` once to turn on updates.

## Updating

When GitHub has a newer version, the popup shows an **Update available** card.
Press **Update**: it downloads the new files, copies them over the folder and
restarts the extension. Your settings live in the browser, so nothing is lost.

The very first time, double-click **`update.cmd`** in the extension folder
instead. Besides updating, it sets up the small helper in `updater/` that the
button needs. An extension can't rewrite its own files, so the button asks that
helper, through Chrome/Edge native messaging, to run `update.ps1`. That is the
only thing it will run. It is registered for your Windows user only (no admin),
and only this extension's ID may call it.

## How it works

Three independent layers, so if a site slips past one it still hits the next.

**1 — Network blocking (`rules/adnets.json`)**
100 `declarativeNetRequest` rules that block ~85 ad networks, popunder vendors,
trackers and crypto miners (PopAds, PropellerAds, Adsterra, ExoClick, HilltopAds,
Clickadu, AdMaven, MGID, Monetag, …) plus common ad script paths. These apply on
every site, always.

**2 — In-page guard (`src/popup-guard.js`)**
Injected into the page's *own* JS world at `document_start`, before any site
script runs, on guarded sites only. It traps every route to a new tab:

| Trick | What happens |
|---|---|
| `window.open(...)` | returns a harmless fake window object, so the ad script doesn't crash the player |
| `<a target="_blank">` to an off-site URL | click swallowed |
| `anchor.click()` from script | ignored (no real user gesture) |
| `dispatchEvent(new MouseEvent('click'))` | ignored |
| `<form target="_blank">` | retargeted to `_self`, or blocked if off-site |
| invisible full-screen overlay over the player | removed on sight by a MutationObserver |
| popunder on `mousedown` / `pointerdown` | intercepted in the capture phase |
| "are you sure you want to leave" nag | suppressed |

Real same-site "open episode in a new tab" clicks still work — the guard only
allows a new tab when a *trusted* click happened within the last second **and**
the destination is the same registrable domain.

**3 — Tab backstop (`background.js`)**
If anything still manages to spawn a tab, `chrome.tabs.onCreated` sees that its
opener was a guarded site, checks the destination, and closes the tab
immediately. Turn on **Strict mode** in the popup to close *every* new tab from a
guarded site, same-site included.

`src/cleaner.js` runs alongside and strips ad iframes, `adsbygoogle` slots,
sticky banner bars and stretched click-trap anchors as they appear.

## Player features

Work on the site page *and* inside cross-origin embed iframes, since that's where
the real `<video>` usually lives.

| Key | Action |
|---|---|
| `space` / `K` | play / pause |
| `←` `→` | seek 5s |
| `J` `L` | seek 10s |
| `↑` `↓` | volume |
| `S` | skip intro (default 85s, configurable) |
| `F` | fullscreen |
| `P` | picture-in-picture |
| `C` | cinema mode (dims everything but the player) |
| `M` | mute |
| `,` `.` | speed down / up |
| `/` | reset speed |
| `0` | back to start |
| `⇧S` | save current frame as PNG |

Plus, all switchable in the popup:

- **Prefer dub** — clicks the dub option when the site clearly offers one
- **Auto-play next episode** — counts down when an episode ends, `Esc` cancels
- **Resume where you left off** — position saved per episode, restored on return
- **Remember volume** — across episodes and sites
- **Keep playing in background** — stops sites that pause when you switch tabs
- **Auto-skip intro** — presses the site's own Skip intro button when it shows

`S` uses the site's Skip intro button when there is one. Otherwise it jumps, and
if you then nudge with the arrow keys, the corrected length is remembered for
that show, so the next episode's `S` lands right.

## Watch

The card under the site shows **Continue watching**: your last episode, how far
in you were, one click to open it, and the player resumes at that time. Press
**★ Save site** on any site to pin it as a one-click chip there.

## Quick actions

- **On an ad tab that got through:** click the icon and press **Never show this
  site again · close tab**, or press **Alt+Shift+B**. No list, no pasting links.
- **Pause here for 5 minutes:** for a login or download that needs a popup.
  Guarding comes back on its own.
- Updates install themselves: every 15 minutes Antiview checks GitHub and the
  helper (set up once by `update.cmd`) copies the new files in. Antiview also
  watches its own folder and restarts within a minute when `manifest.json`
  there has a newer version, then puts its scripts back into open tabs, so
  no trip to `chrome://extensions` and no page refresh.
- Besides its own rules, Antiview blocks the ~3,500 ad and tracker hosts in
  Peter Lowe's list (`rules/hosts-pgl.txt`), the list uBlock Origin enables by
  default.

## Backup and stats

**Lists → Backup** exports your sites, blocklist, hidden elements and player
settings to a file, and imports them in another browser. Lists are merged, not
replaced. **Stats** in the popup footer opens a page with today, the last 7 days
and all-time counts per site. The toolbar icon shows a green `↑` when an update
is ready.

### About auto-dub and auto-next

Both are **off by default**, and both work by clicking the site's own controls —
no site exposes an API for this, and every one names things differently. That
makes them best-effort by design:

- they act only when a control is unambiguous, and do nothing when it isn't
- auto-dub tries once per episode, and never if a dub option is already active
- auto-next shows a countdown that any keypress or click cancels

Guessing wrong means navigating you somewhere you didn't ask to go, so every path
prefers doing nothing over doing something uncertain. On a site with unusual
markup, expect them to simply not fire rather than misfire. If one doesn't work
on a site you use, send me the page and the fix is usually a selector.

Frame capture fails on some hosts: a cross-origin video without CORS headers taints
the canvas and the browser blocks the read. You get a toast saying so.

## Not breaking playback

The heuristic rules match URL *shape*, and embed hosts share that shape —
`lulustream.com/aB3xK9dQ` looks exactly like a popunder landing URL. If a rule
won that fight, the video would simply never load and switching servers would
appear broken.

So `background.js` installs **dynamic allow rules** at a priority above every
block rule, covering every guarded site, every host in `PLAYER_HOSTS`, and
anything in `allowDomains`. Because they're dynamic, mirrors you add yourself are
covered automatically.

The DOM cleaners have a matching rule: anything that is, contains, or sits inside
a player — including the server/episode switcher — is never removed. A transparent
full-size overlay is both the classic click-trap *and* how every player implements
click-to-play, so that check runs before any ad heuristic.

`node tools/test-rules.js` ends with an embed audit listing any player URL that
collides with a block rule.

## Using it

The popup is split into a status card and three tabs — **Blocking**, **Player**,
**Lists**:

- master on/off switch
- **Guard this site** — adds the site you're on and reloads it
- **Hide an element** — see below
- per-site counters (ads blocked / popups killed)
- **Lists** holds what's hidden on this site, the guarded-site list, the domains
  you've blocked outright, and the tabs that were recently closed

~60 common anime sites are guarded out of the box (hianime, 9anime, aniwave,
gogoanime, animepahe, kickassanime, animekai, animeflv, …).

## Keeping up with new sites

Three things mean you shouldn't have to add domains by hand very often:

**Follow mirrors** (on by default). These sites rotate TLDs constantly, and every
rotation used to silently stop the blocking until the new domain was added.
A host whose *label* matches a site already on your list — `hianime.nz` against
`hianime.to`, `9animetv.xyz` against `9animetv.to` — is guarded on sight, and the
content scripts are injected into the page immediately rather than waiting for a
reload. See `mirrorOf()` in `src/shared.js`; it only matches labels of six
characters or more, so `anime.to` can't drag in half the web.

**Offer on new sites** (on by default). `src/scout.js` runs on every site, but
does almost nothing: it asks the worker one question, and for virtually every
page the answer is "nothing to do" and the script stops. If the worker *is*
interested, the scout checks whether the page has a player plus a second signal
(a watch-shaped URL, or a known ad network). Only then does a pill slide up
offering to guard the site — and it takes itself away after ten seconds. Decline
once and that domain is never asked about again.

**Never show again.** A popup that got through, or a domain you just don't want:
press `⊘` next to it under **Blocked tabs**, or type it into the blocklist. From
then on that domain is blocked at the network layer on *every* site, and any tab
pointed at it is closed the moment it appears — no opener check, no activity
check, none of the caution the popunder backstop normally applies, because you
have already said you never want it. It outranks the player carve-out too, so you
can block an embed host that turned nasty. Undo it with the `×` next to it.

The newest popup also shows in the popup's top card with a **Never show again**
button, so there's no scrolling. And a domain that throws a third popup at you
is added to the blocklist by itself (never a guarded site or player host).
Popups from a domain already seen are closed at once, without the short wait
that protects your own ctrl-clicks.

**Hide an element.** For the ads that survive everything else. Click it in the
popup, point at the ad, click. The element disappears and stays gone on that site
from then on, applied as CSS before first paint on later visits. `↑`/`↓` widen
and narrow the selection, `esc` finishes, and there's an undo in the toolbar and
a per-site list in **Lists**.

The saved selector deliberately avoids ids and class names that look generated
(hashes, counters, `css-1x2y3z`), and falls back to a structural path anchored on
something named — a bare `div:nth-of-type(4)` would match the fourth div under
any parent, which is unique today and meaningless after the next deploy.

Picking on a site that isn't guarded adds it to your list first, because the
saved rule is applied by the cleaner, which only runs on guarded sites.

## Maintaining the blocklist

Edit the `AD_DOMAINS` / `URL_FRAGMENTS` arrays in `tools/gen-rules.js`, then:

```bash
node tools/gen-rules.js
```

and hit reload on `chrome://extensions`.

## If a site breaks

Some players legitimately need a popup or a same-site redirect. In order:

1. turn **Strict mode** off
2. add the player's domain under `allowDomains` in extension storage
3. click **Stop guarding this site** to disable the in-page guard there — layer 1
   (network blocking) keeps working regardless

## Layout

```
manifest.json          MV3 manifest
background.js          service worker: script registration, tab backstop, badge
rules/adnets.json      generated declarativeNetRequest rules
src/shared.js          default site list, domain helpers, mirror matching
src/popup-guard.js     MAIN-world popup/popunder traps
src/cleaner.js         ISOLATED-world DOM ad removal + saved hide rules
src/player.js          hotkeys, resume, cinema mode
src/scout.js           every site: offers to guard unrecognised streaming sites
src/picker.js          injected on demand: click-to-hide element picker
popup/                 toolbar UI
tools/gen-rules.js     regenerates rules/adnets.json
safari/                iOS build — see safari/README.md
icons/                 generated icons
```
