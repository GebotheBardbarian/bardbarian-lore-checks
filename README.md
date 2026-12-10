<!-- Placeholder draft. Rewrite in your own words before publishing. -->

# Bardbarian's Lore Checks

Knowledge checks for journal pages in Foundry VTT (dnd5e). A player rolls a check from a journal page, and if they pass, only they see the lore.

## Features

- **Per-player lore.** The lore lives in a Secret block on the same page or on a separate hidden page. A pass reveals it to that player only.
- **Tiers.** Give a check several DCs, and a roll reveals every tier it meets.
- **Advantage.** Characters with a chosen background, class, subclass, or species roll with advantage.
- **One try per skill.** A failed check locks that skill for that lore until the GM unlocks it. Other skills can still try.
- **GM tools.** Chips next to each check show who knows the lore and who failed. Click one to hide the lore again or unlock a retry.
- **Post to chat.** Post a check to chat with an optional prompt, and players roll straight from the card.
- **Lore Tracker.** One window lists every check in the world, who knows it, and who failed.

## Adding a check

As a GM, open a journal page in edit mode and click the book icon in the editor toolbar. Pick the check, the DC, and where the lore goes, then click **Add Check**.

You can also type a check yourself:

```
@LoreCheck[his dc=15 page=<page id or UUID>]{Button text}
@LoreCheck[arc dc=10,15,20 secret=<id>,<id>,<id> adv=sage,wizard hidedc]
```

| Option | What it does |
| --- | --- |
| `his`, `arc`, `int`, ... | The skill or ability to roll |
| `dc=15` | The DC. List several, like `dc=10,15`, for tiers |
| `page=` | A page in the same journal (id) or any page (UUID) |
| `secret=` | The id of a Secret block on the same page, one per tier |
| `adv=` | Identifiers that give advantage |
| `hidedc` | Players don't see the DC |
| `{Button text}` | Optional text for the link |

## Settings

| Setting | Default |
| --- | --- |
| Lock Failed Checks | On |
| Offer to Share with Party | Off |
| Chat Card on a Pass | On |
| Private Rolls | Off |
| Unlock After a Long Rest | Off |
| Unlock After a Level-Up | Off |

## Requirements

- Foundry VTT v13 or later (verified on v14)
- dnd5e 5.0 or later
- A GM must be logged in for checks to record and reveal lore

## License

MIT
