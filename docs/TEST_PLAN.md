# UEX Companion test plan

Amr runs this checklist on the release PR's build before merging `release/X.Y.Z` into `main`. The build is the `uex-companion-unpacked-<sha>` artifact that `ci.yml` uploads on that PR: unzip it and run `UEX Companion.exe`.

Every feature pushed to the release branch adds one section below, titled `#<issue>: <short name>`, with items a tester can see: "Do X, confirm Y", one line each, self-contained. After a release ships, the next release branch starts with this list empty again.

## Every release

- [ ] Launch the app; confirm the footer shows this release's version.
- [ ] Open every view in the navigation; confirm each loads without an error toast or a blank page.

<!-- Feature sections go below this line, newest last. -->
