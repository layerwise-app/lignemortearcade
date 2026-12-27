import { createFileRoute } from '@tanstack/react-router';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { db } from '~/db';
import { scores } from '~/db/schema';
import {
  REPLAY_FRAME_FIELD_COUNT,
  REPLAY_MAX_BYTES,
  formatUtcDay,
  isValidReplayBuffer,
  isValidUtcDay
} from '~/game/core/daily-challenge-replay-codec';

// The station high-score board the game reads and posts to.
// GET  /api/scores[?day=YYYY-MM-DD] -> { protocol, day?, scores: top ten }
// POST /api/scores[?day=YYYY-MM-DD] -> the same plus `rank`; the body is the
// run's replay, the result travels in X-* headers.
//
// The replay is checked for a valid structure and its length gives the run
// time. It is not re-simulated, so the score itself is taken from the client.

const PROTOCOL = 'ligne-morte-1';

const boardFilter = (day: string | null) =>
  day ? eq(scores.day, day) : isNull(scores.day);

async function board(day: string | null, extra: Record<string, unknown> = {}) {
  const rows = await db
    .select({
      name: scores.name,
      total: scores.total,
      combo: scores.combo,
      kills: scores.kills,
      headshots: scores.headshots,
      wave: scores.wave,
      seconds: scores.seconds,
      difficulty: scores.difficulty
    })
    .from(scores)
    .where(boardFilter(day))
    .orderBy(desc(scores.total), desc(scores.combo), desc(scores.wave))
    .limit(10);
  return Response.json(
    { protocol: PROTOCOL, ...(day ? { day } : {}), scores: rows, ...extra },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

/** The `day` query parameter: null for all time, undefined when malformed. */
function requestedDay(request: Request): string | null | undefined {
  const day = new URL(request.url).searchParams.get('day');
  if (day === null) return null;
  return isValidUtcDay(day) ? day : undefined;
}

const count = (value: string | null, max: number) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 && number <= max
    ? number
    : null;
};

export const Route = createFileRoute('/api/scores')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const day = requestedDay(request);
        if (day === undefined) return new Response('Bad day', { status: 400 });
        return board(day);
      },
      POST: async ({ request }) => {
        const day = requestedDay(request);
        if (day === undefined) return new Response('Bad day', { status: 400 });
        // A daily board only takes scores during its own UTC day.
        if (day && day !== formatUtcDay())
          return new Response('Day closed', { status: 410 });

        if (Number(request.headers.get('Content-Length')) > REPLAY_MAX_BYTES)
          return new Response('Replay too large', { status: 413 });
        const replay = await request.arrayBuffer();
        if (replay.byteLength > REPLAY_MAX_BYTES)
          return new Response('Replay too large', { status: 413 });

        const name = (request.headers.get('X-Player') || '')
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '')
          .slice(0, 3)
          .padEnd(3, 'A');
        const level = request.headers.get('X-Level');
        const difficulty = level === 'hard' && !day ? 'hard' : 'normal';
        const total = count(request.headers.get('X-Expected'), 1e12);
        const combo = count(request.headers.get('X-Combo'), 1e6);
        const kills = count(request.headers.get('X-Kills'), 1e6);
        const headshots = count(request.headers.get('X-Headshots'), 1e6);
        const wave = count(request.headers.get('X-Wave'), 1e5);
        if (
          !total ||
          combo === null ||
          kills === null ||
          headshots === null ||
          wave === null ||
          headshots > kills ||
          (level !== 'normal' && level !== 'hard') ||
          (day && level !== 'normal') ||
          !isValidReplayBuffer(replay)
        )
          return new Response('Unverified', { status: 422 });

        const frames = new Float64Array(replay);
        let duration = 0;
        for (let i = 0; i < frames.length; i += REPLAY_FRAME_FIELD_COUNT)
          duration += frames[i];

        await db.insert(scores).values({
          day,
          name,
          total,
          combo,
          kills,
          headshots,
          wave,
          seconds: Math.floor(duration),
          difficulty
        });
        const [{ better }] = await db
          .select({ better: sql<number>`count(*)` })
          .from(scores)
          .where(and(boardFilter(day), gt(scores.total, total)));
        return board(day, { rank: better + 1 });
      }
    }
  }
});
