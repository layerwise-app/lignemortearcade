import { splitRoomImpulses } from './spatial-audio-acoustics';
import { SOUND_BANK_SAMPLE_RATE } from './sound-bank-slice-table';
import { CombatSoundMixer, buildDerivedSoundLibrary } from './combat-sound-mixer';

/** Sound buffers that are still loading, keyed by bank name. */
interface PendingSoundBuffers {
  vault?: Promise<AudioBuffer | null> | null;
  rooms?: Promise<any> | null;
  variations?: Promise<AudioBuffer | null> | null;
}

type SoundBankName = "foley" | "vault" | "rooms" | "variations";

/** Downloads one of the game's FLAC sound banks. */
export async function fetchSoundBankBytes(name: string): Promise<ArrayBuffer> {
  const url = new URL(`sound/${name}.flac`, document.baseURI);
  const response = await fetch(url, { priority: "low", signal: AbortSignal.timeout(18e4) });
  if (!response.ok) throw Error(`Could not load ${name} audio (HTTP ${response.status})`);
  return response.arrayBuffer();
}

/** Downloads and decodes a sound bank; the "rooms" bank is further split into room impulses. */
export async function loadDecodedSoundBank(name: string, context: BaseAudioContext): Promise<any> {
  const buffer = await context.decodeAudioData(await fetchSoundBankBytes(name));
  return name === "rooms" ? splitRoomImpulses(context, buffer) : buffer;
}

/**
 * Loads the sound library. Without a live context it decodes into offline contexts (preload
 * before the first user gesture). When `shared` is given, the slow banks are only started and
 * left in `shared` for the caller to attach later; otherwise they are awaited here.
 */
export async function loadStationSoundLibrary(liveContext: BaseAudioContext | null, shared?: PendingSoundBuffers | null): Promise<any> {
  const context: BaseAudioContext = liveContext || new OfflineAudioContext(2, 1, SOUND_BANK_SAMPLE_RATE);
  let vaultContext = context;
  if (!liveContext)
    try {
      vaultContext = new OfflineAudioContext(2, 1, 32e3);
    } catch {}
  const pending: PendingSoundBuffers = shared || {};
  const foleyDownload = fetchSoundBankBytes("foley");
  const loadVault = () => loadDecodedSoundBank("vault", vaultContext).catch(() => null);
  if (!shared) pending.vault = loadVault();
  pending.rooms ??= loadDecodedSoundBank("rooms", context).catch(() => null);
  const foleyBytes = await foleyDownload;
  pending.vault ??= loadVault();
  const foleyBuffer = await context.decodeAudioData(foleyBytes);
  pending.variations ??= loadDecodedSoundBank("variations", context).catch(() => null);
  const library = buildDerivedSoundLibrary(context, { foley: foleyBuffer });
  if (!shared) {
    library.vault = await pending.vault;
    library.rooms = await pending.rooms;
    library.variations = await pending.variations;
  }
  return library;
}

/** Attaches a late-arriving sound bank to a running audio engine, decoding it again if the preload failed. */
export async function attachLateSoundBank(engine: any, name: SoundBankName, preloaded: Promise<any> | null | undefined): Promise<void> {
  try {
    const ready = await preloaded;
    if (engine.context.state === "closed") return;
    const buffer = ready || (await loadDecodedSoundBank(name, engine.context));
    if (!buffer || engine.context.state === "closed") return;
    if (name === "variations") engine.variations = buffer;
    else if (name === "vault") engine.ambient.setBed(buffer);
    else engine.fx.setRooms(buffer);
  } catch {}
}

/**
 * Creates the game's audio facade. It starts preloading sounds immediately, creates the real
 * AudioContext on the first user gesture, and handles tab hiding and browser interruptions.
 */
export function createStationAudioController() {
  // `any` because the code also handles the non-standard "interrupted" context state.
  let context: any;
  let engine: any;
  let unlocking: Promise<boolean> | null | undefined;
  let masterVolume = 1;
  let marks: any[] = [];
  let levels: any = {};
  let pendingBuffers: any = {};
  let preload: any = loadStationSoundLibrary(null, pendingBuffers).catch(() => null);
  let pendingEvents: any;
  let interrupted = false;
  let awaitingGesture = false;
  let mode = "";

  function listenForGesture(enable: boolean): void {
    const method = enable ? "addEventListener" : "removeEventListener";
    for (const eventName of ["keydown", "pointerdown", "pointerup"]) (window as any)[method](eventName, onGesture);
  }

  function onGesture(event: Event): void {
    if (!event.isTrusted || document.hidden || navigator.userActivation?.isActive === false) return;
    listenForGesture(false);
    unlock(true);
  }

  function interrupt(): void {
    if (!engine || interrupted) return;
    interrupted = true;
    engine.interrupt();
    listenForGesture(true);
  }

  function onVisibilityChange(): void {
    if (document.hidden) {
      interrupt();
      context
        .suspend()
        .then(() => {
          if (!document.hidden && context.state === "suspended") return context.resume();
        })
        .catch(() => {});
    } else if (context.state === "suspended" || context.state === "interrupted") {
      context.resume().catch(() => {});
    }
  }

  /** True when sound can play right now; also restores the volume after an interruption. */
  function isAudible(): boolean {
    if (!engine) return false;
    if (context.state !== "running" || document.hidden) {
      interrupt();
      return false;
    }
    if (interrupted) {
      listenForGesture(false);
      interrupted = false;
      engine.volume(masterVolume);
    }
    return true;
  }

  function unlock(fromGesture = false): Promise<boolean> {
    const userActive = navigator.userActivation?.isActive;
    if (unlocking) {
      if (
        awaitingGesture &&
        userActive !== false &&
        (context?.state === "suspended" || context?.state === "interrupted")
      ) {
        awaitingGesture = false;
        context.resume().catch(() => {});
      }
      return unlocking;
    }
    awaitingGesture = !userActive;
    listenForGesture(!fromGesture && awaitingGesture);
    return (unlocking = start()
      .then((started) => {
        listenForGesture(started ? context.state !== "running" : !fromGesture);
        return started;
      })
      .finally(() => {
        unlocking = null;
      }));
  }

  async function start(): Promise<boolean> {
    try {
      if (!context) {
        context = new AudioContext({ latencyHint: "interactive" });
        document.addEventListener("visibilitychange", onVisibilityChange);
        context.onstatechange = () => {
          if (context.state === "closed") {
            listenForGesture(false);
            document.removeEventListener("visibilitychange", onVisibilityChange);
          } else if (context.state !== "running") {
            interrupt();
          }
        };
      }
      if (context.state !== "running") await context.resume();
      if (engine) return true;
      const library = (await preload) || (await loadStationSoundLibrary(context, pendingBuffers));
      engine = new CombatSoundMixer(context, library, masterVolume);
      engine.levels(levels, true);
      engine.mode = mode;
      engine.lastEvents = pendingEvents;
      engine.ambient.setMarks(marks);
      attachLateSoundBank(engine, "vault", pendingBuffers.vault);
      attachLateSoundBank(engine, "rooms", pendingBuffers.rooms);
      attachLateSoundBank(engine, "variations", pendingBuffers.variations);
      pendingBuffers = preload = pendingEvents = null;
      return true;
    } catch (error) {
      console.warn("Station audio is unavailable", error);
      return false;
    }
  }

  return {
    unlock: unlock,
    update(dt: number, game: any, nextMode: string): void {
      if (!isAudible()) {
        if (engine) {
          engine.lastEvents = game?.events;
        } else {
          pendingEvents = game?.events;
          mode = nextMode;
        }
        return;
      }
      if (nextMode === "pause" && engine.mode !== nextMode) engine.ambient.nextUpdate = 0;
      engine.update(dt, game, nextMode);
    },
    setMarks(nextMarks?: any[] | null): void {
      marks = nextMarks || [];
      engine?.ambient.setMarks(marks);
    },
    spark(position: any): void {
      if (isAudible()) engine.ambient.spark(position);
    },
    fixture(fixture: any, state: any): void {
      if (isAudible()) engine.fixture(fixture, state);
    },
    levels(nextLevels: any): void {
      levels = nextLevels;
      engine?.levels(levels);
    },
    volume(value?: number): number {
      if (Number.isFinite(value)) {
        masterVolume = Math.min(1, Math.max(0, value as number));
        if (!interrupted) engine?.volume(masterVolume);
      }
      return masterVolume;
    },
    reset(nextMode = ""): void {
      pendingEvents = null;
      mode = nextMode;
      engine?.reset(nextMode);
    },
  };
}
