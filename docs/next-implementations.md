# Next three implementations

**After the reply fix lands on `dev`, start with assignment 2.** The review of the older Aurora checkout reproduced a silent change to a ruling a player had already chosen. This plan accounts for Roundtable changes made since that review, including header Undo and one-click weapon riders.

| Order | Player outcome | Why here |
| --- | --- | --- |
| 1 | A second DM question can arrive while I finish answering the first. | The original form could change Miss with a reaction to Pass with No reaction. The packaged rehearsal now checks this directly. |
| 2 | I can tell which HP edit Undo will reverse, and another tab cannot change that target after I choose Undo. | The shared header already makes Undo available on every page. Start from that existing control. |
| 3 | I can finish a weapon strike where I started it. | This addresses a frequent action, but has more entry points and more opportunities to double-spend or disturb focus. |

## 1. Preserve unsent DM replies

**Implemented in the cloud handoff PR.** The player-side form under Session → Party now retains the live card by room, member, window and version. The old renderer replaced every form when the question collection changed. [Player renderer](../src/combat/party-windows.js) · [Packaged strike-window rehearsal](../tests/strike-windows.cjs) · [R50 and R51](requirements.md)

1. Extend the existing rehearsal to ask the same name-only player about two strikes. On the first form choose Miss and an eligible reaction, focus Table answer, then send the second question from the DM. Assert the first form’s answer, reaction and focused control by window identity. Confirm this assertion fails against the current player build.
2. Retain the live form or its in-memory draft for each open room/window/version. Match a chosen reaction by its mechanical identity and pool. Give simultaneous questions stable recipient-local labels that remain meaningful when a sibling closes. Keep private DM names and roll totals outside the player projection.
3. Exercise a sibling arriving and closing, an ordinary poll, and replacement or expiry of the original question. Preserve a valid choice through sibling changes. Discard an obsolete draft and explicitly ask for a fresh choice if the selected reaction loses eligibility.

**Done when** the first draft keeps its values and focus, preparing a reply spends nothing, and submitting the same answer from two tabs produces one reply and one reaction spend. Keep the existing cancellation, stale-window and reconnect checks green. Run the packaged checks below with both writers. The expected implementation fits the player renderer and its rehearsal.

```powershell
node tests/party-launcher.cjs --strike-windows
node tests/party-launcher.cjs --strike-windows --fallback-writer
```

## 2. Put HP Undo beside the change

**Implemented as R118 on PR #51.** See the [handoff](handoff.md#hp-undo-beside-the-change-handoff-r118).

**Assignment.** Roundtable already puts Undo in the shared player header and describes the current entry in its tooltip. Start by testing the synthetic Rowan sheet at 27/27. Open Journal, enter 4, choose Damage, then use the existing header Undo to restore 27/27. Make the action being reversed evident alongside the HP change and cover the race where the latest history entry has changed. [HP controls](../src/combat/turns.js) · [Undo writer](../src/combat/encounter.js) · [Header assembly](../src/combat/html.rs) · [R9, R20, R58 and R103](requirements.md)

Use the existing undo history and writer for both the header and the encounter rail. Bind the contextual action to the change it names. The writer rereads storage under its lock, so recheck eligibility there before undoing. A later edit from another tab must never be reversed by an old **Undo damage** button, including when the later edit has the same display label.

**Done when** damage and undo work by keyboard from Journal and Inventory, restore the previous HP and any resulting concentration prompt together, and preserve the current page. Exercise a superseding edit in another tab and a DM clock boundary that clears local undo. Keep the existing Combat Undo and older saved histories usable. Extend the existing HP/browser scenario. Use the packaged damage rehearsal to check that undoing accepted damage still leaves its receipt consumed. [Solo browser rehearsal](../tests/browser-review.cjs) · [Damage rehearsal](../tests/monster-damage.cjs)

```powershell
node tests/browser-review.cjs
node tests/party-launcher.cjs --monster-damage --fallback-writer
```

## 3. Finish a strike beside the weapon

**Implemented as R119 on PR #51.** See the [handoff](handoff.md#strike-beside-the-weapon-handoff-r119).

**Assignment.** When a player starts a weapon attack from the list, inspector or Quick Actions, show the strike number and any eligible riders beside the invoking control. The current renderer shows riders immediately and selecting one records the hit. Preserve that one-click flow. Keep the encounter rail useful as a summary and as a fallback when the originating row is filtered or removed. [Action dispatch](../src/combat/dashboard.js) · [Quick Actions](../src/combat/quick-actions.js)

Start in the existing Practice Blade/Practice Bow sequence. Keep strike identity, outcome, rider eligibility and action cost in the existing combat handlers. Only the placement and focus of the follow-up belong to view state. Acknowledging Hit, applying a rider, or moving between surfaces must never start a second Attack action. [Strike and rider handlers](../src/combat/combat-tools.js) · [Recorded attack state](../src/combat/turns.js) · [R11 and R27](requirements.md)

**Done when** a keyboard user can start with the blade, use Sneak Attack once, switch to the bow and finish the two-strike sequence with one Action spent. Repeat from a pinned attack. Check that undo, a real turn advance and a changed filter retire or relocate the correct controls. On a character with one strike and no riders, keep the single Attack control. Verify the compact desktop sizes in the existing browser suite.

```powershell
node tests/browser-review.cjs
```

## Build and hand off each implementation

Start with `git status --short --branch` and the latest handoff. In Codex Cloud, check out `gtarne2/roundtable-5e-tracker` on `dev`, then use a feature branch and open the PR into `dev`. Build the checkout being tested before drawing conclusions from a browser run. For a failing regression, first build the baseline, add the assertion, observe the failure, then rebuild after the fix.

- For the solo rehearsal, run `cargo build --locked --bin combat-sheet` and use the resulting debug importer. For packaged rehearsals, build the release helpers first. Use the Windows Chrome and Playwright setup in the [development workflow](development.md#build-and-run).
- For remote work, use the [Windows PR build](development.md#windows-builds-from-github) for the downloadable package. When developing in the installation checkout on Windows, follow the default release build and cleanup steps in the [repository instructions](../AGENTS.md).
- Record the exact passing and failing checks, package tested, release update and next assignment in the [handoff](handoff.md). Record each shipped behavior in the requirements. Update architecture when the implementation introduces a significant design decision.

## Choose the fourth assignment from table evidence

**Default path implemented as R120 on PR #51** (Brown Bear Multiattack pilot). See the [handoff](handoff.md#brown-bear-multiattack-pilot-handoff-r120). The table checks above are still open.

Run a two-PC playtest after the first three changes. Have the DM host, join from the player PC, seat the player and run a two-strike turn with two pending questions. Then disconnect the player, reconnect and finish a save or damage offer. Note incorrect rulings or costs, requests for help, and time from the spoken choice to the recorded outcome. Keep physical results separate from Windows loopback results.

| If the table observes… | Assign next |
| --- | --- |
| A player’s outcome, HP or spend is wrong after reconnect | Fix that correctness issue first and capture the sequence in a regression. |
| The DM or player needs coaching before the first turn | Improve the observed obstacle first, either direct DM hosting or actionable missing-XML feedback. |
| The DM loses track of an enemy or pending strike | Check which of the existing numbered enemy labels and pending controls the DM used. Fix the observed identification or navigation gap. |
| Setup and turn handling go smoothly | Pilot the bundled 2014 Brown Bear so its two named Multiattack components open as two strike rows and spend one parent action. |

If a physical table is unavailable, the Brown Bear discrepancy already has a reproducible packaged fixture path. It is the default fourth assignment while the field checks remain open.
