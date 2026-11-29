# Antiview on iPhone / Safari

Two ways to get this working on a phone. The first takes five minutes and needs
nothing but the phone. The second is the real extension, and needs a Mac.

Everything in this folder is **generated**. Rebuild after changing anything in
`../src`, `../background.js` or `../rules`:

```bash
node safari/build.mjs && node safari/build-extension.mjs
```

---

## Option 1 — filter list (no Mac, works today)

`antiview-adguard.txt` is a normal ad-block filter list: 151 ad/popunder
networks, the ad script paths, the throwaway-TLD landing pages popunders
redirect through, and — importantly — exceptions for all 125 streaming and
embed-player hosts so the video still loads.

Blocks the ads and most popunders. Does **not** include the click-hijack
protection (the overlay/`window.open` traps), because a filter list can't run
JavaScript.

**With AdGuard for iOS** (free):

1. Put `antiview-adguard.txt` somewhere your phone can reach it — iCloud Drive,
   Google Drive, a GitHub Gist's raw URL, anything that gives a link.
2. AdGuard → **Filters** → **Custom** → **Add custom filter** → paste the URL.
3. Settings → **Safari Protection** → make sure AdGuard's content blockers are
   enabled in iOS Settings → Safari → Extensions.

**With Wipr 2 / 1Blocker**: same idea, both accept a custom list URL.

If you'd rather not host a file, AdGuard also lets you paste rules by hand under
**Filters → User rules** — the top section of the file is the part worth pasting.

**If a video stops loading**, the culprit is almost certainly the
`URL-shape heuristics` section: those regexes match "random domain + generated
token", which is exactly what a real embed URL looks like. The exception list
below them covers every player currently in `../src/shared.js`, but a new mirror
won't be in it. Comment that section out (prefix each line with `!`) and the
ad-network blocking still works — you just lose some popunder redirect coverage.

---

## Option 2 — the actual extension (needs a Mac, Xcode, iOS 17+)

`extension/` is the Safari build of the full thing: ad blocking *plus* the
popunder guard, the click-hijack overlay removal, and the player enhancements.

```bash
cd safari
xcrun safari-web-extension-converter extension --project-location ../build --app-name Antiview --bundle-identifier com.yourname.antiview
```

Then in Xcode: select the iOS target, set your signing team, and run it on the
phone. Afterwards, on the phone: **Settings → Apps → Safari → Extensions →
Antiview → Allow**, and set the streaming sites to **Allow** permanently
(otherwise iOS asks on every page load).

Add `../antiview-contentblocker.json` as a Content Blocker target if you want
the URL-shape heuristics too — see "what changed" below.

### Signing reality check

- Free Apple ID: the app works but **expires after 7 days** and must be
  reinstalled from Xcode.
- Paid developer account ($99/yr): lasts a year, and you can install via TestFlight.

### What changed vs. the Chrome build, and why

| | Chrome | Safari |
|---|---|---|
| background | ES module service worker | bundled classic script — module workers need Safari 17+ |
| content scripts | registered at runtime | static in `manifest.json` — `chrome.scripting.registerContentScripts` is unreliable on iOS |
| network rules | 188 DNR rules incl. regex | 286 DNR rules, **regex ones dropped** — Safari's `regexFilter` support is patchy; they moved to `antiview-contentblocker.json` |
| `chrome.windows` | used for popup windows | absent on iOS — feature-checked, silently skipped |
| `storage.session` | native | falls back to a prefixed `storage.local` on older Safari |
| "Guard everywhere" | works | no effect — the site list is fixed at build time |

Adding a site to the list means editing `../src/shared.js` and rebuilding, not
typing it into the popup.

### Untested

I can't build or run this without a Mac, so the Safari build is unverified. The
JavaScript parses and the manifest and rule JSON are valid, but expect to fix
something in Xcode on the first run — most likely the `world: "MAIN"` content
script, which is the newest of the APIs used here.

---

## Honest recommendation

If the goal is just "watch anime on my phone without ads", **Option 1 with
AdGuard** gets you ~90% of the benefit for five minutes of work. Option 2 is
worth it only if the popunders keep getting through, which is what the
JavaScript guard exists for.

A third option, if you'd rather not touch Xcode at all: the **Orion browser**
(free, iOS) installs Chrome extensions directly. Load the parent folder of this
repo into it and you get the Chrome build unmodified — though its MV3 support is
partial, so the popup guard may or may not run.
