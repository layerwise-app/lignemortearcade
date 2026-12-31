/** Longest name a score can carry, on this device and on the station table. */
export const PLAYER_NAME_MAX_LENGTH = 12;

/** Name of a player who has not entered one. */
export const DEFAULT_PLAYER_NAME = 'AAA';

/** Keeps letters and digits only, upper-cased, up to the longest name allowed. Can be empty. */
export const sanitizePlayerName = (text: unknown): string =>
  String(text || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, PLAYER_NAME_MAX_LENGTH);

/** The name to store and show: the sanitized text, or the default when nothing is left of it. */
export const playerNameOrDefault = (text: unknown): string => sanitizePlayerName(text) || DEFAULT_PLAYER_NAME;
