# Labyrinth Card Game

A standalone web project for running the D&D labyrinth card game. This repository is separate from the character-sheet project and is intended to be deployable as its own GitHub Pages site.

## Current prototype

The local game supports setting the labyrinth DC and escape goal, adding party members, and entering initiative totals and STR, DEX, CON, INT, WIS, and CHA modifiers. Expand **Local party setup** on the DM form to edit the local roster; online setup does not require the DM to enter player details. Initiative totals set turn order. The party size is derived from the roster, and at least two players are required. Standard mode randomly makes actions available up to the party size (maximum five); the fewer-actions option reduces that by one. Unavailable actions are grayed out.

The game now implements turn and round progression, the 15-card deck and three-card Crossroads, action rolls and effects, card cleanup, trap table and sample trap resolution, monster encounters, action refresh, escape by reaching the Right Path goal, and an event log. Crossroads cards keep their slot when face-up Dead Ends persist and replacements are drawn. D&D combat is handled outside the app; the DM records whether the party defeated the monster. Either combat outcome returns to the maze, and a defeated monster removes one Monster card from the deck. Dice are rolled by the browser. The active player's turn panel is highlighted, and action rolls show a passed/failed result with matching success/failure colors. The player name stays visible at the top of an online player screen, and finding a Right Path triggers a brief confetti celebration naming the player who revealed it. Guests cannot start a new maze. Face-down and revealed cards use the supplied card-back and card-face artwork, with text centered on the face. Right Path, trap, and monster reveals show their matching artwork in dismissible popups; escaping the labyrinth shows the freedom artwork.

Online rooms use a DM-authoritative browser: the shuffled deck remains in the DM's browser, while Firebase receives only the public game state and player action requests. When creating an online room, the DM sets the expected party size. Each player submits their character name, six ability modifiers, and initiative through the invite link; the DM reviews and approves each request. The maze starts once the approved party reaches the expected size, and initiative determines turn order. The DM browser must remain open and connected for the game to progress; refreshing it loses the private deck and current state. Online play requires Firebase Anonymous Authentication and the latest rules in `database.rules.json` to be published in Realtime Database. The Firebase web configuration in `firebase.js` is public browser configuration, not a private key.

Right Path cards show the Right Path artwork unless they complete the escape goal; the final Right Path shows only the freedom artwork.

The sample Enchanted Forest trap table is built in. Players choose an ability modifier for disarm checks; the poison trap rolls DEX saves and damage for the party, and the DM applies the reported damage in D&D. Waking a sleeping character uses the current player's turn and clears their remaining skipped turns. These can be adjusted as the table playtests the flow.

## Run locally

Open `index.html` in a modern browser. No build tools or packages are required.

## Planned next steps

1. Enable Firebase Anonymous Authentication and publish `database.rules.json` in the Firebase Realtime Database Rules tab. Republish the rules after updating this file.
2. Deploy the site over HTTPS (for example, GitHub Pages) and test the online room across two browsers.
3. Configure and test Firebase security rules before sharing the deployed page.

Firebase's browser configuration is not a service-account credential. Never put service-account keys or other private credentials in this static site.
