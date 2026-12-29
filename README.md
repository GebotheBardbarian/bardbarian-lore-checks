# Bardbarian's Lore Checks

![Foundry v14](https://img.shields.io/badge/Foundry-v14-informational)
![dnd5e 6.0+](https://img.shields.io/badge/dnd5e-6.0%2B-red)

**"What does my character know about that?"** Set up lore checks as Secret blocks or hidden pages. Players roll the check from the journal page or from a chat card, and the lore is revealed only for those who pass.

![A player rolls a History check from a journal page, gets a 16, and the first two tiers of lore appear](docs/images/player-roll.gif)

- Add a check for any skill or ability from the journal editor.
- Each player sees only the lore they earned, so two players may read different things on the same page.
- Use several DCs, such as 10, 15, 20, to reveal more lore on higher rolls.
- Failed checks become locked until you unlock them, with optional world settings to unlock after a long rest or level-up.
- See who knows what, and unlock, hide, or share lore from the page.
- Check party passive scores and choose who learns lore without rolling.
- Scramble hidden journal text with Hidden Text Lock so players can't view it with browser tools.

## Install

**Requires** Foundry v14, dnd5e 6.0 or later, and a logged-in GM.

In **Add-on Modules → Install Module**, paste this manifest URL:

```
https://github.com/GebotheBardbarian/bardbarian-lore-checks/releases/latest/download/module.json
```

## Add a check

In the journal editor, click **Add Lore Check** (the book-and-reader icon), choose a check and DC, and click **Add Check**. Then write your lore in the Secret blocks it adds.

![Adding a tiered History check with the Add Lore Check dialog](docs/images/add-lore-check.gif)

- **Several DCs** (`10, 15, 20`) add one Secret block per tier. A 16 reveals the first two.
- **Separate journal page** puts the lore on another page and hides that page from players until they pass. Use it for long handouts.
- **Advantage from** gives advantage to characters with a matching background, class, subclass, or species.
- **Hide the DC from players** shows them only the check name.

<img src="docs/images/add-lore-check-page.png" alt="The Add Lore Check dialog set to an Arcana check that unlocks a separate page, with advantage for Sage and Wizard" width="460">

## At the table

### Players

Players click the check to roll with their assigned character. On a pass, the lore appears and they get a whispered link to it. On a fail, the check grays out until you unlock it.

<img src="docs/images/chat-whisper.png" alt="The roll and the whispered chat card a player gets on a pass" width="260"> <img src="docs/images/player-locked.png" alt="A failed check, grayed out, with the tooltip: You don't recall this information" width="520">

### GM

You see every Secret block, plus controls beside each check:

<img src="docs/images/gm-view.png" alt="The GM's view of a page with a tiered check and its controls" width="680">

| Control | Does |
|---|---|
| Check button | Rolls for your selected tokens |
| Speech bubble | Posts the check to chat, with a Roll button and an optional prompt |
| Brain | Lists the party's passive scores. Selected characters learn the lowest DC's lore automatically and can still roll for higher tiers |
| Eye | Opens the lore page (separate-page checks) |
| Group | Shares the lore with the party |
| Green name | Knows the lore. Click to hide it again |
| Red name | Failed. Click to let them try again |

![The GM clicks a red name to let a character try again](docs/images/gm-unlock.gif)

Posting a check to chat gives players a Roll button, even if they can't open the journal.

<img src="docs/images/chat-request.png" alt="A lore check posted to chat with a prompt and a Roll Arcana button" width="300">

### Lore Tracker

The **Lore Tracker** button at the top of the Journal sidebar lists every check in your world, with who knows it and who failed. Use the **Show** dropdown to list only unlearned or failed checks.

Use the copy icon to reuse a check. Add it to the same page with a different skill, or to another page with new DCs and its own copy of the Secret blocks.

<img src="docs/images/lore-tracker.png" alt="The Lore Tracker window, with the Show filter and copy buttons" width="760">

## Hidden Text Lock

Foundry hides journals and Secret blocks on screen, but still sends their text to every player's browser. Hidden Text Lock stores that content scrambled, and a GM's browser sends each player only the lore they've earned.

1. Back up your world first.
2. Open Foundry in your usual browser via localhost or HTTPS.
3. Right-click a journal in the Journal tab, select **Lock Hidden Text**, and confirm. (Start with a single small journal to test.)
4. The first time you lock text, Foundry downloads a recovery file, which holds your Key. Move it somewhere private outside Foundry's Data folder, then click **I Have Saved the File**.
5. Open the journal to confirm it still reads normally for you.

**Keep your recovery file safe.** If you clear your browser's data without a backup of that file, locked text cannot be recovered.

- **Using another computer, browser, or address:** Locked text won't open until you import your recovery file. Go to **Configure Settings → Bardbarian's Lore Checks**, click **Manage Hidden Text Lock**, and select **Add Key from File**. Every GM who needs to read locked text must do this.
- **During play:** At least one GM whose browser has the Key must be online for players to open locked lore.
- **To unlock a single journal:** Right-click it in the Journal tab and choose **Unlock Text**.
- **Before disabling or uninstalling Lore Checks:** Click **Manage Hidden Text Lock** and select **Unlock Everything**. Otherwise, your text will remain scrambled. This won't unlock copies stored in compendiums or exports, so import and unlock those first.
- **What gets scrambled:** Journal text pages only. Page titles, images, and PDFs are left as is.

## Settings

| Setting | Default | What it does |
|---|---|---|
| Require Complete Character | On | Prevents players from rolling lore checks until their character has a class, species, and background |
| Lock Failed Checks | On | Failed checks can't be rerolled until unlocked |
| Unlock on Long Rest | Off | A long rest unlocks that character's failed checks |
| Unlock on Level-Up | Off | Gaining a class level does the same |
| Hide Rolls from Players | Off | Rolls are blind. Players learn only whether they recall something |
| Whisper to Player on Pass | On | Sends the player a chat card linking to the lore, after a pass or a passive reveal |
| Share with Party (GM Only) | Off | Asks the GM whether to share each pass with the party |

## FAQ

| Problem | Fix |
|---|---|
| "A GM must be logged in to make lore checks." | A GM or Assistant GM has to be connected. Their client records rolls and reveals lore |
| "Create your character first…" | Assign a character to the player in Foundry's **User Configuration**, or disable **Require Complete Character** |
| "Finish setting up your character…" | Add the missing details listed in the message (class, species, or background) to the character sheet |
| "Your roll couldn't be saved, so no lore was revealed." | Make sure a GM is still connected, then have the player roll again. If the issue persists, open **Configure Permissions** and ensure the Player role has **Query Users** enabled (on by default) |
| A player can still open a hidden lore page | Set the page's ownership for All Players to None. A warning triangle beside the check flags this |
| A player wants to reroll for a higher tier | Click their green name to hide the lore, then they can roll again |

## License

MIT. The Caudex font is licensed under the SIL Open Font License (`assets/caudex-license.txt`).
