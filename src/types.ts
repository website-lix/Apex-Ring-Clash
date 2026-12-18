export type FighterId =
  | 'zephyr'
  | 'vortex'
  | 'spark'
  | 'titan'
  | 'goliath'
  | 'anvil'
  | 'stride'
  | 'reacher'
  | 'apex'
  | 'blink'
  | 'pebble'
  | 'zip'
  | 'boulda'
  | 'sumox'
  | 'crater'
  | 'phantom';

export type ArchetypeCategory = 'Light' | 'Heavy' | 'Tall' | 'Short' | 'Wide' | 'Balanced';
export type SpecialStyle = 'flurry' | 'slam' | 'lunge' | 'uppercut' | 'dash' | 'quake';
export type ArenaId = 'classic' | 'underground' | 'neon' | 'rooftop' | 'dojo' | 'inferno';
export type Difficulty = 'easy' | 'normal' | 'hard';
export type StatKey = 'health' | 'attack' | 'speed' | 'defense' | 'special';
export type MatchMode = 'story' | 'custom_ai' | 'custom_2p';
export type AppScreen = 'title' | 'playing' | 'gameover';
export type MatchPhase = 'fighting' | 'ko_slowmo' | 'victory_showcase' | 'ended';

export interface InviteParams {
  p1: FighterId;
  p2: FighterId;
  arena: ArenaId;
  twoPlayer: boolean;
  difficulty?: Difficulty;
}

export interface FighterStats {
  health: number;
  attack: number;
  speed: number;
  defense: number;
  special: number;
}

export interface ArchetypeTuning {
  /** Horizontal acceleration on the ring mat (units/s^2 factor) */
  groundAccel: number;
  /** Horizontal acceleration while airborne (units/s^2 factor) */
  airAccel: number;
  /** Ground velocity decay factor during attacks/recovery */
  groundFriction: number;
  /** Dash burst velocity (world units/s) */
  dashSpeed: number;
  /** Dash active duration (seconds) */
  dashDuration: number;
  /** Minimum cooldown between dashes (seconds) */
  dashCooldown: number;
  /** Forward step velocity applied on light attacks */
  lightLunge: number;
  /** Forward step velocity applied on heavy attacks */
  heavyLunge: number;
  /** Post-animation recovery cooldown after light attacks (seconds) */
  lightRecovery: number;
  /** Post-animation recovery cooldown after heavy attacks (seconds) */
  heavyRecovery: number;
  /** Post-animation recovery cooldown after special attacks (seconds) */
  specialRecovery: number;
}

export interface FighterDef {
  id: FighterId;
  name: string;
  archetype: string;
  archetypeGroup: ArchetypeCategory;
  specialStyle: SpecialStyle;
  tagline: string;
  specialName: string;
  specialDesc: string;
  cost: number;
  accentHex: string;
  secondaryHex: string;
  modelPath: string;
  baseStats: FighterStats;
  /** World-space physics / combat traits */
  moveSpeed: number;
  jumpVel: number;
  gravity: number;
  reach: number;
  hitboxRadius: number;
  hitboxHeight: number;
  lightDamage: number;
  heavyDamage: number;
  specialDamage: number;
  lightDuration: number;
  heavyDuration: number;
  specialDuration: number;
  weight: number;
}

export interface ArenaDef {
  id: ArenaId;
  name: string;
  subtitle: string;
  accentHex: string;
  backdropPath: string;
  bgColor: number;
  fogColor: number;
  fogNear: number;
  fogFar: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  keyColor: number;
  keyIntensity: number;
  keyPos: [number, number, number];
  rimColor: number;
  rimIntensity: number;
  spotLeftColor: number;
  spotRightColor: number;
  spotIntensity: number;
  matTint: number;
  apronColor: number;
  floorColor: number;
  frontEdgeColor: number;
  frontEdgeEmissive: number;
  ropeColors: [number, number, number];
  ropeEmissive: number;
  postColors: [number, number];
  postMetalColor: number;
  postRoughness: number;
  postMetalness: number;
  backdropTint: number;
  particleColors: [number, number];
  showTruss: boolean;
  hasCage: boolean;
}

export interface StoryLevel {
  index: number; // 1..53
  part: 1 | 2 | 3 | 4;
  levelInPart: number; // 1..15 or 1..8
  title: string;
  opponentId: FighterId;
  opponentName: string;
  arenaId: ArenaId;
  hpMult: number;
  atkMult: number;
  aiSkill: number; // 0.2 .. 1.0
  coinReward: number;
  isBoss: boolean;
}

export interface UpgradeLevels {
  health: number;
  attack: number;
  speed: number;
  defense: number;
  special: number;
}

export type TouchControlsMode = 'auto' | 'on' | 'off';

export interface SettingsData {
  music: boolean;
  sfx: boolean;
  difficulty: Difficulty;
  touchControls: TouchControlsMode;
}

export interface SaveData {
  schemaVersion: number;
  coins: number;
  selectedFighter: FighterId;
  unlockedFighters: FighterId[];
  upgrades: Record<FighterId, UpgradeLevels>;
  highestUnlockedStory: number; // 1..53
  completedStoryLevels: number[];
  settings: SettingsData;
  totalWins: number;
}

export interface MatchConfig {
  mode: MatchMode;
  p1Fighter: FighterId;
  p2Fighter: FighterId;
  arenaId: ArenaId;
  storyLevel?: StoryLevel;
  difficulty: Difficulty;
}

export interface MatchResult {
  winner: 'p1' | 'p2';
  winnerName: string;
  mode: MatchMode;
  coinsEarned: number;
  storyLevel?: StoryLevel;
  koType: 'KO' | 'TIME';
  p1HpRatio: number;
  p2HpRatio: number;
}

export type CrowdChantStyle = 'none' | 'corner' | 'low_hp' | 'danger' | 'hype';

export interface CrowdDebugState {
  energy: number;
  style: CrowdChantStyle;
  surgeCount: number;
  cornered: boolean;
  lowHp: boolean;
  danger: boolean;
}

export interface GameHandle {
  state: {
    screen: AppScreen;
    matchPhase: MatchPhase;
    timeScale: number;
    winnerSlot: 'p1' | 'p2' | null;
    score: number;
    lives: number;
    coins: number;
    storyLevel: number;
    selectedFighter: FighterId;
    previewFighter: FighterId;
    arenaId: ArenaId;
    arenaCount: number;
    rosterCount: number;
    p1Hp: number;
    p2Hp: number;
    p1Special: number;
    p2Special: number;
    timer: number;
    player: { x: number; y: number; vx: number; vy: number; state: string };
    opponent: { x: number; y: number; vx: number; vy: number; state: string };
    hitstop: number;
    ropeBounces: number;
    ropeDeflection: { left: number; right: number };
    announcer: { lastLine: string; calloutCount: number; enabled: boolean };
    crowd: CrowdDebugState;
  };
  sim(seconds: number): void;
  pause(): void;
  resume(): void;
  setArena(arenaId: ArenaId): void;
  startStoryLevel(levelIndex?: number): void;
  startCustomMatch(p1?: FighterId, p2?: FighterId, arena?: ArenaId, twoPlayer?: boolean): void;
  openCustomInvite(params: InviteParams): void;
  forceKO?(winner?: 'p1' | 'p2'): void;
  returnHome(): void;
}

declare global {
  interface Window {
    game?: GameHandle;
    pillowfort?: {
      storage?: {
        get<T = unknown>(key: string, defaultValue?: T): Promise<T | null>;
        set<T>(key: string, value: T): Promise<T>;
        delete(key: string): Promise<void>;
        onAutoSave(
          callback: (reason: string) => Record<string, unknown> | unknown | void,
          options?: { intervalMs?: number; key?: string }
        ): () => void;
      };
      gamepad?: {
        setControls(controls: Record<string, unknown> | null): void;
      };
    };
  }
}
