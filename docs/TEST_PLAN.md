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
