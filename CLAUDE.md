# Ligne Morte Arcade

This is an AAA-level game: a first-person shooter in one abandoned Paris Métro
station, running on a custom WebGPU renderer in the browser. Every edit must
meet AAA game quality: in how it plays, looks, sounds, reads, and performs, and
in the code behind it.

What makes it feel real is depth and consistency in a small space. An arriving
train lights the smoke, blocks light and sound, blows litter around, changes
the platform sign and unloads enemies. Prefer making one thing affect
everything it should over adding more things.

## The bar for every edit

- Nothing ships half done. No placeholder text, untranslated strings, clipped
  or overflowing labels, layout jumps, missing states, or console errors.
- Match the game's existing visual language, tone and wording. New UI uses the
  existing fonts, colours, spacing and motion.
- If the full standard doesn't fit the task, do a smaller thing completely and
  say what was left out.

### Play

- Input responds on the next simulation step. Never add delay, or animation
  that blocks aiming, moving or firing, without a gameplay reason.
- Every player action and every hit gets feedback in picture and sound, scaled
  to its weight. Hits react to body zone, direction and weapon.
- Threats are fair: the player can see or hear them coming, and enemies don't
  spawn in view when another spawn point works.
- Keyboard and mouse, gamepad and touch must all work for anything
  interactive, with the right button prompts for each.

### Picture

- Light has a visible source. New lights, emissive surfaces and moving
  occluders also take part in bounce light, shadows, reflections and fog where
  the existing ones do.
- Surfaces carry wear, dirt and moisture that fit the station. Nothing looks
  clean, flat or tiled, including the weapon and hands up close.
- The image is stable: no shimmer, ghosting, popping, z-fighting or visible
  noise, both still and in motion. Anything that moves writes motion vectors.
- Dark scenes stay dark, but enemies and exits stay readable.

### Sound

- World sounds are positioned, blocked by walls and carry the room's echo.
  Play them through the existing mixer, never directly.
- Repeated sounds need several takes, picked with `pickSoundVariation`.
- Respect the voice limit and the volume sliders. Warnings and enemy attacks
  must stay audible in a busy fight.

### Performance

- Hold 60 fps. The resolution governor lowers quality once GPU time passes
  about 14 ms, so a feature that triggers it has a visible cost.
- Nothing new allocates, measures layout, or touches the DOM per frame unless
  the value changed. Reuse scratch objects and use `setTextIfChanged`.
- Anything that accumulates (particles, decals, debris, bodies, voices) has a
  fixed capacity and recycles its oldest entries.
- Expensive effects scale through `RENDER_QUALITY_TIERS` and still look
  finished on the lowest tier.
- Assets already total about 230 MB. Justify and compress any addition.

### Interface and accessibility

- Works from small phones in landscape to ultrawide, in every language, with
  the HUD on Standard, Minimal and Hidden.
- Respects the player's settings, including Camera motion at 0 and
  `prefers-reduced-motion`. New shake, sway or flashes scale with them.
- Never relies on colour or sound alone for something the player must know.
- Changed settings keep working with preferences and scores already saved.

## Rules of this codebase

- `src/game/core/` is the simulation, `src/game/app/` is rendering, audio,
  input and UI, and `src/game/shaders/` is WGSL. The simulation reports what
  happened with `sim.emit()`; `app/` reacts and never changes game state for
  the sake of an effect.
- The simulation is deterministic: recorded demos and replays must play back
  identically. Do not change the order or value of any arithmetic, random
  draw, or simulation step there. Display-only changes (text, formatting) are
  fine. If a task needs a gameplay change, say that it breaks existing demos
  and replays, and get the user's agreement first.
- No `Math.random()` or clock time in simulation code. A new system gets its
  own `createSimRandom(seed ^ constant)`, so it can't shift another's draws.
- Every string a player can read goes through `t()` / `tn()` / `tx()` from
  `src/game/i18n`, called with string literals, and has a translation in every
  locale file under `src/game/i18n/locales/`. Never translate values that are
  compared, stored, sent to the server, or used as ids; translate where the
  text is displayed.
- New art, sound, fonts and libraries need a licence that allows commercial
  use, and an entry in `public/credits.txt` or the `CREDITS.md` beside them.
- Name constants that carry meaning, and comment the reason rather than the
  mechanics, as the existing code does.

## Before calling it done

1. Run `pnpm run check-types` and `pnpm run build`, plus
   `pnpm run i18n:check` after touching text.
2. Check the result in the running game, on the screens the change touches.
   Menus, HUD, pause, results and settings all count. For visual changes, look
   at screenshots both close up and in a busy fight.
3. Check that the console has no new warnings or errors.
4. After touching `src/game/core/`, watch the Last Train demo under Other
   modes to the end. It must still finish with 102 kills.
5. Report what you checked and what you couldn't, such as a real gamepad, a
   phone, or how something sounds. Never imply that an unchecked thing works.
