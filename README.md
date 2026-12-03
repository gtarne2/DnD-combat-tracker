# Roundtable: 5e Tracker

A personal Windows companion app for fifth edition (5e) characters built in the Aurora character builder. It brings attacks, spells, scrolls, and companion abilities together on a combat sheet and keeps encounter state between sessions. A DM can host a home Wi-Fi party with a dashboard, monster library and shared initiative, and link it to an Owlbear Rodeo map.

Current development happens on the `dev` branch. Start with the [handoff](docs/handoff.md) for what ships, what is open and what is planned.

- [User requirements](docs/requirements.md)
- [Architecture](docs/architecture.md)
- [Windows development and workflow](docs/development.md)
- [Multiplayer UI handoff](docs/multiplayer-ui.md)
- Latest Windows build of `dev`: [Roundtable-5e-Tracker-Windows.zip](https://github.com/gtarne2/roundtable-5e-tracker/releases/download/dev-build/Roundtable-5e-Tracker-Windows.zip) (rebuilt by GitHub Actions on every push to `dev`)
- [Owlbear Rodeo extension](owlbear/) · manifest `https://gtarne2.github.io/roundtable-5e-tracker/manifest.json`
- [Shared agent instructions](AGENTS.md) · [Current development handoff](docs/handoff.md)

## Open the tracker on Windows

Extract the Windows package and double-click **Roundtable 5e Tracker.exe**.
If you are running from source, first run `cargo build --release --bins`
and `.\launcher\build.cmd`, then open the launcher in `target\release`.

1. Click **Browse** and select your Aurora `.dnd5e` save.
2. Click **Add folder** to scan a parent folder and all its subfolders for XML each time you open the sheet. You can also use **Add files** for individual XML files or open the sheet with the save alone. Files inside a folder load in path order. To give an override priority, add it separately and move it below the folder.
3. Click **Open Combat Sheet** to open it in your default browser.

For multiplayer, open **Party…** in the launcher. Choose **Host Party** with a character or **Host as DM** for a lobby without a save. Select the host's Wi-Fi adapter. In **Session → Party** (or the DM lobby), click **Copy invite**. Each player selects their character, chooses **Party… → Join**, and pastes the invitation. Use **Resume party** or **Resume DM room** after restarting the launcher.

The party room works on one local network. If players are in different homes or on different networks, use [Tailscale](https://tailscale.com/download) (free, works like Hamachi). The DM creates a tailnet, every player installs Tailscale and joins it, and everyone stays signed in during the session. When hosting, the DM selects the **Tailscale** adapter (its address starts with `100.`) instead of Wi-Fi, then copies the invite as usual; the invitation carries the DM's Tailscale address, so players paste it the same way. If the room was first hosted on Wi-Fi, choose the Tailscale adapter when resuming and send a fresh invitation. The DM's Windows firewall still needs to allow the Roundtable party helper (`aurora-party.exe`). Do not forward ports on your router to expose the party room to the internet.

Use the same current package on every computer. For an **Incompatible party version** message, update the helpers, resume the host room, and copy a current invitation if a player needs to join. The updated package can resume saved memberships.

In **Host as DM**, open **Monster library** to search the bundled SRD packs offline. The library opens on **2014 (SRD 5.1)**. Choose **2024 (SRD 5.2.1)** from Pack to use the newer rules in the same encounter. Select a creature to preview its rules and add it to initiative. **Pack credits** shows the source and license. [2014 notices](content/monster-packs/SRD-5.1-NOTICES.txt) · [2024 notices](content/monster-packs/SRD-5.2.1-NOTICES.txt)

Players submit their turn order in **Combat → Initiative**. In **Session → Party**, they choose **Party name only**, **Vitals** (the default), or **Character details** and can answer DM questions and accept or decline offers at any sharing level. The DM screen follows the fight: set-up shows Start encounter and the enemy tools, a fight shows Next Turn with anything waiting on the DM right under it, and after a fight a strip offers Clear the field and party rests (Settings can switch back to the classic screen). The DM can give a player Inspiration with **★ Inspire** on their card; the player's **Character** page tracks Inspiration, Exhaustion and Hit Dice (spent in the short rest dialog) and shows abilities with their saves first. The DM starts and advances the encounter, sends damage or healing to a player from the HP box on their card, can turn on **Quick hit** in Settings to send an enemy attack's printed average in one click, records strikes under **Monster actions**, and uses **Recorded actions** to ask about a strike or confirm final damage. **Manual** is the default. **Assist** offers optional rolls, comparisons and damage suggestions from available rules and defenses. Game time, rosters and encounter files are under **Files** in the dashboard header. **Save current roster** saves the DM's roster and position in the same room. **Export encounter** saves the order, enemies with their stat blocks and counters, round and turn pointer to a JSON file without player identities or recorded strikes. To continue in another room, end the current encounter, choose **Import encounter**, pair each exported player seat with a player who has joined (or leave it out), then **Start encounter**.

To bring in more monsters, choose **Import 5etools files** or **Import 5etools folder** in the Monster library and select bestiary JSON such as `data/bestiary/bestiary-mm.json`. Each file becomes a pack named after its book and edition. To load the same books every time, add the files or folders to **5etools bestiary JSON** on the launcher's first screen; a DM room loads them when it starts.

When the DM applies damage to an enemy, choose a damage type and the card applies the monster's immunities, resistances and vulnerabilities, with a **Magical or silvered** check for clauses that depend on it. **Add a timed condition** on an enemy counts down at the start or end of a chosen turn; players never see timers. A joined player casting a save spell can choose **Saving throws by the DM** to send the targets and damage to the DM's area queue, where **All failed** or **All saved** settles them in one click before **Apply**. Buff spells such as Bless, Longstrider, Shield of Faith and Warding Bond show a target list in the cast dialog and apply on each chosen player's sheet. Effects can also carry stat changes in **Stat changes**.

Damage and healing sent to a player appear on their encounter rail with what accepting would do (for example HP 27 → 15 and the concentration DC), and a sheet setting can accept them automatically with Undo.

During a fight, the DM can ask players about a reaction from an enemy card (**Leaves reach**, **Casts a spell**, **Attacks**): each asked player answers **React** or **Pass** on their encounter rail. A player whose reaction is spent, or who has nothing that answers that kind of call, isn't prompted; their sheet passes and the dashboard says why. The dashboard rates the encounter's difficulty for the party level and size (2014 or 2024 rules), lists **Lasting spell areas** such as Spirit Guardians so their damage can be rolled and queued when an enemy enters or starts its turn inside, and shows a fight recap when the encounter ends, which players can add to their Journal. At 0 HP the HP card tracks death saves: type the d20 you rolled or click **Success** or **Failure** (or turn on ⚙ Settings → Roll death saves for me), and the DM sees them on your party card. **Party rest** on the DM dashboard asks every player to take a short or long rest on their own sheet. Summon spells from Tasha's, the 2024 Player's Handbook and Fizban's (such as Summon Beast) offer **Add it to Companions** in the cast dialog, with the creature's numbers at the chosen slot.

### Owlbear Rodeo

In Owlbear Rodeo, add the extension from `https://gtarne2.github.io/roundtable-5e-tracker/manifest.json`. On the DM's PC, open the extension, open its bridge window and enter the pairing code shown on the DM dashboard. The DM adds the encounter to the map from the extension; hidden enemies stay hidden and unnamed until revealed, and enemy tokens never show HP. Players with the extension loaded can place spell templates from the cast dialog, see who is inside, and send area damage to the DM's queue. The token whose turn it is gets a yellow ring and a downed row gets a red ring. Under **HP on tokens** in the extension, the DM can turn on an orange **Bloodied** ring for enemies at half HP or less and HP bars under player tokens; both are off by default and neither shows numbers. A player's sheet portrait (with a crop editor) becomes their token, otherwise a class icon; **Art…** in the extension sets art for a creature type or class.

Supported cantrips show their dice at your character's level. Choose a slot in the cast dialog to
preview supported damage, healing, or projectile counts. Class features can use imported counters
and shared pools such as Ki or Sorcery Points.

The launcher remembers your file selections and stays in the Windows notification area. After editing
the character in Aurora, open **Session → Refresh from Aurora** and review the changes before applying
them. Use the launcher to edit the content file list. **Session** also exports and restores tracker
backups. To move an existing tracker session to an Aurora copy, open that copy and restore the backup there.

## Play on a Mac

Players on a Mac can open their sheet and join a Windows DM's party with `Roundtable 5e Tracker.app`. GitHub Actions builds it ("macOS player build" workflow, under the run's Artifacts). It is unsigned, so the first launch needs one extra step. See [Roundtable for Mac](docs/mac-player.md).

## Generate a sheet from the command line

From the repository root, generate a local HTML sheet and open it in a browser.

```powershell
cargo run --bin combat-sheet -- tests/fixtures/combat-sheet.dnd5e tests/fixtures/combat-sheet.xml > target/combat-sheet.html
```

Use your own save and content XML paths to preview your character. Supply multiple content files in Aurora load order, with overrides last.

Use **Layout** to reorder or hide combat sections and override missing or conditional stats. Pin a stat or combat option to keep a copy above the action groups. **Full sheet** opens your character’s background, personality, and lore. The browser saves preferences for each character in that preview.

Select **Use scroll** or **Use item** to record one unit spent. The sheet immediately updates the quantity on the action row and its favorites copies.

Select **Cast** on a concentration spell or use its scroll. The header shows the active spell and remaining duration. Use **Manage** to advance in-game time, or **Damage** to enter damage after reductions and choose the rules for the save DC. Record the result of each prompted Constitution save.

Expand a card in the **Companions** sidebar to adjust HP, track charges, add a condition, or inspect attacks and abilities. Add an imported template or a custom companion from either the sidebar or the **Companions** page. Collapse the sidebar for more room in Combat.

Use **Initiative** in the **Encounter** panel to set the order. **Next Turn** advances to the next participant. Without other initiative entries, each click advances one round. **Undo** reverses the last combat change shown in the panel. The HP card holds **Set HP**, **Damage**, and **Rest**. Damage uses temporary HP first. Long rests heal to known maximum HP and clear temporary HP. For a short rest, enter the healing you rolled. The preview saves progress locally.

Use **End Encounter** to pause initiative while keeping HP, resources, companions, concentration, and effects. **Start Encounter** begins again at round one with the same roster. Use **Undo** to return to the previous turn and round.

Choose an action tab or search across visible groups. Selecting a row opens its details beside the list on desktop and within the row on narrow screens. Drag the desktop divider to resize the panes, or use **Hide details** to widen the action list. Select an ability tile to inspect its check and saving throw. **Attack** records your latest weapon attack for the encounter. **Character** opens the full sheet and **Layout** opens display preferences.

Open **Roll Bonuses** below the ability tiles to search skills, saves, ability checks, attack and spell rolls, initiative, and tool proficiencies. Expand a roll to see its available components.

**Character** puts skills, saves, passive scores, and exploration information together. In Combat, select **Skills** to show the list in the details pane. Use **Find on sheet** or press `/` to look up a feature, spell, check, or item from any page.

During exploration or roleplay, use **Character**, **Companions**, **Inventory**, or **Journal**. Add dated Journal entries with links to sheet references or encounter activity. Your original journal and notes stay available below them. In Combat, **Activity** shows the current log and **More → Rosters and archive** holds saved rosters and previous encounters.

Use **Pin to Quick Actions** in the inspector or **Pin action** in the strip to add a direct execution shortcut. The star keeps an option in **Favorites** for browsing. Use **Organize favorites** on that tab to reorder your pins. The strip also offers cannon creation and activation for imported variants. Use the × next to a shortcut to unpin it.

Use **Traits** to find features and **Track uses or effect** to set up a counter or toggle. Create a shared pool such as Ki in **Manage resources**, then choose it and set the cost on each ability. **Tracked abilities** also holds custom imbuements and known Artificer infusions. During a long rest, you can review prepared spells and switch which imbuements and infusions are active. **Bonus Action** lists supported ongoing actions, such as Heat Metal and active Eldritch Cannons.

Expand a tracked ability by selecting its name. In **Add** or **Edit**, search for a spell, feature, item, or ongoing effect to link, and enter any custom description or notes.

On **Features & Traits**, choose **Organize groups** to collect and reorder the features you use together. Moxie has a shared counter in Resources. Spending points, using a limited feature, and recording a failed save update the shared pool and the individual feature counters. **Set up Moxie** lets you enter a maximum when it is missing from the import.

Open an item in **Inventory** to follow its linked attacks. Use **Table notes** on an item or attack to add a reminder or choose which gear a saved attack uses.

In **Inventory**, edit copper, silver, electrum, gold, and platinum in **Currency**. Pending edits persist when you reload. Choose **Export Aurora copy** to download an updated `.dnd5e` file, then open it in Aurora.

In **Active effects**, add a condition or effect such as **Berserk**, choose its target, and set when it ends. Include a mechanical note such as **Advantage on Strength checks**. For start or end of turn, choose whose turn to follow and how many matching boundaries to count. Use **Advance game time** for elapsed time outside initiative. Edit an effect to adjust its remaining duration, or use **End effect** to end it manually.

To try the cannon variants and a ranger companion, generate the companion playtest sheet.

```powershell
cargo run --bin combat-sheet -- tests/fixtures/companions.dnd5e tests/fixtures/companions.xml > target/companions.html
```

## License and credits

Roundtable: 5e Tracker's own code is released under the [MIT License](LICENSE). Third-party material keeps its own terms:

- Monster stat blocks come from the System Reference Document 5.1 and 5.2.1 by Wizards of the Coast LLC, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode). See the [2014 notices](content/monster-packs/SRD-5.1-NOTICES.txt) and [2024 notices](content/monster-packs/SRD-5.2.1-NOTICES.txt).
- Some icons are by Lorc and Delapouite from [game-icons.net](https://game-icons.net), under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). See [third-party assets](docs/third-party-assets.md).
- Rust libraries and the Owlbear Rodeo SDK are listed with their licenses in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt), which ships in every package.

The tracker does not include any book text beyond the SRD. Monsters you import from 5etools files, and characters and content from Aurora, stay on your own computer.

Roundtable: 5e Tracker is an unofficial fan tool. It is not affiliated with, endorsed or sponsored by Wizards of the Coast, or by the makers of Aurora or Owlbear Rodeo. Dungeons & Dragons and D&D are trademarks of Wizards of the Coast LLC. Aurora and Owlbear Rodeo belong to their respective owners.
