# Bardbarian's Lore Checks

![Foundry v14](https://img.shields.io/badge/Foundry-v14-informational)
![dnd5e 6.0+](https://img.shields.io/badge/dnd5e-6.0%2B-red)

**"What does my character know about that?"** Set up lore checks as Secret blocks or hidden pages. Players roll the check from the journal page or from a chat card, and the lore is revealed only for those who pass.

![A player rolls a History check from a journal page, gets a 16, and the first two tiers of lore appear](docs/images/player-roll.gif)

- Add a check for any skill or ability with one button in the journal editor.
- Each character sees only the lore they earned, so two players can read different things on the same page.
- Use several DCs, such as 10, 15, 20, to reveal more lore on higher rolls.
- Failed checks become locked until you unlock them, with optional world settings to unlock after a long rest or level-up.
- See who knows what, and unlock, hide, or share lore from the page.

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

<img src="docs/images/gm-view.png" alt="The GM's view of a page with a tiered check, a page check, and their controls" width="680">

| Control | Does |
|---|---|
| Check button | Rolls for your selected tokens |
| Speech bubble | Posts the check to chat, with a Roll button and an optional prompt |
| Eye | Opens the lore page (separate-page checks) |
| Group | Shares the lore with the party |
| Green name | Knows the lore. Click to hide it again |
| Red name | Failed. Click to let them try again |

![The GM clicks a red name to let a character try again](docs/images/gm-unlock.gif)

Posting a check to chat gives players a Roll button, even if they can't open the journal.

<img src="docs/images/chat-request.png" alt="A lore check posted to chat with a prompt and a Roll Arcana button" width="300">

### Lore Tracker

The **Lore Tracker** button at the top of the Journal sidebar lists every check in your world, with who knows it and who failed.

<img src="docs/images/lore-tracker.png" alt="The Lore Tracker window" width="720">

## Settings

| Setting | Default | What it does |
|---|---|---|
| Lock Failed Checks | On | Failed checks can't be rerolled until unlocked |
| Unlock on Long Rest | Off | A long rest unlocks that character's failed checks |
| Unlock on Level-Up | Off | Gaining a class level does the same |
| Hide Rolls from Players | Off | Rolls are blind. Players only learn if they recall something |
| Whisper to Player on Pass | On | Sends the player a chat card linking to the lore |
| Share with Party (GM Only) | Off | Asks the GM whether to share each pass with the party |

## FAQ

| Problem | Fix |
|---|---|
| "A GM must be logged in to make lore checks." | A GM or Assistant GM has to be connected. Their client records rolls and reveals lore |
| "You need to select your character in User Configuration first." | Assign the player a character, or have them select a token they own |
| Players click a check and nothing happens | In **Configure Permissions**, give the Player role **Query Users**. It's on by default |
| A player can still open a hidden lore page | Set the page's ownership for All Players to None. A warning triangle beside the check flags this |
| A player wants to reroll for a higher tier | Click their green name to hide the lore, then they can roll again |

## License

MIT
