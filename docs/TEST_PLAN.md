# UEX Companion test plan

Amr runs this checklist on the release PR's build before merging `release/X.Y.Z` into `main`. The build is the `uex-companion-unpacked-<sha>` artifact that `ci.yml` uploads on that PR: unzip it and run `UEX Companion.exe`.

Every feature pushed to the release branch adds one section below, titled `#<issue>: <short name>`, with items a tester can see: "Do X, confirm Y", one line each, self-contained. After a release ships, the next release branch starts with this list empty again.

## Every release

- [ ] Launch the app; confirm the footer shows this release's version.
- [ ] Open every view in the navigation; confirm each loads without an error toast or a blank page.

<!-- Feature sections go below this line, newest last. -->

## Primary and secondary bonuses

- [ ] Open a crafted ship gun or mining laser listing; confirm each tier in the description lists Impact Force but not Integrity, and one line says secondary bonuses (Integrity) are 500+ free of charge.
- [ ] In a deal you are selling, add that item to the order at 7xx and press Copy; confirm the invoice has a Bonuses line for 7xx, the secondary note under the total, then the sale agreement.
- [ ] Add an item whose listing is set to immediate to an empty order and press Copy; confirm none of the three appear.

## Deals list speed

- [ ] Start the app and open Deals; confirm the first deals appear within a few seconds instead of after about half a minute, most recent activity first.
- [ ] Wait until the messages are read and about 30 seconds more; confirm the list matches the open negotiations on the UEX website (no deals on deleted listings).
- [ ] Restart the app; confirm no deal on a deleted listing shows, even briefly.

## Open deals while UEX hides your listings

- [ ] While UEX shows none of your listings publicly, start the app and open Deals; confirm open deals on listings under Published listings show, and are still there a minute later.
- [ ] Delete a listing that has an open deal while your other listings are visible on UEX; confirm the deal leaves the list after a restart.

## Secondary upcharge

- [ ] Open a crafted listing with secondary bonuses; confirm the Pricing card shows Upcharge % (free, 5, 10, 20, 50, 100) and an Upcharge price row that follows the "item at" tier you pick.
- [ ] Change 8xx to 25; confirm the description says 8xx +25%, then press Use my defaults and confirm it says +20%.
- [ ] In Settings, change the 6xx default; confirm a listing without its own percentages uses it, then press Use defaults.
- [ ] Open a deal you are selling on a crafted listing; confirm its price table shows the primary bonus, secondary bonus and upcharge for each tier.
- [ ] Add that item to the order and set Secondary to 8xx; confirm Price each rises by 20%, and choosing 5xx puts the first price back.
- [ ] With Secondary at 8xx, confirm the line under the order compares the upcharge with the extra material cost, and that Copy includes a "Secondary bonuses at 8xx: +20%" line.
- [ ] Confirm Materials needed lists the secondary material at Q500+ when Secondary is 5xx and at Q800+ when it is 8xx.

## Crafted costs from player prices

- [ ] Open the M7A Cannon listing in Deals; confirm the cost per item is in the millions, not about 71,000, and is close to the Avg cost of the same tier in an order's Materials needed.
- [ ] Open its Pricing card; confirm every tier shows a cost and markup, and tiers priced under cost are flagged.
- [ ] Under Advanced, Production cost, confirm Hadanite and Dolivine have a "players" badge, and hovering it shows how many listings the price rests on.
- [ ] In Published listings, confirm no crafted listing shows a margin grade while its cost is incomplete.
- [ ] Change the list price of a live listing without reposting it, then use Sync from UEX (and restart the app); confirm your new price stays.

## Open deals keep their prices

- [ ] Open the Pitman Mining Laser deal; confirm the listing box and the Order card show 2,200,000 (6xx), 3,000,000 (7xx), 6,350,000 (8xx), 13,650,000 (90x-94x) and 20,200,000 (95x+), the prices on its UEX listing.
- [ ] Add it at 8xx; confirm the line says 6,350,000, and Copy puts that price in the invoice.
- [ ] Open a Mirage deal; confirm 5xx is offered at 250,000 although the app's listing now starts at 6xx.
- [ ] In the same order, search for a different listing with a negotiable tier (M8A Cannon, 8xx) and press Add with the price empty; confirm nothing is added and a message asks for a price.

## Pickup details on invoices

- [ ] Open a deal you are selling; confirm the Order card has a Pickup section with Mon to Fri picked, 12:00 PM to 1:00 PM Eastern, and the Pacific, Eastern and GMT times beside it.
- [ ] Type a location, add an item and press Copy; confirm the invoice shows Pickup and Available between the total and the sale agreement.
- [ ] Press + Add weekend time; confirm next Saturday is filled in and Copy adds a line for it.
- [ ] Tick Available now for and type 3; confirm the end time beside it is 3 hours from now in all three zones, and Copy lists it first under Available.
- [ ] Untick it; confirm Copy leaves that line out.
- [ ] Change the days and press Save as my defaults; confirm another deal starts with that location, days and time, without the weekend time.
- [ ] Untick Add to invoice; confirm Copy leaves the pickup lines out.
- [ ] Open a deal where you are the buyer; confirm there is no Pickup section.
