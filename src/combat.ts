import * as THREE from 'three';
import type { RingAnnouncer } from './announcer';
import { RING_HALF_X } from './arena';
import type { SoundEngine } from './audio';
import { FIGHTERS, getArchetypeTuning, getEffectiveFighterStats } from './data';
import type { FighterAnimState, FighterModelLibrary, FighterRig } from './fighterRig';
import type {
  ArchetypeTuning,
  Difficulty,
  FighterDef,
  FighterId,
  MatchConfig,
  MatchPhase,
  MatchResult,
  SpecialStyle,
  UpgradeLevels,
} from './types';
import type { CombatVFX } from './vfx';

export type TouchAction = 'left' | 'right' | 'jump' | 'block' | 'light' | 'heavy' | 'special';

export interface FighterInput {
  left: boolean;
  right: boolean;
  jump: boolean;
  block: boolean;
  light: boolean;
  heavy: boolean;
  special: boolean;
  dash: -1 | 0 | 1;
}

export interface Combatant {
  slot: 'p1' | 'p2';
  id: FighterId;
  def: FighterDef;
  tuning: ArchetypeTuning;
  displayName: string;
  rig: FighterRig;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  hp: number;
  maxHp: number;
  special: number; // 0..100
  attackMult: number;
  speedMult: number;
  defenseReduction: number;
  specialGainMult: number;
  specialDmgMult: number;

  state: FighterAnimState;
  stateTimer: number;
  stateDuration: number;
  attackHitApplied: boolean;
  specialHitIndex: number;
  specialTrailTimer: number;
  specialWaveFired: boolean;
  dashWarped: boolean;
  dashCooldown: number;
  dashDir: 1 | -1;
  dashTrailTimer: number;
  lastTapDir: -1 | 0 | 1;
  lastTapTimer: number;
  prevLeft: boolean;
  prevRight: boolean;
  wasAirborne: boolean;
  comboCount: number;
  comboTimer: number;
  cooldown: number;
  ropeBounceCooldown: number;
  aiThinkTimer: number;
  aiAction: 'approach' | 'retreat' | 'block' | 'idle';
}

interface ActiveEnergyWave {
  owner: 'p1' | 'p2';
  x: number;
  y: number;
  vx: number;
  facing: 1 | -1;
  damage: number;
  colorHex: number;
  life: number;
  groundWave: boolean;
  hitApplied: boolean;
  trailTimer: number;
}

export interface CinematicEvent {
  type: 'ko_impact' | 'victory_start';
  winnerSlot: 'p1' | 'p2';
  winnerName: string;
  winnerArchetype: string;
  loserName: string;
  accentHex: string;
  koType: 'KO' | 'TIME';
}

export interface CombatCallbacks {
  onHudUpdate: (hud: CombatHudSnapshot) => void;
  onCallout: (text: string, worldX: number, worldY: number, color: string) => void;
  onRopeImpact?: (side: -1 | 1, impactY: number, intensity: number) => void;
  onCinematicEvent?: (event: CinematicEvent) => void;
  onMatchEnd: (result: MatchResult) => void;
}

export interface CombatHudSnapshot {
  p1Name: string;
  p2Name: string;
  p1Archetype: string;
  p2Archetype: string;
  p1SpecialName: string;
  p2SpecialName: string;
  p1Hp: number;
  p1MaxHp: number;
  p2Hp: number;
  p2MaxHp: number;
  p1Special: number;
  p2Special: number;
  timer: number;
  matchLabel: string;
  koActive: boolean;
}

const SPECIAL_HIT_WINDOWS: Record<SpecialStyle, number[]> = {
  flurry: [0.22, 0.48, 0.74],
  dash: [0.34, 0.58],
  slam: [0.54],
  quake: [0.30, 0.64],
  lunge: [0.34],
  uppercut: [0.28, 0.54],
};

export class CombatEngine {
  public p1: Combatant | null = null;
  public p2: Combatant | null = null;
  public active = false;
  public paused = false;
  public timer = 99;
  public shakeTime = 0;
  public shakeDuration = 0.1;
  public shakeIntensity = 0;
  public cameraPunch = 0;
  public matchPhase: MatchPhase = 'fighting';
  public timeScale = 1.0;
  public koOrigin = new THREE.Vector3();
  public koWinnerSlot: 'p1' | 'p2' | null = null;
  public koLoserSlot: 'p1' | 'p2' | null = null;
  public koPhaseTime = 0;
  public koPhaseDuration = 1.95;
  public victoryShowcaseTime = 0;
  public victoryShowcaseDuration = 1.45;
  public ropeBounceCount = 0;

  private config: MatchConfig | null = null;
  private elapsed = 0;
  private hitstop = 0;
  private hitstopSlot: 'p1' | 'p2' | null = null;
  private hitstopJitterAmp = 0.14;
  private koFinishTimer = 0;
  private koBounceCount = 0;
  private victoryVfxTimer = 0;
  private pendingKoType: 'KO' | 'TIME' = 'KO';
  private matchEnded = false;
  private activeWaves: ActiveEnergyWave[] = [];
  private dangerSurgeTriggered = { p1: false, p2: false };

  private keys = new Set<string>();
  private keyJustPressed = new Set<string>();
  private touchHeld = new Set<TouchAction>();
  private touchJustPressed = new Set<TouchAction>();
  private gpPrevButtons: boolean[] = [];

  private readonly container = new THREE.Group();

  constructor(
    scene: THREE.Scene,
    private readonly models: FighterModelLibrary,
    private readonly vfx: CombatVFX,
    private readonly audio: SoundEngine,
    private readonly announcer: RingAnnouncer,
    private readonly callbacks: CombatCallbacks
  ) {
    this.container.name = 'Combatants';
    scene.add(this.container);
    this.bindInputListeners();
  }

  public setTouchAction(action: TouchAction, pressed: boolean): void {
    if (pressed) {
      if (!this.touchHeld.has(action)) {
        this.touchJustPressed.add(action);
      }
      this.touchHeld.add(action);
    } else {
      this.touchHeld.delete(action);
    }
  }

  public clearTouchInput(): void {
    this.touchHeld.clear();
    this.touchJustPressed.clear();
  }

  private bindInputListeners(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    const code = e.code;
    if (
      this.active &&
      !this.paused &&
      ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)
    ) {
      e.preventDefault();
    }
    if (!this.keys.has(code)) {
      this.keyJustPressed.add(code);
    }
    this.keys.add(code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onWindowBlur = (): void => {
    this.keys.clear();
    this.keyJustPressed.clear();
    this.clearTouchInput();
  };

  public startMatch(
    config: MatchConfig,
    p1Upgrades: UpgradeLevels,
    p2Upgrades: UpgradeLevels
  ): void {
    this.clearMatch();
    this.config = config;
    this.active = true;
    this.paused = false;
    this.matchEnded = false;
    this.matchPhase = 'fighting';
    this.timeScale = 1.0;
    this.koOrigin.set(0, 1.2, 0);
    this.koWinnerSlot = null;
    this.koLoserSlot = null;
    this.koPhaseTime = 0;
    this.koPhaseDuration = 1.95;
    this.victoryShowcaseTime = 0;
    this.victoryShowcaseDuration = 1.45;
    this.koBounceCount = 0;
    this.victoryVfxTimer = 0;
    this.pendingKoType = 'KO';
    this.timer = 99;
    this.elapsed = 0;
    this.hitstop = 0;
    this.hitstopSlot = null;
    this.hitstopJitterAmp = 0.14;
    this.ropeBounceCount = 0;
    this.koFinishTimer = 0;
    this.shakeTime = 0;
    this.shakeDuration = 0.1;
    this.shakeIntensity = 0;
    this.cameraPunch = 0;
    this.activeWaves = [];
    this.dangerSurgeTriggered = { p1: false, p2: false };
    this.keyJustPressed.clear();
    this.clearTouchInput();
    this.vfx.clear();

    const p1Stats = getEffectiveFighterStats(config.p1Fighter, p1Upgrades);
    const p2BaseStats = getEffectiveFighterStats(config.p2Fighter, p2Upgrades);

    // Apply story or difficulty scaling to AI opponent
    let p2HpMult = 1;
    let p2AtkMult = 1;
    if (config.mode === 'story' && config.storyLevel) {
      p2HpMult = config.storyLevel.hpMult;
      p2AtkMult = config.storyLevel.atkMult;
    } else if (config.mode === 'custom_ai') {
      if (config.difficulty === 'easy') {
        p2HpMult = 0.85;
        p2AtkMult = 0.8;
      } else if (config.difficulty === 'hard') {
        p2HpMult = 1.2;
        p2AtkMult = 1.18;
      }
    }

    const p1Rig = this.models.createInstance(config.p1Fighter);
    const p2Rig = this.models.createInstance(config.p2Fighter);
    this.container.add(p1Rig.root);
    this.container.add(p2Rig.root);

    const p1Def = FIGHTERS[config.p1Fighter];
    const p2Def = FIGHTERS[config.p2Fighter];

    this.p1 = {
      slot: 'p1',
      id: config.p1Fighter,
      def: p1Def,
      tuning: getArchetypeTuning(p1Def.archetypeGroup),
      displayName: p1Def.name,
      rig: p1Rig,
      x: -2.6,
      y: 0,
      vx: 0,
      vy: 0,
      facing: 1,
      hp: p1Stats.maxHp,
      maxHp: p1Stats.maxHp,
      special: 0,
      attackMult: p1Stats.attackMult,
      speedMult: p1Stats.speedMult,
      defenseReduction: p1Stats.defenseReduction,
      specialGainMult: p1Stats.specialGainMult,
      specialDmgMult: p1Stats.specialDmgMult,
      state: 'idle',
      stateTimer: 0,
      stateDuration: 0,
      attackHitApplied: false,
      specialHitIndex: 0,
      specialTrailTimer: 0,
      specialWaveFired: false,
      dashWarped: false,
      dashCooldown: 0,
      dashDir: 1,
      dashTrailTimer: 0,
      lastTapDir: 0,
      lastTapTimer: 0,
      prevLeft: false,
      prevRight: false,
      wasAirborne: false,
      comboCount: 0,
      comboTimer: 0,
      cooldown: 0,
      ropeBounceCooldown: 0,
      aiThinkTimer: 0,
      aiAction: 'idle',
    };

    const p2MaxHp = Math.round(p2BaseStats.maxHp * p2HpMult);
    this.p2 = {
      slot: 'p2',
      id: config.p2Fighter,
      def: p2Def,
      tuning: getArchetypeTuning(p2Def.archetypeGroup),
      displayName:
        config.mode === 'story' && config.storyLevel
          ? config.storyLevel.opponentName
          : p2Def.name,
      rig: p2Rig,
      x: 2.6,
      y: 0,
      vx: 0,
      vy: 0,
      facing: -1,
      hp: p2MaxHp,
      maxHp: p2MaxHp,
      special: 0,
      attackMult: p2BaseStats.attackMult * p2AtkMult,
      speedMult: p2BaseStats.speedMult,
      defenseReduction: p2BaseStats.defenseReduction,
      specialGainMult: p2BaseStats.specialGainMult,
      specialDmgMult: p2BaseStats.specialDmgMult,
      state: 'idle',
      stateTimer: 0,
      stateDuration: 0,
      attackHitApplied: false,
      specialHitIndex: 0,
      specialTrailTimer: 0,
      specialWaveFired: false,
      dashWarped: false,
      dashCooldown: 0,
      dashDir: -1,
      dashTrailTimer: 0,
      lastTapDir: 0,
      lastTapTimer: 0,
      prevLeft: false,
      prevRight: false,
      wasAirborne: false,
      comboCount: 0,
      comboTimer: 0,
      cooldown: 0,
      ropeBounceCooldown: 0,
      aiThinkTimer: 0.25,
      aiAction: 'approach',
    };

    this.syncRigTransforms(0.016);
    this.audio.setPaused(false);
    this.audio.setCombatMode(true);
    this.audio.setHighIntensity(false);
    this.audio.resetCrowdTension();
    this.audio.playBell(2);
    this.audio.triggerCrowdCheer('small');
    this.emitHud();
  }

  public clearMatch(): void {
    this.active = false;
    this.paused = false;
    this.matchPhase = 'fighting';
    this.timeScale = 1.0;
    this.hitstop = 0;
    this.hitstopSlot = null;
    this.ropeBounceCount = 0;
    this.koWinnerSlot = null;
    this.koLoserSlot = null;
    this.activeWaves = [];
    this.clearTouchInput();
    this.audio.setCombatMode(false);
    this.audio.setPaused(false);
    this.announcer.cancel();
    if (this.p1) {
      this.container.remove(this.p1.rig.root);
      this.p1.rig.dispose();
      this.p1 = null;
    }
    if (this.p2) {
      this.container.remove(this.p2.rig.root);
      this.p2.rig.dispose();
      this.p2 = null;
    }
    this.vfx.clear();
  }

  public get hitstopRemaining(): number {
    return this.hitstop;
  }

  private triggerHitstop(duration: number, targetSlot: 'p1' | 'p2', jitterAmp = 0.14): void {
    if (duration >= this.hitstop) {
      this.hitstop = duration;
      this.hitstopSlot = targetSlot;
      this.hitstopJitterAmp = jitterAmp;
    }
  }

  private triggerShake(intensity: number, duration: number, punch = 0): void {
    if (intensity >= this.shakeIntensity || this.shakeTime <= 0) {
      this.shakeIntensity = intensity;
      this.shakeDuration = Math.max(0.05, duration);
      this.shakeTime = duration;
    }
    if (punch > this.cameraPunch) {
      this.cameraPunch = punch;
    }
  }

  /** Smooth cinematic slow-motion time-scale curve for KO finishes. */
  private computeKoTimeScale(progress: number): number {
    const t = THREE.MathUtils.clamp(progress, 0, 1);
    if (t < 0.52) {
      // Deep dramatic slow-mo right after impact as the defeated fighter launches & tumbles
      return THREE.MathUtils.lerp(0.16, 0.24, t / 0.52);
    }
    if (t < 0.84) {
      // Gradual acceleration as the fighter slams & bounces on the canvas
      const p = (t - 0.52) / 0.32;
      return THREE.MathUtils.lerp(0.24, 0.68, p * p);
    }
    // Smooth return to real-time before victory showcase
    return THREE.MathUtils.lerp(0.68, 1.0, (t - 0.84) / 0.16);
  }

  public step(dt: number): void {
    if (!this.active || this.paused || !this.p1 || !this.p2 || !this.config) return;

    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
    }
    if (this.cameraPunch > 0) {
      this.cameraPunch = Math.max(0, this.cameraPunch - dt * 5.5);
    }

    // Crisp hitstop freeze-frame: hold fighter poses with scaled impact jitter while keeping flashes & sparks alive
    if (this.hitstop > 0) {
      this.hitstop = Math.max(0, this.hitstop - dt);
      this.timeScale = 0.0;
      const jitter = (Math.random() - 0.5) * 2 * this.hitstopJitterAmp;
      this.p1.rig.setHitstopJitter(this.hitstopSlot === 'p1' ? jitter : 0);
      this.p2.rig.setHitstopJitter(this.hitstopSlot === 'p2' ? jitter : 0);
      this.vfx.update(dt * 0.82);
      this.syncRigTransforms(dt);
      return;
    }
    this.p1.rig.setHitstopJitter(0);
    this.p2.rig.setHitstopJitter(0);
    this.hitstopSlot = null;

    // Phase 1: Cinematic Slow-Motion Knockout
    if (this.matchPhase === 'ko_slowmo') {
      this.koPhaseTime += dt;
      this.koFinishTimer = Math.max(0, this.koPhaseDuration - this.koPhaseTime);
      const koProg = this.koPhaseTime / Math.max(0.01, this.koPhaseDuration);
      this.timeScale = this.computeKoTimeScale(koProg);
      const slowDt = dt * this.timeScale;

      this.elapsed += slowDt;
      this.vfx.update(dt * Math.max(0.22, this.timeScale));
      this.updatePhysicsOnly(this.p1, slowDt);
      this.updatePhysicsOnly(this.p2, slowDt);

      // Advance knocked-out collapse smoothly with the slow-motion arc
      for (const c of [this.p1, this.p2]) {
        if (c.state === 'ko') {
          c.stateTimer += slowDt * 1.95;
        } else {
          // Attacker finishes their knockout strike follow-through cleanly in slow-mo
          c.stateTimer += slowDt * 1.15;
          if (c.stateDuration > 0 && c.stateTimer >= c.stateDuration) {
            c.state = c.y > 0.02 ? 'jump' : 'idle';
            c.stateTimer = 0;
            c.stateDuration = 0;
          }
        }
      }

      this.syncRigTransforms(dt);
      this.emitHud();

      if (this.koPhaseTime >= this.koPhaseDuration) {
        this.beginVictoryShowcase('KO');
      }
      return;
    }

    // Phase 2: Dedicated Victory Celebration Showcase before results overlay slides in
    if (this.matchPhase === 'victory_showcase') {
      this.timeScale = 1.0;
      this.victoryShowcaseTime += dt;
      this.elapsed += dt;
      this.stepCelebrationFrame(dt);
      this.emitHud();

      if (this.victoryShowcaseTime >= this.victoryShowcaseDuration && !this.matchEnded) {
        this.finalizeMatch(this.pendingKoType);
      }
      return;
    }

    this.timeScale = 1.0;
    this.elapsed += dt;
    this.vfx.update(dt);

    // Countdown timer
    this.timer = Math.max(0, this.timer - dt);
    if (this.timer <= 0 && !this.matchEnded) {
      this.audio.playBell(3);
      this.beginVictoryShowcase('TIME');
      return;
    }

    // Dynamic music intensity & crowd reaction chants based on low-health drama and corner pressure
    const p1Ratio = this.p1.hp / this.p1.maxHp;
    const p2Ratio = this.p2.hp / this.p2.maxHp;
    const minHpRatio = Math.min(p1Ratio, p2Ratio);
    const lowHp = minHpRatio < 0.35;
    this.audio.setHighIntensity(lowHp);

    // One-shot crowd danger gasp/surge when a fighter drops below 15% HP
    if (p1Ratio > 0 && p1Ratio < 0.15 && !this.dangerSurgeTriggered.p1) {
      this.dangerSurgeTriggered.p1 = true;
      this.audio.triggerCrowdSurge('danger', 0.68);
    }
    if (p2Ratio > 0 && p2Ratio < 0.15 && !this.dangerSurgeTriggered.p2) {
      this.dangerSurgeTriggered.p2 = true;
      this.audio.triggerCrowdSurge('danger', 0.68);
    }

    const lowHpIntensity =
      minHpRatio >= 0.35
        ? 0
        : minHpRatio <= 0.15
          ? 1.0
          : THREE.MathUtils.clamp(((0.35 - minHpRatio) / 0.2) * 0.72, 0, 0.72);
    const dangerState = minHpRatio > 0 && minHpRatio < 0.15;
    const corneredPressure = Math.max(
      this.computeCorneredPressure(this.p1, this.p2),
      this.computeCorneredPressure(this.p2, this.p1)
    );
    this.audio.updateCrowdTension(corneredPressure, lowHpIntensity, dangerState, dt);

    const p1Input = this.readP1Input();
    const p2Input =
      this.config.mode === 'custom_2p'
        ? this.readP2Input()
        : this.computeAIInput(this.p2, this.p1, dt);

    this.updateCombatant(this.p1, this.p2, p1Input, dt);
    this.updateCombatant(this.p2, this.p1, p2Input, dt);
    this.updateEnergyWaves(dt);
    this.resolveFighterSeparation(this.p1, this.p2);

    this.keyJustPressed.clear();
    this.touchJustPressed.clear();
    this.syncRigTransforms(dt);
    this.emitHud();
  }

  private isNearRopes(c: Combatant): boolean {
    const maxX = RING_HALF_X - c.def.hitboxRadius;
    return Math.abs(c.x) >= maxX - 1.35;
  }

  /** Returns [0..1] crowd tension for a fighter pinned near either set of ropes. */
  private computeCorneredPressure(c: Combatant, opp: Combatant): number {
    const maxX = RING_HALF_X - c.def.hitboxRadius;
    const distToRope = Math.max(0, maxX - Math.abs(c.x));
    const cornerZone = 1.45;
    if (distToRope >= cornerZone) return 0;

    // 0 at outer edge of corner zone -> 1 right against the ropes
    const proximity = 1 - distToRope / cornerZone;
    const sep = Math.abs(opp.x - c.x);
    // Higher pressure when the opponent is actively boxing them into the corner
    const oppPressure = sep < 3.4 ? THREE.MathUtils.clamp(1.25 - sep / 3.4, 0.45, 1.0) : 0.32;
    const stateBoost =
      c.state === 'hurt' ? 1.3 : c.state === 'block' ? 1.15 : opp.state === 'light' || opp.state === 'heavy' || opp.state === 'special' ? 1.2 : 1.0;

    return THREE.MathUtils.clamp(proximity * oppPressure * stateBoost, 0, 1);
  }

  /** Keeps the victorious fighter's celebration & ring pyrotechnics alive while the results overlay is shown. */
  public stepPostMatch(dt: number): void {
    if (!this.p1 || !this.p2 || this.matchPhase !== 'ended') return;
    this.elapsed += dt;
    this.stepCelebrationFrame(dt);
  }

  private stepCelebrationFrame(dt: number): void {
    if (!this.p1 || !this.p2) return;
    this.vfx.update(dt);
    this.updatePhysicsOnly(this.p1, dt);
    this.updatePhysicsOnly(this.p2, dt);

    const winner = this.koWinnerSlot === 'p1' ? this.p1 : this.koWinnerSlot === 'p2' ? this.p2 : null;
    if (winner && winner.state === 'victory') {
      winner.stateTimer += dt;
      winner.vx *= Math.max(0, 1 - dt * 10);
      this.victoryVfxTimer -= dt;
      if (this.victoryVfxTimer <= 0) {
        this.victoryVfxTimer = 0.58;
        const accentHex = new THREE.Color(winner.def.accentHex).getHex();
        this.vfx.spawnVictoryBurst(winner.x, winner.y + 0.9, accentHex, 12);
      }
    }

    for (const c of [this.p1, this.p2]) {
      if (c.state === 'ko') {
        c.stateTimer += dt;
      }
    }
    this.syncRigTransforms(dt);
  }

  private readP1Input(): FighterInput {
    const inp: FighterInput = {
      left: this.keys.has('KeyA') || this.touchHeld.has('left'),
      right: this.keys.has('KeyD') || this.touchHeld.has('right'),
      jump:
        this.keyJustPressed.has('KeyW') ||
        this.keys.has('KeyW') ||
        this.touchJustPressed.has('jump') ||
        this.touchHeld.has('jump'),
      block: this.keys.has('KeyS') || this.touchHeld.has('block'),
      light:
        this.keyJustPressed.has('KeyJ') ||
        this.keyJustPressed.has('KeyF') ||
        this.touchJustPressed.has('light'),
      heavy:
        this.keyJustPressed.has('KeyK') ||
        this.keyJustPressed.has('KeyG') ||
        this.touchJustPressed.has('heavy'),
      special:
        this.keyJustPressed.has('KeyL') ||
        this.keyJustPressed.has('KeyH') ||
        this.touchJustPressed.has('special'),
      dash: 0,
    };

    // In 1P mode, also allow Arrow keys + Space for casual convenience
    const isOnePlayer = !this.config || this.config.mode !== 'custom_2p';
    if (isOnePlayer) {
      if (this.keys.has('ArrowLeft')) inp.left = true;
      if (this.keys.has('ArrowRight')) inp.right = true;
      if (this.keys.has('ArrowUp') || this.keys.has('Space')) inp.jump = true;
      if (this.keys.has('ArrowDown')) inp.block = true;
    }

    const dashKeyPressed =
      this.keyJustPressed.has('ShiftLeft') ||
      (isOnePlayer && this.keyJustPressed.has('ShiftRight'));
    if (dashKeyPressed) {
      inp.dash = inp.left && !inp.right ? -1 : inp.right && !inp.left ? 1 : (this.p1?.facing ?? 1);
    }

    // Hardware gamepad support (Gamepad 0 -> P1)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads[0];
    if (pad) {
      if (pad.axes[0] < -0.35 || pad.buttons[14]?.pressed) inp.left = true;
      if (pad.axes[0] > 0.35 || pad.buttons[15]?.pressed) inp.right = true;
      if (pad.axes[1] < -0.5 || pad.buttons[12]?.pressed || pad.buttons[0]?.pressed) inp.jump = true;
      if (pad.axes[1] > 0.45 || pad.buttons[13]?.pressed || pad.buttons[4]?.pressed) inp.block = true;

      const bLight = Boolean(pad.buttons[2]?.pressed);
      const bHeavy = Boolean(pad.buttons[1]?.pressed);
      const bSpec = Boolean(pad.buttons[3]?.pressed || pad.buttons[5]?.pressed);
      const bDash = Boolean(pad.buttons[6]?.pressed || pad.buttons[7]?.pressed);
      if (bLight && !this.gpPrevButtons[2]) inp.light = true;
      if (bHeavy && !this.gpPrevButtons[1]) inp.heavy = true;
      if (bSpec && !this.gpPrevButtons[3]) inp.special = true;
      if (bDash && !this.gpPrevButtons[6]) {
        inp.dash = inp.left && !inp.right ? -1 : inp.right && !inp.left ? 1 : (this.p1?.facing ?? 1);
      }
      this.gpPrevButtons[1] = bHeavy;
      this.gpPrevButtons[2] = bLight;
      this.gpPrevButtons[3] = bSpec;
      this.gpPrevButtons[6] = bDash;
    }

    return inp;
  }

  private readP2Input(): FighterInput {
    const left = this.keys.has('ArrowLeft');
    const right = this.keys.has('ArrowRight');
    const dashPressed =
      this.keyJustPressed.has('ShiftRight') || this.keyJustPressed.has('Numpad0');
    return {
      left,
      right,
      jump: this.keys.has('ArrowUp'),
      block: this.keys.has('ArrowDown'),
      light: this.keyJustPressed.has('Numpad1') || this.keyJustPressed.has('Comma'),
      heavy: this.keyJustPressed.has('Numpad2') || this.keyJustPressed.has('Period'),
      special: this.keyJustPressed.has('Numpad3') || this.keyJustPressed.has('Slash'),
      dash: dashPressed ? (left && !right ? -1 : right && !left ? 1 : (this.p2?.facing ?? -1)) : 0,
    };
  }

  private computeAIInput(ai: Combatant, target: Combatant, dt: number): FighterInput {
    const out: FighterInput = {
      left: false,
      right: false,
      jump: false,
      block: false,
      light: false,
      heavy: false,
      special: false,
      dash: 0,
    };

    let skill = 0.52;
    if (this.config?.mode === 'story' && this.config.storyLevel) {
      skill = this.config.storyLevel.aiSkill;
    } else if (this.config) {
      const map: Record<Difficulty, number> = { easy: 0.32, normal: 0.58, hard: 0.86 };
      skill = map[this.config.difficulty];
    }

    const dx = target.x - ai.x;
    const dist = Math.abs(dx);
    const dirToTarget: 1 | -1 = dx >= 0 ? 1 : -1;
    const isAgileArchetype =
      ai.def.archetypeGroup === 'Light' || ai.def.archetypeGroup === 'Short';
    const isHeavyArchetype =
      ai.def.archetypeGroup === 'Heavy' || ai.def.archetypeGroup === 'Wide';

    ai.aiThinkTimer -= dt;
    if (ai.aiThinkTimer <= 0) {
      ai.aiThinkTimer = 0.16 + (1 - skill) * 0.28 + Math.random() * 0.14;
      const roll = Math.random();

      if (
        (target.state === 'heavy' || target.state === 'special') &&
        dist < target.def.reach + 0.95 &&
        roll < skill * 0.72
      ) {
        if (ai.y <= 0.02 && ai.dashCooldown <= 0 && !isHeavyArchetype && Math.random() < skill * 0.34) {
          out.dash = (dirToTarget === 1 ? -1 : 1) as -1 | 1;
        } else {
          ai.aiAction = 'block';
        }
      } else if (dist > ai.def.reach * 0.92) {
        ai.aiAction = roll < 0.82 ? 'approach' : 'idle';
        // Archetype-aware forward dash to close distance cleanly
        const dashChance = isAgileArchetype ? 0.34 : isHeavyArchetype ? 0.14 : 0.22;
        if (
          ai.aiAction === 'approach' &&
          ai.y <= 0.02 &&
          ai.dashCooldown <= 0 &&
          dist > ai.def.reach + 1.25 &&
          Math.random() < dashChance * skill
        ) {
          out.dash = dirToTarget;
        }
      } else if (dist < 1.15 && roll < 0.25) {
        ai.aiAction = 'retreat';
      } else {
        ai.aiAction = roll < 0.22 ? 'block' : 'approach';
      }

      // Decide attack when in range
      if (dist <= ai.def.reach + 0.6 && ai.cooldown <= 0) {
        if (ai.special >= 100 && Math.random() < 0.55 + skill * 0.35) {
          out.special = true;
        } else if (Math.random() < 0.32 + skill * 0.45) {
          if (Math.random() < 0.42) out.heavy = true;
          else out.light = true;
        }
      } else if (dist > 2.0 && dist < 4.8 && ai.special >= 100 && Math.random() < 0.38 * skill) {
        out.special = true;
      }

      // Occasional jump over attacks or to close distance
      if (ai.y <= 0.01 && dist > 1.8 && dist < 3.6 && Math.random() < 0.08 * skill) {
        out.jump = true;
      }
    }

    if (ai.aiAction === 'approach' && dist > ai.def.reach * 0.76) {
      if (dirToTarget > 0) out.right = true;
      else out.left = true;
    } else if (ai.aiAction === 'retreat') {
      if (dirToTarget > 0) out.left = true;
      else out.right = true;
    } else if (ai.aiAction === 'block') {
      out.block = true;
    }

    return out;
  }

  private updateCombatant(c: Combatant, opp: Combatant, inp: FighterInput, dt: number): void {
    c.cooldown = Math.max(0, c.cooldown - dt);
    c.dashCooldown = Math.max(0, c.dashCooldown - dt);
    if (c.lastTapTimer > 0) {
      c.lastTapTimer = Math.max(0, c.lastTapTimer - dt);
      if (c.lastTapTimer <= 0) {
        c.lastTapDir = 0;
      }
    }
    if (c.comboTimer > 0) {
      c.comboTimer = Math.max(0, c.comboTimer - dt);
      if (c.comboTimer <= 0) {
        c.comboCount = 0;
      }
    }

    // Detect double-tap Left/Right for responsive dash on keyboard, touch, and gamepad
    let dashReq: -1 | 0 | 1 = inp.dash;
    const leftEdge = inp.left && !c.prevLeft;
    const rightEdge = inp.right && !c.prevRight;
    c.prevLeft = inp.left;
    c.prevRight = inp.right;

    if (leftEdge && !inp.right) {
      if (c.lastTapDir === -1 && c.lastTapTimer > 0) {
        dashReq = -1;
        c.lastTapDir = 0;
        c.lastTapTimer = 0;
      } else {
        c.lastTapDir = -1;
        c.lastTapTimer = 0.25;
      }
    } else if (rightEdge && !inp.left) {
      if (c.lastTapDir === 1 && c.lastTapTimer > 0) {
        dashReq = 1;
        c.lastTapDir = 0;
        c.lastTapTimer = 0;
      } else {
        c.lastTapDir = 1;
        c.lastTapTimer = 0.25;
      }
    }

    const isLocked =
      c.state === 'dash' ||
      c.state === 'light' ||
      c.state === 'heavy' ||
      c.state === 'special' ||
      c.state === 'hurt' ||
      c.state === 'ko';

    if (isLocked) {
      c.stateTimer += dt;
      const progress = c.stateTimer / Math.max(0.01, c.stateDuration);

      if (c.state === 'dash') {
        // Maintain crisp dash burst, tapering smoothly in the final 20%
        const dashSpeedScale = 1 + (c.speedMult - 1) * 0.45;
        const taper = progress > 0.8 ? 1 - ((progress - 0.8) / 0.2) * 0.55 : 1;
        c.vx = c.dashDir * c.tuning.dashSpeed * dashSpeedScale * taper;

        c.dashTrailTimer -= dt;
        if (c.dashTrailTimer <= 0 && progress < 0.85) {
          c.dashTrailTimer = 0.045;
          const accentHex = new THREE.Color(c.def.accentHex).getHex();
          this.vfx.spawnAuraTrail(
            c.x - c.dashDir * 0.3,
            c.y + 0.65,
            accentHex,
            0.55,
            -c.dashDir * 1.4,
            0.35
          );
        }

        // Allow dash-cancel into attacks after the burst peak for snappy rushdown feel
        if (progress >= 0.55 && c.cooldown <= 0) {
          if (inp.special && c.special >= 100) {
            this.beginAttack(c, 'special', opp);
            this.updatePhysicsOnly(c, dt);
            return;
          } else if (inp.heavy) {
            this.beginAttack(c, 'heavy', opp);
            this.updatePhysicsOnly(c, dt);
            return;
          } else if (inp.light) {
            this.beginAttack(c, 'light', opp);
            this.updatePhysicsOnly(c, dt);
            return;
          }
        }
      } else if (c.state === 'light' || c.state === 'heavy') {
        if (!c.attackHitApplied) {
          const hitStart = c.state === 'light' ? 0.30 : 0.46;
          if (progress >= hitStart) {
            c.attackHitApplied = true;
            this.tryLandHit(c, opp, c.state);
          }
        }
      } else if (c.state === 'special') {
        this.updateSpecialExecution(c, opp, progress, dt);
      }

      if (c.state !== 'ko' && c.stateTimer >= c.stateDuration) {
        c.state = c.y > 0.02 ? 'jump' : 'idle';
        c.stateTimer = 0;
        c.stateDuration = 0;
      }
    } else {
      // Auto-face opponent when not locked in an attack
      c.facing = opp.x >= c.x ? 1 : -1;

      // Check attacks first
      if (inp.special && c.special >= 100 && c.cooldown <= 0) {
        this.beginAttack(c, 'special', opp);
      } else if (inp.heavy && c.cooldown <= 0) {
        this.beginAttack(c, 'heavy', opp);
      } else if (inp.light && c.cooldown <= 0) {
        this.beginAttack(c, 'light', opp);
      } else if (dashReq !== 0 && c.y <= 0.04 && c.dashCooldown <= 0) {
        this.beginDash(c, dashReq);
      } else if (inp.block && c.y <= 0.02) {
        c.state = 'block';
        c.vx *= Math.max(0, 1 - dt * 16);
      } else {
        // Archetype-tuned horizontal movement & responsiveness
        const speed = c.def.moveSpeed * c.speedMult;
        let moveDir = 0;
        if (inp.left) moveDir -= 1;
        if (inp.right) moveDir += 1;

        const accel = c.y <= 0.02 ? c.tuning.groundAccel : c.tuning.airAccel;
        c.vx = THREE.MathUtils.lerp(c.vx, moveDir * speed, Math.min(1, dt * accel));

        if (inp.jump && c.y <= 0.02) {
          c.vy = c.def.jumpVel;
          c.y = 0.02;
          c.state = 'jump';
          this.audio.playJump();
        } else if (c.y > 0.02) {
          c.state = 'jump';
        } else {
          c.state = Math.abs(moveDir) > 0 ? 'walk' : 'idle';
        }
      }
    }

    this.updatePhysicsOnly(c, dt);
  }

  private beginDash(c: Combatant, dir: 1 | -1): void {
    const dashSpeedScale = 1 + (c.speedMult - 1) * 0.45;
    const cdScale = 1 / (1 + (c.speedMult - 1) * 0.35);
    c.state = 'dash';
    c.stateTimer = 0;
    c.stateDuration = c.tuning.dashDuration;
    c.dashDir = dir;
    c.dashCooldown = c.tuning.dashCooldown * cdScale;
    c.dashTrailTimer = 0;
    c.vx = dir * c.tuning.dashSpeed * dashSpeedScale;

    const accentHex = new THREE.Color(c.def.accentHex).getHex();
    this.vfx.spawnAuraTrail(c.x - dir * 0.25, 0.35, accentHex, 0.72, -dir * 2.2, 0.5);
    if (c.def.weight >= 1.35) {
      this.vfx.spawnShockwave(c.x, 0.06, 0xcbd5e1, 1.9, true);
    }
    this.audio.playWhoosh('light');
  }

  private beginAttack(c: Combatant, kind: 'light' | 'heavy' | 'special', opp: Combatant): void {
    c.state = kind;
    c.stateTimer = 0;
    c.attackHitApplied = false;
    c.specialHitIndex = 0;
    c.specialTrailTimer = 0;
    c.specialWaveFired = false;
    c.dashWarped = false;
    c.facing = opp.x >= c.x ? 1 : -1;

    if (kind === 'light') {
      c.stateDuration = c.def.lightDuration;
      c.cooldown = c.def.lightDuration + c.tuning.lightRecovery;
      c.vx = c.facing * c.tuning.lightLunge;
      this.audio.playWhoosh('light');
    } else if (kind === 'heavy') {
      c.stateDuration = c.def.heavyDuration;
      c.cooldown = c.def.heavyDuration + c.tuning.heavyRecovery;
      c.vx = c.facing * c.tuning.heavyLunge;
      this.audio.playWhoosh('heavy');
    } else {
      c.special = 0;
      c.stateDuration = c.def.specialDuration;
      c.cooldown = c.def.specialDuration + c.tuning.specialRecovery;

      const style = c.def.specialStyle;
      const accentHex = new THREE.Color(c.def.accentHex).getHex();

      if (style === 'flurry') {
        c.vx = c.facing * 11.8;
      } else if (style === 'dash') {
        // Brief crouch-charge before warp blitz
        c.vx = c.facing * 2.5;
        c.vy = 1.6;
      } else if (style === 'slam') {
        c.vx = c.facing * 5.2;
        c.vy = 7.4;
      } else if (style === 'quake') {
        c.vx = c.facing * 8.6;
        c.vy = 1.8;
      } else if (style === 'lunge') {
        c.vx = c.facing * 12.2;
        c.vy = 4.5;
      } else {
        // uppercut: evasive forward slip + rising launch
        c.vx = c.facing * 8.8;
        c.vy = 8.4;
      }

      this.audio.playSpecialActivate(style);
      c.rig.triggerFlash(accentHex, 0.24, 1.7);
      c.rig.triggerImpactSquash(0.16);
      this.vfx.spawnShockwave(c.x, c.y + 1.0, accentHex, 3.6, false);
      this.vfx.spawnImpactFlash(c.x, c.y + 1.05, accentHex, 1.8, 0.12);
      this.callbacks.onCallout(c.def.specialName.toUpperCase() + '!', c.x, c.y + 2.45, c.def.accentHex);
    }
  }

  private updateSpecialExecution(c: Combatant, opp: Combatant, progress: number, dt: number): void {
    const style = c.def.specialStyle;
    const accentHex = new THREE.Color(c.def.accentHex).getHex();

    // Emit glowing aura trail during special movement
    c.specialTrailTimer -= dt;
    if (c.specialTrailTimer <= 0 && progress < 0.82) {
      c.specialTrailTimer = style === 'flurry' || style === 'dash' ? 0.032 : 0.05;
      this.vfx.spawnAuraTrail(
        c.x - c.facing * 0.25,
        c.y + 1.0 + (Math.random() - 0.5) * 0.5,
        accentHex,
        style === 'slam' || style === 'quake' ? 1.25 : 0.9,
        -c.facing * 1.6,
        style === 'uppercut' ? -1.4 : 0.9
      );
    }

    // Style-specific mid-animation motion & signature visuals
    if (style === 'dash' && !c.dashWarped && progress >= 0.18) {
      c.dashWarped = true;
      // Warp/teleport blitz right toward the rival, scaled by archetype dash range
      const startX = c.x;
      const distToOpp = opp.x - c.x;
      const maxWarp = 3.2 + c.tuning.dashSpeed * c.tuning.dashDuration * 0.45;
      const desiredOffset = c.facing * (c.def.hitboxRadius + opp.def.hitboxRadius + 0.55);
      const targetX =
        Math.abs(distToOpp) <= maxWarp + 1.2
          ? opp.x - desiredOffset
          : c.x + c.facing * maxWarp;
      const maxX = RING_HALF_X - c.def.hitboxRadius;
      c.x = THREE.MathUtils.clamp(targetX, -maxX, maxX);
      c.vx = c.facing * 11.5;

      // Spawn warp trail orbs between start and arrival
      for (let i = 0; i < 4; i++) {
        const lx = THREE.MathUtils.lerp(startX, c.x, i / 3);
        this.vfx.spawnAuraTrail(lx, c.y + 1.05, accentHex, 1.15, 0, 0.5);
      }
      this.vfx.spawnShockwave(c.x, c.y + 1.0, accentHex, 3.0, false);
    } else if (style === 'slam' && progress >= 0.44 && progress < 0.58) {
      // Accelerated downward slam drop
      c.vy = Math.min(c.vy, -18);
    } else if (style === 'flurry' && progress > 0.15 && progress < 0.78) {
      // Sustained forward pressure during cyclone flurry
      c.vx = c.facing * 6.5;
    }

    // Traveling shockwave projectile for Lunge (sonic crescent) and Quake (ground shockwave)
    if ((style === 'lunge' && progress >= 0.34) || (style === 'quake' && progress >= 0.62)) {
      if (!c.specialWaveFired) {
        c.specialWaveFired = true;
        const isGround = style === 'quake';
        const waveDmg = Math.round(
          c.def.specialDamage * c.attackMult * c.specialDmgMult * (isGround ? 0.42 : 0.48)
        );
        this.activeWaves.push({
          owner: c.slot,
          x: c.x + c.facing * 0.9,
          y: isGround ? 0.25 : c.y + 1.15,
          vx: c.facing * (isGround ? 11.5 : 14.5),
          facing: c.facing,
          damage: waveDmg,
          colorHex: accentHex,
          life: 0.48,
          groundWave: isGround,
          hitApplied: false,
          trailTimer: 0,
        });
        this.vfx.spawnShockwave(
          c.x + c.facing * 0.85,
          isGround ? 0.08 : c.y + 1.15,
          accentHex,
          isGround ? 4.8 : 3.8,
          isGround
        );
      }
    }

    // Multi-hit / scheduled special hit windows
    const schedule = SPECIAL_HIT_WINDOWS[style];
    if (c.specialHitIndex < schedule.length && progress >= schedule[c.specialHitIndex]) {
      const hitIdx = c.specialHitIndex;
      const totalHits = schedule.length;
      const isFinalHit = hitIdx === totalHits - 1;
      c.specialHitIndex++;

      // For Slam, always erupt the seismic ground shockwave on impact frame even if opponent jumped
      if (style === 'slam' && isFinalHit) {
        this.vfx.spawnShockwave(c.x + c.facing * 0.6, 0.06, accentHex, 6.4, true);
        this.vfx.spawnShockwave(c.x + c.facing * 0.6, 0.12, 0xffffff, 4.2, true);
        this.vfx.spawnHitSparks(c.x + c.facing * 0.6, 0.2, accentHex, 18, 9.5, c.facing);
        this.audio.playLand(true);
        this.triggerShake(0.36, 0.28, 1.4);
      }

      const dmgShare = totalHits === 1 ? 1.0 : isFinalHit ? 0.48 : 0.52 / (totalHits - 1);
      this.tryLandHit(c, opp, 'special', dmgShare, isFinalHit, hitIdx);
    }
  }

  private updateEnergyWaves(dt: number): void {
    if (!this.p1 || !this.p2 || this.activeWaves.length === 0) return;

    for (let i = this.activeWaves.length - 1; i >= 0; i--) {
      const w = this.activeWaves[i];
      w.life -= dt;
      w.x += w.vx * dt;
      w.trailTimer -= dt;

      if (w.trailTimer <= 0) {
        w.trailTimer = 0.04;
        this.vfx.spawnAuraTrail(w.x, w.y, w.colorHex, w.groundWave ? 1.05 : 0.85, -w.facing * 1.5, 1.2);
        if (w.groundWave) {
          this.vfx.spawnShockwave(w.x, 0.06, w.colorHex, 2.2, true);
        }
      }

      const attacker = w.owner === 'p1' ? this.p1 : this.p2;
      const defender = w.owner === 'p1' ? this.p2 : this.p1;

      if (!w.hitApplied && defender.state !== 'ko' && this.koFinishTimer <= 0 && !this.matchEnded) {
        const dx = Math.abs(defender.x - w.x);
        const dy = w.groundWave ? defender.y : Math.abs(defender.y + 1.0 - w.y);
        if (dx <= defender.def.hitboxRadius + 0.65 && dy <= (w.groundWave ? 0.85 : 1.35)) {
          w.hitApplied = true;
          this.applySpecialWaveHit(attacker, defender, w);
          w.life = 0;
        }
      }

      if (w.life <= 0 || Math.abs(w.x) > RING_HALF_X + 0.5) {
        this.activeWaves.splice(i, 1);
      }
    }
  }

  private applySpecialWaveHit(attacker: Combatant, defender: Combatant, w: ActiveEnergyWave): void {
    const defMult = 1 - defender.defenseReduction;
    const finalDamage = Math.max(1, Math.round(w.damage * defMult));
    defender.hp = Math.max(0, defender.hp - finalDamage);
    defender.vx = (w.facing * 10.5) / defender.def.weight;
    defender.vy = w.groundWave ? 6.2 : 4.6;
    defender.state = 'hurt';
    defender.stateTimer = 0;
    defender.stateDuration = 0.38;
    defender.rig.triggerFlash(w.colorHex, 0.2, 2.0);
    defender.rig.triggerImpactSquash(0.2);

    this.vfx.spawnHitSparks(defender.x, defender.y + 1.1, w.colorHex, 18, 9.5, w.facing);
    this.vfx.spawnImpactFlash(defender.x, defender.y + 1.1, 0xffffff, 2.4, 0.11);
    this.vfx.spawnShockwave(defender.x, w.groundWave ? 0.08 : defender.y + 1.1, w.colorHex, 4.4, w.groundWave);

    this.triggerHitstop(0.085, defender.slot, 0.16);
    this.triggerShake(0.32, 0.24, 1.5);
    this.audio.playHit('special', true, 1.05);
    this.audio.triggerCrowdSurge('knockdown', 0.56);
    this.callbacks.onCallout(`-${finalDamage}`, defender.x, defender.y + 2.15, '#fde047');

    if (defender.hp > 0) {
      if (defender.hp / defender.maxHp < 0.28) {
        this.announcer.announceLowHpDanger(defender.slot, defender.displayName);
      } else {
        this.announcer.announceKnockdown(defender.displayName, true);
      }
    }

    this.checkKO(attacker, defender, defender.x, defender.y + 1.15);
  }

  private hasStartupInvulnerability(c: Combatant): boolean {
    if (c.state !== 'special') return false;
    const prog = c.stateTimer / Math.max(0.01, c.stateDuration);
    return (c.def.specialStyle === 'dash' && prog < 0.24) || (c.def.specialStyle === 'uppercut' && prog < 0.2);
  }

  private hasSuperArmor(c: Combatant): boolean {
    if (c.state !== 'special') return false;
    return c.def.specialStyle === 'slam' || c.def.specialStyle === 'quake';
  }

  private tryLandHit(
    attacker: Combatant,
    defender: Combatant,
    kind: 'light' | 'heavy' | 'special',
    damageShare = 1.0,
    isFinalSpecialHit = true,
    specialHitIndex = 0
  ): void {
    if (defender.state === 'ko' || this.koFinishTimer > 0 || this.matchEnded) return;
    if (this.hasStartupInvulnerability(defender)) return;

    const style = attacker.def.specialStyle;
    let extraReach = kind === 'heavy' ? 0.34 : 0.08;
    let maxHeightDiff = 1.8;
    if (kind === 'special') {
      if (style === 'slam') {
        extraReach = 2.15; // Wide seismic ground shockwave
        maxHeightDiff = 2.0;
      } else if (style === 'lunge' || style === 'dash') {
        extraReach = 1.45;
      } else if (style === 'quake') {
        extraReach = 1.35;
      } else if (style === 'uppercut') {
        extraReach = 1.05;
        maxHeightDiff = 2.6;
      } else {
        extraReach = 1.15;
      }
    }

    const reach = attacker.def.reach + extraReach + defender.def.hitboxRadius;
    const dx = defender.x - attacker.x;
    const facingMatch = (style === 'slam' && kind === 'special') || dx * attacker.facing >= -0.45;
    const distX = Math.abs(dx);
    const distY = Math.abs(defender.y - attacker.y);

    if (!facingMatch || distX > reach || distY > maxHeightDiff) return;

    const rawDamage =
      kind === 'light'
        ? attacker.def.lightDamage * attacker.attackMult
        : kind === 'heavy'
          ? attacker.def.heavyDamage * attacker.attackMult
          : attacker.def.specialDamage * attacker.attackMult * attacker.specialDmgMult * damageShare;

    const blocked = defender.state === 'block' && kind !== 'special';
    const defMult = 1 - defender.defenseReduction;
    const finalDamage = Math.max(
      1,
      Math.round(rawDamage * defMult * (blocked ? 0.26 : 1.0))
    );

    defender.hp = Math.max(0, defender.hp - finalDamage);

    // Special meter gain
    if (kind !== 'special') {
      attacker.special = Math.min(
        100,
        attacker.special + (kind === 'light' ? 14 : 25) * attacker.specialGainMult
      );
    }
    defender.special = Math.min(
      100,
      defender.special + (blocked ? 10 : 18) * defender.specialGainMult
    );

    const hitX = (attacker.x + defender.x) * 0.5;
    const hitY = Math.max(0.85, Math.min(attacker.y, defender.y) + 1.25);
    const isHeavyFighter =
      attacker.def.archetypeGroup === 'Heavy' || attacker.def.archetypeGroup === 'Wide';

    if (blocked) {
      defender.vx = (attacker.facing * (kind === 'heavy' ? 4.4 : 2.1)) / Math.sqrt(defender.def.weight);
      defender.rig.triggerFlash(0x38bdf8, 0.12, 1.3);
      defender.rig.triggerImpactSquash(0.08);
      this.vfx.spawnHitSparks(hitX, hitY, 0x38bdf8, kind === 'heavy' ? 10 : 6, 5.5, attacker.facing);
      this.vfx.spawnImpactFlash(hitX, hitY, 0x38bdf8, 1.15, 0.08);
      this.audio.playBlock(kind === 'heavy');
      this.triggerHitstop(kind === 'heavy' ? 0.045 : 0.02, defender.slot, kind === 'heavy' ? 0.08 : 0.04);
      this.triggerShake(kind === 'heavy' ? 0.12 : 0.05, 0.09);
      if (this.isNearRopes(defender)) {
        this.audio.triggerCrowdSurge('corner_hit', kind === 'heavy' ? 0.30 : 0.20);
      }
      this.callbacks.onCallout('BLOCKED', defender.x, defender.y + 2.15, '#38bdf8');
    } else {
      // Track combo count for the attacker
      attacker.comboCount += 1;
      attacker.comboTimer = 1.65;

      const kbBase =
        kind === 'light'
          ? 4.8
          : kind === 'heavy'
            ? isHeavyFighter
              ? 11.4
              : 9.4
            : isFinalSpecialHit
              ? 13.8
              : 4.5;

      const armored = this.hasSuperArmor(defender) && kind === 'light';
      if (!armored) {
        defender.vx = (attacker.facing * kbBase) / defender.def.weight;
        if (kind === 'special') {
          if (style === 'uppercut') {
            defender.vy = isFinalSpecialHit ? 9.8 : 5.2;
          } else if (style === 'slam' || style === 'quake') {
            defender.vy = isFinalSpecialHit ? 8.6 : 3.2;
          } else {
            defender.vy = isFinalSpecialHit ? 6.8 : 2.2;
          }
        } else if (kind === 'heavy') {
          defender.vy = isHeavyFighter ? 5.6 : 2.8;
        }
        defender.state = 'hurt';
        defender.stateTimer = 0;
        defender.stateDuration =
          kind === 'light'
            ? 0.22
            : kind === 'heavy'
              ? 0.38
              : isFinalSpecialHit
                ? 0.52
                : 0.26;
      }

      const flashColor = kind === 'special' ? 0xfef08a : kind === 'heavy' ? 0xff6b35 : 0xff4444;
      const flashDur = kind === 'special' ? 0.22 : kind === 'heavy' ? 0.18 : 0.12;
      const flashPeak = kind === 'special' ? 2.3 : kind === 'heavy' ? 1.9 : 1.35;
      defender.rig.triggerFlash(flashColor, flashDur, flashPeak);
      defender.rig.triggerImpactSquash(
        kind === 'special' ? 0.24 : kind === 'heavy' ? 0.18 : 0.10
      );

      const sparkColor =
        kind === 'special'
          ? new THREE.Color(attacker.def.accentHex).getHex()
          : kind === 'heavy'
            ? 0xf97316
            : 0xfef08a;

      const sparkCount = kind === 'light' ? 10 : kind === 'heavy' ? 18 : isFinalSpecialHit ? 28 : 14;
      const sparkSpeed = kind === 'light' ? 7.8 : kind === 'heavy' ? 10.5 : 12.8;
      this.vfx.spawnHitSparks(hitX, hitY, sparkColor, sparkCount, sparkSpeed, attacker.facing);
      this.vfx.spawnImpactFlash(
        hitX,
        hitY,
        kind === 'special' ? 0xffffff : sparkColor,
        kind === 'special' ? 2.8 : kind === 'heavy' ? 2.0 : 1.15,
        kind === 'special' ? 0.13 : 0.09
      );

      const isGroundShock = kind === 'special' && (style === 'slam' || style === 'quake');
      if (kind === 'special') {
        this.vfx.spawnShockwave(
          hitX,
          isGroundShock ? 0.06 : hitY,
          sparkColor,
          isFinalSpecialHit ? 5.8 : 3.2,
          isGroundShock
        );
        this.triggerHitstop(
          isFinalSpecialHit ? 0.135 : 0.045,
          defender.slot,
          isFinalSpecialHit ? 0.22 : 0.11
        );
        this.triggerShake(isFinalSpecialHit ? 0.48 : 0.22, isFinalSpecialHit ? 0.36 : 0.14, isFinalSpecialHit ? 2.4 : 0.8);
      } else if (kind === 'heavy') {
        this.vfx.spawnShockwave(hitX, hitY, sparkColor, isHeavyFighter ? 3.8 : 3.1, false);
        this.triggerHitstop(
          isHeavyFighter ? 0.098 : 0.08,
          defender.slot,
          isHeavyFighter ? 0.17 : 0.14
        );
        this.triggerShake(isHeavyFighter ? 0.32 : 0.24, 0.22, isHeavyFighter ? 1.6 : 1.1);
      } else {
        this.triggerHitstop(
          isHeavyFighter ? 0.04 : 0.032,
          defender.slot,
          isHeavyFighter ? 0.08 : 0.06
        );
        this.triggerShake(0.09, 0.09, 0.35);
      }

      const pitchBoost = kind === 'special' ? 1.0 + specialHitIndex * 0.12 : 1.0;
      this.audio.playHit(kind, isHeavyFighter, pitchBoost);

      // Excite the stadium crowd on big hits, knockdowns, combos & cornered pressure
      const isKnockdownHit =
        (kind === 'special' && isFinalSpecialHit) ||
        (kind === 'heavy' && (isHeavyFighter || defender.vy >= 5.0));

      if (kind === 'special' && isFinalSpecialHit) {
        this.audio.triggerCrowdCheer('big');
      } else if (kind === 'heavy') {
        this.audio.triggerCrowdCheer(isHeavyFighter ? 'big' : 'small');
      } else if (attacker.comboCount >= 3) {
        this.audio.triggerCrowdCheer('small');
      }

      if (isKnockdownHit) {
        this.audio.triggerCrowdSurge('knockdown', kind === 'special' ? 0.68 : 0.48);
      } else if (attacker.comboCount >= 3) {
        this.audio.triggerCrowdSurge('combo', Math.min(0.62, 0.30 + attacker.comboCount * 0.07));
      } else if (this.isNearRopes(defender)) {
        this.audio.triggerCrowdSurge('corner_hit', kind === 'heavy' ? 0.42 : 0.28);
      }

      const comboLabel = attacker.comboCount >= 2 ? ` • ${attacker.comboCount} HIT!` : '';
      this.callbacks.onCallout(
        `-${finalDamage}${comboLabel}`,
        defender.x,
        defender.y + 2.15,
        kind === 'special' ? '#fde047' : kind === 'heavy' ? '#fb923c' : '#ffffff'
      );

      // Dynamic ring announcer callouts on mid-fight hype moments (throttled inside RingAnnouncer)
      if (defender.hp > 0) {
        if (defender.hp / defender.maxHp < 0.28) {
          this.announcer.announceLowHpDanger(defender.slot, defender.displayName);
        } else if (attacker.comboCount === 3 || attacker.comboCount === 5) {
          this.announcer.announceCombo(attacker.displayName, attacker.comboCount);
        } else if (
          (kind === 'special' && isFinalSpecialHit) ||
          (kind === 'heavy' && (isHeavyFighter || defender.vy >= 5.0))
        ) {
          this.announcer.announceKnockdown(defender.displayName, kind === 'special');
        }
      }
    }

    this.checkKO(attacker, defender, hitX, hitY);
  }

  private checkKO(attacker: Combatant, defender: Combatant, hitX: number, hitY: number): void {
    if (defender.hp > 0 || this.matchPhase !== 'fighting' || this.matchEnded) return;

    this.matchPhase = 'ko_slowmo';
    this.pendingKoType = 'KO';
    this.koPhaseTime = 0;
    this.koPhaseDuration = 1.95;
    this.koFinishTimer = this.koPhaseDuration;
    this.koBounceCount = 0;
    this.koWinnerSlot = attacker.slot;
    this.koLoserSlot = defender.slot;
    this.koOrigin.set(hitX, hitY, 0);

    // Clear any lingering projectiles so the slow-motion KO stays clean
    this.activeWaves = [];

    // Defeated fighter launches backward and collapses onto the canvas
    defender.state = 'ko';
    defender.stateTimer = 0;
    defender.stateDuration = 1.32;
    defender.vx = attacker.facing * 10.6;
    defender.vy = 6.9;
    defender.rig.triggerFlash(0xffffff, 0.34, 2.8);
    defender.rig.triggerImpactSquash(0.26);

    // Dramatic freeze-frame hitstop + heavy shake + layered impact VFX
    this.triggerHitstop(0.22, defender.slot, 0.25);
    this.triggerShake(0.68, 0.56, 3.6);

    const accentHex = new THREE.Color(attacker.def.accentHex).getHex();
    this.vfx.spawnImpactFlash(hitX, hitY, 0xffffff, 3.8, 0.18);
    this.vfx.spawnShockwave(hitX, hitY, 0xef4444, 7.2, false);
    this.vfx.spawnShockwave(hitX, hitY, 0xfacc15, 5.0, false);
    this.vfx.spawnHitSparks(hitX, hitY, 0xfacc15, 22, 13.5, attacker.facing);
    this.vfx.spawnHitSparks(hitX, hitY, accentHex, 14, 10.5, -attacker.facing);

    this.audio.playKO();
    this.announcer.announceKO(defender.displayName);
    this.callbacks.onCinematicEvent?.({
      type: 'ko_impact',
      winnerSlot: attacker.slot,
      winnerName: attacker.displayName,
      winnerArchetype: attacker.def.archetype,
      loserName: defender.displayName,
      accentHex: attacker.def.accentHex,
      koType: 'KO',
    });
  }

  private beginVictoryShowcase(koType: 'KO' | 'TIME'): void {
    if (!this.p1 || !this.p2 || this.matchEnded) return;
    this.pendingKoType = koType;
    this.matchPhase = 'victory_showcase';
    this.timeScale = 1.0;
    this.koFinishTimer = 0;
    this.victoryShowcaseTime = 0;
    this.victoryShowcaseDuration = koType === 'KO' ? 1.45 : 1.15;
    this.victoryVfxTimer = 0.05;

    const p1Ratio = this.p1.hp / this.p1.maxHp;
    const p2Ratio = this.p2.hp / this.p2.maxHp;
    const winnerSlot: 'p1' | 'p2' =
      this.koWinnerSlot ?? (p1Ratio >= p2Ratio ? 'p1' : 'p2');
    const loserSlot: 'p1' | 'p2' = winnerSlot === 'p1' ? 'p2' : 'p1';
    this.koWinnerSlot = winnerSlot;
    this.koLoserSlot = loserSlot;

    const winner = winnerSlot === 'p1' ? this.p1 : this.p2;
    const loser = loserSlot === 'p1' ? this.p1 : this.p2;

    winner.state = 'victory';
    winner.stateTimer = 0;
    winner.stateDuration = 0;
    winner.vx = 0;
    winner.vy = 0;
    winner.y = 0;

    if (koType === 'TIME' && loser.state !== 'ko') {
      loser.state = 'hurt';
      loser.stateTimer = 0.25;
      loser.stateDuration = 10;
      loser.vx = 0;
    }

    const accentHex = new THREE.Color(winner.def.accentHex).getHex();
    winner.rig.triggerFlash(accentHex, 0.26, 1.4);
    this.vfx.spawnShockwave(winner.x, 0.08, accentHex, 4.4, true);
    this.vfx.spawnVictoryBurst(winner.x, 1.1, accentHex, 18);

    this.audio.playVictoryFanfare();
    this.callbacks.onCinematicEvent?.({
      type: 'victory_start',
      winnerSlot,
      winnerName: winner.displayName,
      winnerArchetype: winner.def.archetype,
      loserName: loser.displayName,
      accentHex: winner.def.accentHex,
      koType,
    });
  }

  /** Deterministic helper for automated inspection/testing of the KO slow-mo and victory flow. */
  public forceKO(winnerSlot: 'p1' | 'p2' = 'p1'): void {
    if (!this.p1 || !this.p2 || this.matchPhase !== 'fighting' || this.matchEnded) return;
    const attacker = winnerSlot === 'p1' ? this.p1 : this.p2;
    const defender = winnerSlot === 'p1' ? this.p2 : this.p1;
    attacker.facing = defender.x >= attacker.x ? 1 : -1;
    attacker.state = 'heavy';
    attacker.stateTimer = attacker.def.heavyDuration * 0.52;
    attacker.stateDuration = attacker.def.heavyDuration;
    defender.hp = 0;
    const hitX = (attacker.x + defender.x) * 0.5;
    const hitY = Math.max(0.95, defender.y + 1.25);
    this.checkKO(attacker, defender, hitX, hitY);
    this.emitHud();
  }

  private updatePhysicsOnly(c: Combatant, dt: number): void {
    const wasAir = c.y > 0.04;
    if (c.ropeBounceCooldown > 0) {
      c.ropeBounceCooldown = Math.max(0, c.ropeBounceCooldown - dt);
    }
    c.x += c.vx * dt;
    c.y += c.vy * dt;

    if (c.y > 0) {
      c.vy -= c.def.gravity * dt;
    }
    if (c.y <= 0) {
      const impactVy = Math.abs(c.vy);
      c.y = 0;

      // Realistic canvas rebound on the defeated fighter's first KO mat impact
      if (c.state === 'ko' && wasAir && impactVy > 2.4 && this.koBounceCount === 0) {
        this.koBounceCount = 1;
        c.vy = 2.65;
        c.vx *= 0.52;
        this.audio.playLand(true);
        this.vfx.spawnShockwave(c.x, 0.06, 0xe2e8f0, 3.4, true);
        this.vfx.spawnHitSparks(c.x, 0.15, 0xfef08a, 10, 5.2, 0);
        this.triggerShake(0.24, 0.18, 0.6);
      } else {
        c.vy = 0;
        if (wasAir && impactVy > 6.5) {
          const heavyLand = c.state === 'hurt' || c.state === 'ko' || c.def.weight >= 1.35;
          this.audio.playLand(heavyLand);
          if (heavyLand) {
            this.vfx.spawnShockwave(c.x, 0.05, 0xcbd5e1, 2.4, true);
            this.triggerShake(0.14, 0.12);
          }
        }
      }

      if (
        c.state === 'hurt' ||
        c.state === 'ko' ||
        c.state === 'light' ||
        c.state === 'heavy' ||
        c.state === 'special'
      ) {
        c.vx *= Math.max(0, 1 - dt * c.tuning.groundFriction);
      }
    }

    // Ring ropes collision: bounce fighters knocked back with strong velocity, clamp normal movement cleanly
    const maxX = RING_HALF_X - c.def.hitboxRadius;
    const isKnockedBack = c.state === 'hurt' || c.state === 'ko';
    const bounceSpeedThreshold = 2.6;

    if (c.x < -maxX) {
      c.x = -maxX;
      if (isKnockedBack && c.vx < -bounceSpeedThreshold && c.ropeBounceCooldown <= 0) {
        this.applyRopeBounce(c, -1, Math.abs(c.vx));
      } else {
        c.vx = Math.max(0, c.vx);
      }
    } else if (c.x > maxX) {
      c.x = maxX;
      if (isKnockedBack && c.vx > bounceSpeedThreshold && c.ropeBounceCooldown <= 0) {
        this.applyRopeBounce(c, 1, Math.abs(c.vx));
      } else {
        c.vx = Math.min(0, c.vx);
      }
    }
  }

  private applyRopeBounce(c: Combatant, side: -1 | 1, impactSpeed: number): void {
    const intensity = THREE.MathUtils.clamp((impactSpeed - 1.5) / 7.5, 0.45, 1.35);
    const reboundSpeed = THREE.MathUtils.clamp(impactSpeed * 0.72 + 1.85, 3.8, 10.2);

    // Rebound back toward the center of the ring with a lively elastic pop
    c.vx = -side * reboundSpeed;
    c.vy = Math.max(c.vy, THREE.MathUtils.clamp(impactSpeed * 0.25 + 1.5, 2.1, 4.6));
    c.ropeBounceCooldown = 0.24;
    this.ropeBounceCount += 1;

    // Give hurt fighters a brief rebound arc so they visibly spring off the ropes
    if (c.state === 'hurt') {
      c.stateDuration = Math.max(c.stateDuration, c.stateTimer + 0.26);
    }

    const ropeX = side * (RING_HALF_X + 0.32);
    const impactY = THREE.MathUtils.clamp(c.y + 1.08, 0.65, 2.1);
    c.rig.triggerImpactSquash(Math.min(0.22, 0.08 + intensity * 0.1));
    this.callbacks.onRopeImpact?.(side, impactY, intensity);
    this.vfx.spawnRopeImpact(ropeX, impactY, side, intensity);
    this.audio.playRopeBounce(intensity);
    this.audio.triggerCrowdSurge('rope_bounce', 0.42 + intensity * 0.24);
    this.triggerShake(0.08 + intensity * 0.14, 0.14, 0.35 * intensity);
  }

  private resolveFighterSeparation(a: Combatant, b: Combatant): void {
    if (a.state === 'ko' || b.state === 'ko') return;
    if (Math.abs(a.y - b.y) > 1.35) return;

    const minDist = a.def.hitboxRadius + b.def.hitboxRadius + 0.08;
    const dx = b.x - a.x;
    const dist = Math.abs(dx);
    if (dist < minDist) {
      const push = (minDist - dist) * 0.5;
      const sign = dx >= 0 ? 1 : -1;
      a.x -= sign * push;
      b.x += sign * push;

      // Re-clamp inside ring ropes so cornered fighters never clip past the edge
      const maxA = RING_HALF_X - a.def.hitboxRadius;
      const maxB = RING_HALF_X - b.def.hitboxRadius;
      a.x = THREE.MathUtils.clamp(a.x, -maxA, maxA);
      b.x = THREE.MathUtils.clamp(b.x, -maxB, maxB);
    }
  }

  private syncRigTransforms(dt: number): void {
    if (!this.p1 || !this.p2) return;
    for (const c of [this.p1, this.p2]) {
      c.rig.root.position.set(c.x, c.y, 0);
      // For looping victory celebration, pass elapsed victory seconds; otherwise normalized [0..1] progress
      const prog =
        c.state === 'victory'
          ? c.stateTimer
          : c.stateDuration > 0
            ? Math.min(1, c.stateTimer / c.stateDuration)
            : 0;
      c.rig.updateVisual(
        dt,
        this.elapsed,
        c.state,
        prog,
        c.facing,
        c.y,
        c.special >= 100,
        false
      );
    }
  }

  private finalizeMatch(koType: 'KO' | 'TIME'): void {
    if (!this.p1 || !this.p2 || !this.config || this.matchEnded) return;
    this.matchEnded = true;
    this.active = false;
    this.matchPhase = 'ended';
    this.timeScale = 1.0;
    this.audio.setCombatMode(false);

    const p1Ratio = this.p1.hp / this.p1.maxHp;
    const p2Ratio = this.p2.hp / this.p2.maxHp;
    const winner: 'p1' | 'p2' = this.koWinnerSlot ?? (p1Ratio >= p2Ratio ? 'p1' : 'p2');
    const winnerName = winner === 'p1' ? this.p1.displayName : this.p2.displayName;

    let coinsEarned = 0;
    if (this.config.mode === 'story' && this.config.storyLevel) {
      coinsEarned =
        winner === 'p1'
          ? this.config.storyLevel.coinReward
          : Math.round(15 + this.config.storyLevel.index * 2);
    } else if (this.config.mode === 'custom_ai') {
      const diffBonus =
        this.config.difficulty === 'hard' ? 40 : this.config.difficulty === 'normal' ? 20 : 0;
      coinsEarned = winner === 'p1' ? 50 + diffBonus : 20;
    } else {
      coinsEarned = 35;
    }

    this.audio.playCoin();
    this.announcer.announceWinner(winnerName, koType);
    this.callbacks.onMatchEnd({
      winner,
      winnerName,
      mode: this.config.mode,
      coinsEarned,
      storyLevel: this.config.storyLevel,
      koType,
      p1HpRatio: p1Ratio,
      p2HpRatio: p2Ratio,
    });
  }

  private emitHud(): void {
    if (!this.p1 || !this.p2 || !this.config) return;
    const matchLabel =
      this.config.mode === 'story' && this.config.storyLevel
        ? `PART ${this.config.storyLevel.part} • LV ${this.config.storyLevel.levelInPart}`
        : this.config.mode === 'custom_2p'
          ? 'LOCAL 2-PLAYER'
          : `CUSTOM • ${this.config.difficulty.toUpperCase()}`;

    this.callbacks.onHudUpdate({
      p1Name: this.p1.displayName,
      p2Name: this.p2.displayName,
      p1Archetype: this.p1.def.archetype,
      p2Archetype: this.p2.def.archetype,
      p1SpecialName: this.p1.def.specialName,
      p2SpecialName: this.p2.def.specialName,
      p1Hp: this.p1.hp,
      p1MaxHp: this.p1.maxHp,
      p2Hp: this.p2.hp,
      p2MaxHp: this.p2.maxHp,
      p1Special: this.p1.special,
      p2Special: this.p2.special,
      timer: Math.ceil(this.timer),
      matchLabel,
      koActive: this.matchPhase !== 'fighting',
    });
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    this.clearMatch();
  }
}
