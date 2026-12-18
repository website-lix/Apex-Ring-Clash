import { createDefaultUpgrades, FIGHTER_ORDER, MAX_STAT_LEVEL, STORY_LEVELS } from './data';
import type { FighterId, SaveData, TouchControlsMode, UpgradeLevels } from './types';

const STORAGE_KEY = 'ring_apex_clash_save_v1';

const memoryStore = new Map<string, string>();

export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    'ontouchstart' in window ||
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) ||
    Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
  );
}

export function shouldShowTouchControls(mode: TouchControlsMode): boolean {
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  return isTouchDevice();
}

function createDefaultSave(): SaveData {
  const upgrades = {} as Record<FighterId, UpgradeLevels>;
  for (const id of FIGHTER_ORDER) {
    upgrades[id] = createDefaultUpgrades();
  }
  return {
    schemaVersion: 2,
    coins: 250,
    selectedFighter: 'zephyr',
    unlockedFighters: ['zephyr', 'apex'],
    upgrades,
    highestUnlockedStory: 1,
    completedStoryLevels: [],
    settings: {
      music: true,
      sfx: true,
      difficulty: 'normal',
      touchControls: 'auto',
    },
    totalWins: 0,
  };
}

function clampLevel(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(MAX_STAT_LEVEL, Math.floor(n)));
}

function sanitizeUpgrades(raw: unknown): Record<FighterId, UpgradeLevels> {
  const result = createDefaultSave().upgrades;
  if (!raw || typeof raw !== 'object') return result;
  const obj = raw as Record<string, Record<string, unknown>>;
  for (const id of FIGHTER_ORDER) {
    const u = obj[id];
    if (u && typeof u === 'object') {
      result[id] = {
        health: clampLevel(u.health),
        attack: clampLevel(u.attack),
        speed: clampLevel(u.speed),
        defense: clampLevel(u.defense),
        special: clampLevel(u.special),
      };
    }
  }
  return result;
}

export function hydrateSave(raw: unknown): SaveData {
  const def = createDefaultSave();
  if (!raw || typeof raw !== 'object') return def;
  const r = raw as Record<string, unknown>;

  const unlocked: FighterId[] = Array.isArray(r.unlockedFighters)
    ? (r.unlockedFighters.filter((f): f is FighterId =>
        FIGHTER_ORDER.includes(f as FighterId)
      ) as FighterId[])
    : ['zephyr'];
  if (!unlocked.includes('zephyr')) unlocked.unshift('zephyr');
  if (!unlocked.includes('apex')) unlocked.push('apex');

  const selected: FighterId =
    typeof r.selectedFighter === 'string' && unlocked.includes(r.selectedFighter as FighterId)
      ? (r.selectedFighter as FighterId)
      : unlocked[0];

  const completed = Array.isArray(r.completedStoryLevels)
    ? Array.from(
        new Set(
          r.completedStoryLevels
            .map((v) => Math.floor(Number(v)))
            .filter((n) => Number.isFinite(n) && n >= 1 && n <= STORY_LEVELS.length)
        )
      )
    : [];

  const highest = Number.isFinite(Number(r.highestUnlockedStory))
    ? Math.max(1, Math.min(STORY_LEVELS.length, Math.floor(Number(r.highestUnlockedStory))))
    : 1;

  const rawSettings = (r.settings && typeof r.settings === 'object'
    ? r.settings
    : {}) as Record<string, unknown>;
  const diff = rawSettings.difficulty;
  const tc = rawSettings.touchControls;

  return {
    schemaVersion: 2,
    coins: Number.isFinite(Number(r.coins)) ? Math.max(0, Math.floor(Number(r.coins))) : def.coins,
    selectedFighter: selected,
    unlockedFighters: unlocked,
    upgrades: sanitizeUpgrades(r.upgrades),
    highestUnlockedStory: highest,
    completedStoryLevels: completed,
    settings: {
      music: typeof rawSettings.music === 'boolean' ? rawSettings.music : true,
      sfx: typeof rawSettings.sfx === 'boolean' ? rawSettings.sfx : true,
      difficulty: diff === 'easy' || diff === 'normal' || diff === 'hard' ? diff : 'normal',
      touchControls: tc === 'auto' || tc === 'on' || tc === 'off' ? tc : 'auto',
    },
    totalWins: Number.isFinite(Number(r.totalWins)) ? Math.max(0, Math.floor(Number(r.totalWins))) : 0,
  };
}

function readLocalFallback(): unknown {
  try {
    const txt = window.localStorage.getItem(STORAGE_KEY);
    return txt ? JSON.parse(txt) : null;
  } catch {
    const mem = memoryStore.get(STORAGE_KEY);
    return mem ? JSON.parse(mem) : null;
  }
}

function writeLocalFallback(data: SaveData): void {
  const serialized = JSON.stringify(data);
  try {
    window.localStorage.setItem(STORAGE_KEY, serialized);
  } catch {
    memoryStore.set(STORAGE_KEY, serialized);
  }
}

export function getInitialSaveSync(): SaveData {
  if (window.pillowfort?.storage) {
    return createDefaultSave();
  }
  return hydrateSave(readLocalFallback());
}

export async function loadSaveAsync(): Promise<SaveData> {
  const pf = window.pillowfort?.storage;
  if (pf) {
    try {
      const raw = await Promise.race([
        pf.get(STORAGE_KEY, null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 900)),
      ]);
      if (raw) return hydrateSave(raw);
    } catch {
      // Fall through to default
    }
    return createDefaultSave();
  }
  return hydrateSave(readLocalFallback());
}

export function persistSave(data: SaveData): void {
  const pf = window.pillowfort?.storage;
  if (pf) {
    void pf.set(STORAGE_KEY, data).catch(() => {
      memoryStore.set(STORAGE_KEY, JSON.stringify(data));
    });
  } else {
    writeLocalFallback(data);
  }
}

export function registerAutoSave(getSnapshot: () => SaveData): () => void {
  const pf = window.pillowfort?.storage;
  if (pf?.onAutoSave) {
    return pf.onAutoSave(() => ({ [STORAGE_KEY]: getSnapshot() }), { intervalMs: 12000 });
  }
  return () => {};
}

export function setTouchGamepadCombat(_active: boolean): void {
  // Always hide the generic platform gamepad because Ring Apex Clash renders
  // its own dedicated multi-touch fighting controls (preventing duplicate overlays).
  const gp = window.pillowfort?.gamepad;
  if (!gp) return;
  gp.setControls(null);
}
