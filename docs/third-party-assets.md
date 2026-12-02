# Third-party assets

## Icons

The DM dashboard (`launcher/dm-dashboard.html`) and the player sheet's Party chip (`src/combat/session-files.html`) embed icons from [game-icons.net](https://game-icons.net) as an inline SVG sprite. The background square was removed and the fill set to `currentColor`.

License: [Creative Commons Attribution 3.0](https://creativecommons.org/licenses/by/3.0/). Source: [game-icons/icons](https://github.com/game-icons/icons).

| Author | Icons |
| --- | --- |
| [Lorc](https://lorcblog.blogspot.com) | crossed-swords, dragon-head, checked-shield, magic-swirl, hourglass, scroll-unfurled, eyeball, skull-crossed-bones, envelope, padlock, magnifying-glass, quill-ink, conversation, wolf-head |
| [Delapouite](https://delapouite.com) | dice-twenty-faces-twenty, tabletop-players, invisible, padlock-open, exit-door, next-button, sword-brandish, save, load, files, rolling-dices, wizard-face |

The player sheet also draws icons with CSS masks from data URIs defined as `--gi-*` custom properties near the end of `src/combat/sheet.css`: checked-shield, magic-swirl, crossed-swords, scroll-unfurled, quill-ink, hourglass and magnifying-glass (Lorc); boots, wolf-howl, knapsack, bleeding-wound, heart-bottle, campfire, fairy-wand and star-swirl (Lorc); character, sword-brandish, next-button and dice-twenty-faces-twenty (Delapouite). The comment above those properties carries the credit.

The dashboard footer and the player sheet's ⚙ Settings → About show the credit. Keep this table, the footer and About in step when adding icons.

## Notices in the packages

The Windows zip and the Mac app ship `LICENSE.txt` (the project's MIT License), the two SRD notices and `THIRD-PARTY-NOTICES.txt`. That file lists every Rust crate compiled into the programs with its license text, plus the Owlbear Rodeo SDK and game-icons.net. After changing `Cargo.toml` or `Cargo.lock`, run `python tools/build-third-party-notices.py` (needs cargo) and commit the result; the Windows build fails on a stale file (`--check`).

The icons in `icons/` (R97: conditions, damage types, concentration, rests, death saves, the HP heart and End encounter) are not third-party. They were drawn for this project in a style like [Lucide](https://lucide.dev) (24×24, 2px round stroke) but copy no Lucide paths, so they need no credit.

## Design references

The layout takes ideas, not code or art, from Owlbear Rodeo's initiative tracker (current-turn highlight and compact rows), Foundry VTT's dnd5e sheets and DiceCloud (HP bars and stat chips), and the classic printed stat block (parchment card with rules and ability grid).
