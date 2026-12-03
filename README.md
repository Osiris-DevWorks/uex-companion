# UEX Companion

*Price, post and track your Star Citizen UEX marketplace listings.*

A Windows desktop app (Electron) for selling on the [UEX marketplace](https://uexcorp.space/marketplace): one list price per item plus a quality-band table, so buyers see the price for every quality without you editing a dozen listings. It also composes listing images, prices crafted items from their blueprints and material costs, tracks what is live, and keeps up with your UEX deals. (Called UEX Lister before v1.7.0.)

> [!NOTE]
> UEX Companion is an unofficial fan tool by Osiris DevWorks. It is not affiliated with UEX or Cloud Imperium Games.

## Install

Grab the latest release here: [UEX Companion Releases](https://github.com/Osiris-DevWorks/uex-companion/releases)

Download **`UEX-Companion-{VERSION}-Setup.exe`** and run it. **`UEX-Companion-Portable-v{VERSION}.exe`** runs without installing.

The installed app checks GitHub Releases at every launch. When a new version is out, read the release notes in the app and click **Update now**: the installer downloads, Windows asks for permission, and the app reopens updated. Click the version in the status bar to check by hand. The portable build links to the release page instead.

> [!IMPORTANT]
> **Windows may warn about the installer.** UEX Companion is not code-signed yet, so SmartScreen shows "Windows protected your PC": click **More info → Run anyway**. Windows 11's Smart App Control blocks unsigned installers outright; see [Smart Citizen's install notes](https://github.com/Osiris-DevWorks/smart-citizen#using-the-release) for the workaround. Each release lists its VirusTotal scan, and `gh attestation verify <file> --repo Osiris-DevWorks/uex-companion` proves a download was built by this repository's release workflow.

Your UEX access token and secret key are stored encrypted by Windows in your profile, never in the app folder, and are only sent to UEX.

## Run it from source (Windows, macOS or Linux)
1. Install Node.js 20+ from nodejs.org.
2. In this folder: `npm install` then `npm start`.
3. Settings → paste your UEX **access token** (the bearer token of an app you create at https://uexcorp.space/api/apps) and **secret key** (your profile). They are stored encrypted by your OS and never shown again. (Env vars `UEX_TOKEN`, `UEX_SECRET_KEY`, `OPENAI_API_KEY` also work.)
4. Settings → **Sync catalog** (one-time, ~1-2 min) so item search and presets can fill in category ids.
5. Listings → **From preset** (Novian, Nighthunter, Wildshot, Ghostmaker, NDB-30, JS-300/400/500, FR-66/76/86, Defiance, QuadraCell) → set list price → **Validate & preview payload** → **Post**.

Crafted items: in a listing's **Title & description**, **Find blueprint** looks the item up on sc-craft.tools, and the description then shows each quality band's stat bonuses next to its multiplier (the listing wizard attaches it automatically when the names match). On Live posts, **Add stat bonuses** does this for every live listing at once; then **Replace on UEX…** (also on Live posts) reposts every listing that changed since it went live in one go. Listings posted before change tracking show as Unknown until you run **Sync from UEX**.

Ship components (shields, power plants, coolers, quantum drives, radars): the generated description links to Battlestations' Component browser, which shows the part at every band's quality side by side, free and without signing in. The part name is filled in from the catalog (Title & description → Battlestations compare link; clear it to drop the link).

**Recalculate price…** (listing → Pricing) looks up the latest UEX listings and price averages and suggests a list price, showing each option's change from the current one. The suggested one (★) leads with this month's UEX average for the band. Pick one, then Replace on UEX to post it. **Reprice…** in Listings does the same scan for every posted listing at once, picks the suggestions, and reposts the ones you change.

**Crafted items are priced by weighted pricing** (any listing with a blueprint; the wizard finds it at Quality & price). The listing's Pricing section shows: **production cost** (the blueprint's materials × UEX mineral prices, or yours, rising with band because high-quality ore is rare); **list price** = the UEX price for your listed band × **your multiplier** (default 1), with the markup over cost; **sales at this price** (your UEX deals since the price last changed, with a suggested multiplier when an item sells fast or stalls); **bonus weights** (how much buyers value each stat; Impact Force 1, Integrity 0.25 by default; save as your defaults); and **band prices** from each band's weighted stat bonus, fitted to the market table, flagged when under 1.5× production cost. The description tells buyers their band is the weighted average of their materials' qualities. **Reprice…** shows sales, cost, markup and your multiplier per listing and posts the weighted table too. Settings → Crafted item pricing holds the sales rule, the cost warning and your saved prices and weights.

Items whose 5xx quality sells in in-game stores can be listed from 600-699: pick **From 600-699** in the wizard's Quality & price step, or use **Start at 600-699** under a listing's pricing table.

`npm run dist` builds the Windows installer and portable exe into `dist/`. `npm test` runs the unit tests.

## Releasing

Same model as Smart Citizen. Bump the version in **both** `package.json` and `VERSION.TXT` (a test fails if they differ), add `docs/{VERSION}-RELEASE-NOTES.md`, and merge to `main`. The Release workflow then runs the tests, builds the installer and portable exe on a Windows runner, tags `v{VERSION}`, and publishes the GitHub Release with `latest.yml` for the in-app updater. A merge that does not bump the version publishes nothing. Pull requests run CI (tests plus an unpacked build). Optional repository secrets: `VIRUSTOTAL_API_KEY` (scan links in the release notes) and `DISCORD_RELEASE_WEBHOOK_URL` (release announcement).

## License

Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE). Copyright 2026 Osiris DevWorks, LLC.

## Safety
- Starts in **LIVE** every launch (sandbox creates nothing visible on UEX); new listings are public once UEX staff approve them (tick Hidden to post privately). Each live post/repost/delete asks for confirmation (can be turned off in Settings). Sandbox remains available from the sidebar toggle.
- New listings are **public** by default (shown once UEX staff approve them). Tick **Hidden** on a listing to post it privately and unhide it on UEX later.
- Repricing posts the new listing first and deletes the old one afterwards, so a failed post never costs you the existing listing.

## Known limits (from the UEX API)
- **No quality field on posting.** The band is conveyed in the title ("Q500-599 price - multipliers in description") and description only.
- **No edit endpoint.** Repricing = new listing + delete old (new id, new expiry).
- Active-listing cap is undocumented; if hit, the app deletes the old one first and retries.
- Unverified until your first sandbox post: the `unit` value expected (default `unit`), title character rules (app keeps letters, digits, spaces, dashes), and the field names returned by `/marketplace_listings` for "Fit from UEX listings" (CSV fit works regardless).
- Multiplier tables come from asking prices (UEX publishes no completed sales); thin tables are flagged.
- Optional image generation uses the OpenAI Images API (separate API key and billing; a ChatGPT subscription does not work).
