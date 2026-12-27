# Moving Ligne Morte Arcade from a ChatGPT Site

Source: https://ligne-morte-arcade.openai.chatgpt.site/ (public link only; no
source code was available, so the game was rewritten from its compiled code).

## Pages

- [x] `/` the game: title screen, menus, HUD, all modes ← the site's only page

## Game code

- [x] Simulation, enemies, weapons, scoring, replays → `src/game/core/` (56 files)
- [x] Renderer, audio, input, menus, HUD → `src/game/app/` (46 files)
- [x] 38 shaders → `src/game/shaders/`
- [x] Two background workers (image decoding, station mesh decoding) → `src/game/workers/`
- [x] Styles → `src/game/styles/game.css`; fonts Anton, Barlow Condensed, IBM Plex Mono
- [x] Game files (maps, models, textures, sounds, demos, credits) → `public/` (about 235 MB)

## Data

- [x] `scores` table ← the station high-score board (all-time and daily)

## Server code

- [x] `GET/POST /api/scores` (and `?day=YYYY-MM-DD`) ← the site's score board

## Sign-in

- None. The game never had accounts; the template's sign-in pages are unused.

## Needs the user

- [ ] Play it through once (a few waves, a Last Train, a daily run, a gamepad if you use one)
- [ ] Optional: ask Codex to export the old `scores` table as a CSV and load it with Database → Import data
- [ ] Publish, then point your domain here if you have one

## Changes from the old app

- Posted scores are no longer verified by replaying the run on the server.
  The new board checks that the replay file is well formed and stores the
  score, wave, combo and kill counts the game reports. A modified game could
  post a false score.
- The station board starts empty until old scores are imported.
- Personal best scores and settings stay in each player's browser, as before;
  they are tied to the old address, so players start fresh at the new one.
