# Ligne Morte Arcade

This is an AAA-level game. Every edit must meet AAA game quality: in how it
plays, looks, sounds, reads, and performs, and in the code behind it.

## What that means for an edit

- Nothing ships half done. No placeholder text, untranslated strings, clipped
  or overflowing labels, layout jumps, missing states, or console errors.
- Check the result in the running game, on the screens the change touches,
  before calling it done. Menus, HUD, pause, results and settings all count.
- Frame time is a feature. Nothing new allocates, measures layout, or touches
  the DOM per frame unless the value changed.
- Match the game's existing visual language, tone and wording. New UI uses the
  existing fonts, colours, spacing and motion.
- Keyboard and mouse, gamepad and touch must all work for anything
  interactive.

## Rules of this codebase

- The simulation in `src/game/core/` is deterministic: recorded demos and
  replays must play back identically. Do not change the order or value of any
  arithmetic, random draw, or simulation step there. Display-only changes
  (text, formatting) are fine.
- Every string a player can read goes through `t()` / `tn()` from
  `src/game/i18n`, and has a translation in every locale file under
  `src/game/i18n/locales/`. Run `pnpm run i18n:check` after touching text.
  Never translate values that are compared, stored, sent to the server, or
  used as ids; translate where the text is displayed.
- Verify with `pnpm run check-types` and `pnpm run build`.
