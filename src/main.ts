import * as THREE from 'three';
import { RingAnnouncer } from './announcer';
import { RingArena } from './arena';
import { SoundEngine } from './audio';
import { CombatEngine } from './combat';
import {
  ARENA_ORDER,
  createDefaultUpgrades,
  FIGHTERS,
  FIGHTER_ORDER,
  getStoryLevel,
  getUpgradeCost,
  MAX_STAT_LEVEL,
  STORY_LEVELS,
} from './data';
import { FighterModelLibrary, FighterRig } from './fighterRig';
import {
  getInitialSaveSync,
  loadSaveAsync,
  persistSave,
  registerAutoSave,
  setTouchGamepadCombat,
} from './platform';
import type {
  AppScreen,
  ArenaId,
  Difficulty,
  FighterId,
  InviteParams,
  MatchConfig,
  MatchResult,
  SaveData,
  StatKey,
  TouchControlsMode,
} from './types';
import { GameUI } from './ui';
import { CombatVFX } from './vfx';

interface FloatingCallout {
  el: HTMLDivElement;
  worldPos: THREE.Vector3;
  life: number;
  maxLife: number;
}

class RingApexClashApp {
  private readonly canvas: HTMLCanvasElement;
  private readonly uiRoot: HTMLElement;
  private readonly calloutLayer: HTMLElement;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly timer = new THREE.Timer();

  private readonly audio = new SoundEngine();
  private readonly announcer: RingAnnouncer;
  private readonly arena: RingArena;
  private readonly models = new FighterModelLibrary();
  private readonly vfx: CombatVFX;
  private readonly combat: CombatEngine;
  private readonly ui: GameUI;

  private save: SaveData = getInitialSaveSync();
  private previewFighter: FighterId = this.save.selectedFighter;
  private previewSeq = 0;
  private screen: AppScreen = 'title';
  private lastMatchConfig: MatchConfig | null = null;
  private previewRig: FighterRig | null = null;
  private previewTime = 0;
  private elapsedTime = 0;
  private accumulator = 0;
  private rafId = 0;
  private callouts: FloatingCallout[] = [];
  private projVec = new THREE.Vector3();
  private camLookTarget = new THREE.Vector3(0, 1.35, 0);
  private baseFov = 42;

  constructor() {
    this.canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    this.uiRoot = document.getElementById('ui-root') as HTMLElement;
    this.calloutLayer = document.getElementById('callout-layer') as HTMLElement;

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.2, 120);
    this.camera.position.set(0, 3.2, 11.2);
    this.camera.lookAt(0, 1.35, 0);

    this.arena = new RingArena(this.scene);
    this.vfx = new CombatVFX(this.scene);

    this.announcer = new RingAnnouncer(this.audio, (banner) => {
      this.ui.showAnnouncerBanner(banner);
    });

    this.combat = new CombatEngine(this.scene, this.models, this.vfx, this.audio, this.announcer, {
      onHudUpdate: (snap) => this.ui.updateCombatHud(snap),
      onCallout: (text, wx, wy, color) => this.spawnCallout(text, wx, wy, color),
      onRopeImpact: (side, impactY, intensity) => this.arena.triggerRopeBounce(side, impactY, intensity),
      onCinematicEvent: (ev) => this.ui.handleCinematicEvent(ev),
      onMatchEnd: (res) => this.handleMatchEnd(res),
    });

    this.ui = new GameUI(this.uiRoot, {
      onPreviewFighter: (id) => this.handlePreviewFighter(id),
      onPreviewArena: (arenaId) => this.handlePreviewArena(arenaId),
      onSelectFighter: (id) => this.selectFighter(id),
      onUnlockFighter: (id) => this.unlockFighter(id),
      onUpgradeStat: (id, stat) => this.upgradeStat(id, stat),
      onStartStoryLevel: (idx) => this.startStoryLevel(idx),
      onStartCustomMatch: (p1, p2, arena, twoP) => this.startCustomMatch(p1, p2, arena, twoP),
      onToggleMusic: (enabled) => this.toggleMusic(enabled),
      onToggleSfx: (enabled) => this.toggleSfx(enabled),
      onSetDifficulty: (diff) => this.setDifficulty(diff),
      onSetTouchControls: (mode) => this.setTouchControls(mode),
      onTouchAction: (action, pressed) => this.combat.setTouchAction(action, pressed),
      onClearTouchInput: () => this.combat.clearTouchInput(),
      onAudioUnlock: () => {
        this.audio.unlock();
        this.announcer.unlock();
      },
      onTogglePause: () => this.togglePause(),
      onRematch: () => this.rematch(),
      onReturnHome: () => this.returnHome(),
      onClickSound: () => {
        this.audio.unlock();
        this.announcer.unlock();
        this.audio.playClick();
      },
    });

    this.applyResize();
    window.addEventListener('resize', this.onResize);
    window.addEventListener('orientationchange', this.onResize);
    this.canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());

    // Reliably unlock Web Audio API & Ring Announcer on Android Chrome, iOS Safari, and desktop browsers
    const ensureAudioUnlocked = () => {
      this.audio.unlock();
      this.announcer.unlock();
      if (this.audio.isRunning()) {
        window.removeEventListener('pointerdown', ensureAudioUnlocked);
        window.removeEventListener('touchstart', ensureAudioUnlocked);
        window.removeEventListener('touchend', ensureAudioUnlocked);
        window.removeEventListener('click', ensureAudioUnlocked);
        window.removeEventListener('keydown', ensureAudioUnlocked);
      }
    };
    window.addEventListener('pointerdown', ensureAudioUnlocked, { passive: true });
    window.addEventListener('touchstart', ensureAudioUnlocked, { passive: true });
    window.addEventListener('touchend', ensureAudioUnlocked, { passive: true });
    window.addEventListener('click', ensureAudioUnlocked, { passive: true });
    window.addEventListener('keydown', ensureAudioUnlocked, { passive: true });

    // Resume audio cleanly when returning to the tab on Android Chrome
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.audio.unlock();
        this.announcer.unlock();
      } else {
        this.combat.clearTouchInput();
        this.announcer.cancel();
      }
    });

    // Escape key pauses during combat
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.screen === 'playing') {
        this.togglePause();
      }
    });

    this.registerWindowGame();
    this.ui.renderHome(this.save, this.previewFighter);
    this.startLoop();
    void this.bootAsync();
  }

  private parseInviteFromLocation(): InviteParams | null {
    try {
      const searchStr = window.location.search.startsWith('?')
        ? window.location.search.slice(1)
        : window.location.search;
      const hashRaw = window.location.hash.replace(/^#/, '');
      const hashQuery = hashRaw.includes('?') ? hashRaw.slice(hashRaw.indexOf('?') + 1) : hashRaw;

      const params = new URLSearchParams(searchStr || hashQuery);
      if (params.get('mode') !== 'custom') return null;

      const p1Raw = params.get('p1') as FighterId | null;
      const p2Raw = params.get('p2') as FighterId | null;
      const arenaRaw = params.get('arena') as ArenaId | null;
      const vsRaw = params.get('vs');
      const diffRaw = params.get('diff');

      const p1: FighterId = p1Raw && FIGHTER_ORDER.includes(p1Raw) ? p1Raw : 'zephyr';
      const p2: FighterId = p2Raw && FIGHTER_ORDER.includes(p2Raw) ? p2Raw : 'titan';
      const arena: ArenaId = arenaRaw && ARENA_ORDER.includes(arenaRaw) ? arenaRaw : 'classic';
      const twoPlayer = vsRaw ? vsRaw === '2p' : true;
      const difficulty: Difficulty | undefined =
        diffRaw === 'easy' || diffRaw === 'normal' || diffRaw === 'hard' ? diffRaw : undefined;

      return { p1, p2, arena, twoPlayer, difficulty };
    } catch {
      return null;
    }
  }

  public openCustomInvite(params: InviteParams): void {
    if (params.difficulty) {
      this.save.settings.difficulty = params.difficulty;
    }
    this.previewFighter = params.p1;
    if (this.screen === 'title') {
      this.arena.applyTheme(params.arena);
      this.spawnPreviewFighter(params.p1);
      this.ui.openCustomInvite(params, this.save, this.previewFighter);
    }
    this.updateWindowGameState();
  }

  private async bootAsync(): Promise<void> {
    const invite = this.parseInviteFromLocation();

    // Hydrate saved progress & preload all 16 fighter models resiliently
    const [loaded] = await Promise.all([loadSaveAsync(), this.models.preloadAll()]);
    this.save = loaded;
    this.previewFighter = invite ? invite.p1 : this.save.selectedFighter;
    this.audio.setMusicEnabled(this.save.settings.music);
    this.audio.setSfxEnabled(this.save.settings.sfx);
    this.announcer.setEnabled(this.save.settings.sfx);
    registerAutoSave(() => this.save);

    if (this.screen === 'title') {
      if (invite) {
        this.arena.applyTheme(invite.arena);
      } else {
        this.arena.applyTheme(getStoryLevel(this.save.highestUnlockedStory).arenaId);
      }
      this.spawnPreviewFighter(this.previewFighter);
    }

    // Warm up WebGL2 shaders & textures without ever blocking ready state on failure
    try {
      for (const tex of this.arena.getTextures()) {
        this.renderer.initTexture(tex);
      }
      await this.renderer.compileAsync(this.scene, this.camera);
    } catch (err) {
      console.warn('Shader warm-up skipped:', err);
    }

    this.ui.setReady(true);
    if (this.screen === 'title') {
      if (invite) {
        this.openCustomInvite(invite);
      } else {
        this.ui.renderHome(this.save, this.previewFighter);
      }
    }
    this.updateWindowGameState();
  }

  private spawnPreviewFighter(id: FighterId): void {
    const seq = ++this.previewSeq;
    const attach = () => {
      if (seq !== this.previewSeq || this.screen !== 'title') return;
      if (this.previewRig) {
        this.scene.remove(this.previewRig.root);
        this.previewRig.dispose();
        this.previewRig = null;
      }
      this.previewRig = this.models.createInstance(id);
      this.previewRig.root.position.set(-0.35, 0, 0.25);
      this.previewRig.model.rotation.y = 0.28;
      this.scene.add(this.previewRig.root);
    };

    if (this.models.has(id)) {
      attach();
    } else {
      void this.models.ensureLoaded(id).then(attach);
    }
  }

  private removePreviewFighter(): void {
    this.previewSeq++;
    if (this.previewRig) {
      this.scene.remove(this.previewRig.root);
      this.previewRig.dispose();
      this.previewRig = null;
    }
  }

  private handlePreviewFighter(id: FighterId): void {
    if (!FIGHTER_ORDER.includes(id)) return;
    this.previewFighter = id;
    if (this.save.unlockedFighters.includes(id)) {
      this.save.selectedFighter = id;
      persistSave(this.save);
    }
    if (this.screen === 'title') {
      this.spawnPreviewFighter(id);
      this.ui.renderHome(this.save, this.previewFighter);
    }
    this.updateWindowGameState();
  }

  private handlePreviewArena(arenaId: ArenaId): void {
    if (!ARENA_ORDER.includes(arenaId)) return;
    this.arena.applyTheme(arenaId);
    this.updateWindowGameState();
  }

  private selectFighter(id: FighterId): void {
    if (!this.save.unlockedFighters.includes(id)) return;
    this.save.selectedFighter = id;
    this.previewFighter = id;
    persistSave(this.save);
    if (this.screen === 'title') {
      this.spawnPreviewFighter(id);
      this.ui.renderHome(this.save, this.previewFighter);
    }
    this.updateWindowGameState();
  }

  private unlockFighter(id: FighterId): void {
    const def = FIGHTERS[id];
    if (this.save.unlockedFighters.includes(id) || this.save.coins < def.cost) return;
    this.audio.unlock();
    this.save.coins -= def.cost;
    this.save.unlockedFighters.push(id);
    this.save.selectedFighter = id;
    this.previewFighter = id;
    persistSave(this.save);
    this.audio.playUpgrade();
    this.spawnPreviewFighter(id);
    this.ui.renderHome(this.save, this.previewFighter);
    this.updateWindowGameState();
  }

  private upgradeStat(id: FighterId, stat: StatKey): void {
    const up = this.save.upgrades[id];
    if (!up || up[stat] >= MAX_STAT_LEVEL) return;
    const cost = getUpgradeCost(up[stat]);
    if (this.save.coins < cost) return;
    this.audio.unlock();
    this.save.coins -= cost;
    up[stat] += 1;
    persistSave(this.save);
    this.audio.playUpgrade();
    this.ui.renderHome(this.save, this.previewFighter);
    this.updateWindowGameState();
  }

  private toggleMusic(enabled: boolean): void {
    this.save.settings.music = enabled;
    this.audio.setMusicEnabled(enabled);
    persistSave(this.save);
    this.ui.renderHome(this.save, this.previewFighter);
  }

  private toggleSfx(enabled: boolean): void {
    this.save.settings.sfx = enabled;
    this.audio.setSfxEnabled(enabled);
    this.announcer.setEnabled(enabled);
    persistSave(this.save);
    this.ui.renderHome(this.save, this.previewFighter);
  }

  private setDifficulty(diff: Difficulty): void {
    this.save.settings.difficulty = diff;
    persistSave(this.save);
    this.ui.renderHome(this.save, this.previewFighter);
  }

  private setTouchControls(mode: TouchControlsMode): void {
    this.save.settings.touchControls = mode;
    persistSave(this.save);
    this.ui.renderHome(this.save, this.previewFighter);
  }

  public startStoryLevel(levelIndex?: number): void {
    const idx = levelIndex ?? this.save.highestUnlockedStory;
    const lv = getStoryLevel(idx);
    const cfg: MatchConfig = {
      mode: 'story',
      p1Fighter: this.save.selectedFighter,
      p2Fighter: lv.opponentId,
      arenaId: lv.arenaId,
      storyLevel: lv,
      difficulty: this.save.settings.difficulty,
    };
    this.beginMatch(cfg);
  }

  public startCustomMatch(
    p1?: FighterId,
    p2?: FighterId,
    arena?: ArenaId,
    twoPlayer = false
  ): void {
    const cfg: MatchConfig = {
      mode: twoPlayer ? 'custom_2p' : 'custom_ai',
      p1Fighter: p1 ?? this.save.selectedFighter,
      p2Fighter: p2 ?? 'titan',
      arenaId: arena ?? 'classic',
      difficulty: this.save.settings.difficulty,
    };
    this.beginMatch(cfg);
  }

  private beginMatch(cfg: MatchConfig): void {
    if (!this.models.has(cfg.p1Fighter) || !this.models.has(cfg.p2Fighter)) {
      void Promise.all([
        this.models.ensureLoaded(cfg.p1Fighter),
        this.models.ensureLoaded(cfg.p2Fighter),
      ]).then(() => this.beginMatchSync(cfg));
      return;
    }
    this.beginMatchSync(cfg);
  }

  private beginMatchSync(cfg: MatchConfig): void {
    this.audio.unlock();
    this.announcer.unlock();
    this.lastMatchConfig = cfg;
    this.screen = 'playing';
    this.removePreviewFighter();
    this.clearCallouts();
    this.arena.applyTheme(cfg.arenaId);
    this.arena.resetRopes();

    const p1Up = this.save.upgrades[cfg.p1Fighter] ?? createDefaultUpgrades();
    const p2Up =
      cfg.mode === 'custom_2p'
        ? this.save.upgrades[cfg.p2Fighter] ?? createDefaultUpgrades()
        : createDefaultUpgrades();

    this.combat.startMatch(cfg, p1Up, p2Up);

    const p1 = this.combat.p1!;
    const p2 = this.combat.p2!;
    const matchLabel =
      cfg.mode === 'story' && cfg.storyLevel
        ? `PART ${cfg.storyLevel.part} • LV ${cfg.storyLevel.levelInPart}`
        : cfg.mode === 'custom_2p'
          ? 'LOCAL 2-PLAYER'
          : `CUSTOM • ${cfg.difficulty.toUpperCase()}`;

    this.ui.renderCombatHud(
      {
        p1Name: p1.displayName,
        p2Name: p2.displayName,
        p1Archetype: p1.def.archetype,
        p2Archetype: p2.def.archetype,
        p1SpecialName: p1.def.specialName,
        p2SpecialName: p2.def.specialName,
        p1Hp: p1.hp,
        p1MaxHp: p1.maxHp,
        p2Hp: p2.hp,
        p2MaxHp: p2.maxHp,
        p1Special: p1.special,
        p2Special: p2.special,
        timer: Math.ceil(this.combat.timer),
        matchLabel,
        koActive: false,
      },
      cfg.mode === 'custom_2p',
      this.save.settings.touchControls
    );

    this.announcer.announceRoundStart(cfg.arenaId, matchLabel);

    setTouchGamepadCombat(false);
    this.updateWindowGameState();
  }

  private handleMatchEnd(result: MatchResult): void {
    this.screen = 'gameover';
    setTouchGamepadCombat(false);

    this.save.coins += result.coinsEarned;
    if (result.winner === 'p1') {
      this.save.totalWins += 1;
      if (result.mode === 'story' && result.storyLevel) {
        const idx = result.storyLevel.index;
        if (!this.save.completedStoryLevels.includes(idx)) {
          this.save.completedStoryLevels.push(idx);
        }
        if (idx >= this.save.highestUnlockedStory && idx < STORY_LEVELS.length) {
          this.save.highestUnlockedStory = idx + 1;
        }
      }
    }
    persistSave(this.save);
    this.ui.renderResultOverlay(result, this.save.coins);
    this.updateWindowGameState();
  }

  private togglePause(): void {
    if (this.screen !== 'playing' || this.combat.matchPhase !== 'fighting') return;
    this.combat.paused = !this.combat.paused;
    this.audio.setPaused(this.combat.paused);
    if (this.combat.paused) {
      this.announcer.cancel();
    }
    this.ui.renderPauseOverlay(this.combat.paused);
    setTouchGamepadCombat(!this.combat.paused && this.lastMatchConfig?.mode !== 'custom_2p');
  }

  private rematch(): void {
    if (this.lastMatchConfig) {
      this.beginMatch(this.lastMatchConfig);
    }
  }

  public returnHome(): void {
    this.combat.clearMatch();
    this.announcer.cancel();
    this.clearCallouts();
    this.screen = 'title';
    setTouchGamepadCombat(false);
    if (Math.abs(this.camera.fov - this.baseFov) > 0.05) {
      this.camera.fov = this.baseFov;
      this.camera.updateProjectionMatrix();
    }
    const curLv = getStoryLevel(this.save.highestUnlockedStory);
    this.arena.applyTheme(curLv.arenaId);
    this.arena.resetRopes();
    this.previewFighter = this.save.selectedFighter;
    this.spawnPreviewFighter(this.previewFighter);
    this.ui.renderHome(this.save, this.previewFighter);
    this.updateWindowGameState();
  }

  private spawnCallout(text: string, worldX: number, worldY: number, color: string): void {
    const el = document.createElement('div');
    el.className = 'callout-pop';
    el.textContent = text;
    el.style.color = color;
    this.calloutLayer.appendChild(el);
    const jitterX = text.startsWith('-') ? (Math.random() - 0.5) * 0.65 : 0;
    const jitterY = text.startsWith('-') ? Math.random() * 0.28 : 0;
    this.callouts.push({
      el,
      worldPos: new THREE.Vector3(worldX + jitterX, worldY + jitterY, 0.4),
      life: 0.72,
      maxLife: 0.72,
    });
  }

  private clearCallouts(): void {
    for (const c of this.callouts) {
      c.el.remove();
    }
    this.callouts = [];
  }

  private updateCallouts(dt: number): void {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    for (let i = this.callouts.length - 1; i >= 0; i--) {
      const c = this.callouts[i];
      c.life -= dt;
      if (c.life <= 0) {
        c.el.remove();
        this.callouts.splice(i, 1);
        continue;
      }
      c.worldPos.y += dt * 1.15;
      this.projVec.copy(c.worldPos).project(this.camera);
      const sx = (this.projVec.x * 0.5 + 0.5) * w;
      const rawSy = (-this.projVec.y * 0.5 + 0.5) * h;
      const minSy = Math.max(128, h * 0.22);
      const sy = Math.max(minSy, rawSy);
      c.el.style.left = `${sx}px`;
      c.el.style.top = `${sy}px`;
      c.el.style.opacity = String(Math.min(1, (c.life / c.maxLife) * 1.6));
    }
  }

  private startLoop(): void {
    const tick = (now: number) => {
      this.rafId = requestAnimationFrame(tick);
      this.timer.update(now);
      const dt = Math.min(0.05, this.timer.getDelta());
      this.advanceFrame(dt);
      this.renderer.render(this.scene, this.camera);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private advanceFrame(dt: number): void {
    this.elapsedTime += dt;
    this.arena.setCrowdHype(this.screen === 'playing' ? this.audio.getCrowdEnergy() : 0);
    this.arena.update(dt, this.elapsedTime);

    if (this.screen === 'title') {
      this.previewTime += dt;
      if (this.previewRig) {
        // Gentle idle showcase & slow turntable sway on the lit ring
        this.previewRig.model.rotation.y = 0.25 + Math.sin(this.previewTime * 0.85) * 0.42;
        this.previewRig.updateVisual(dt, this.previewTime, 'idle', 0, 1, 0, false, true);
      }
      const sway = Math.sin(this.previewTime * 0.4) * 0.45;
      const isPortrait = this.camera.aspect < 0.85;
      const camZ = isPortrait ? 8.6 : 7.6;
      const camY = 2.35;
      const lookY = isPortrait ? -0.45 : 1.15;
      this.camera.position.set((isPortrait ? 0 : -0.2) + sway, camY, camZ);
      this.camera.lookAt(isPortrait ? 0 : -0.1, lookY, 0);
    } else if (this.screen === 'playing') {
      // Fixed 60 Hz combat simulation (including KO slow-mo & victory showcase)
      this.accumulator += dt;
      const step = 1 / 60;
      let steps = 0;
      while (this.accumulator >= step && steps < 4) {
        this.combat.step(step);
        this.accumulator -= step;
        steps++;
      }
      this.updateCombatCamera(dt);
      this.updateCallouts(dt);
    } else if (this.screen === 'gameover') {
      // Keep the winning fighter's celebration & ring pyrotechnics alive behind the docked results panel
      this.combat.stepPostMatch(dt);
      this.updateCombatCamera(dt);
      this.updateCallouts(dt);
    }
    this.updateWindowGameState();
  }

  private updateCombatCamera(dt: number): void {
    if (!this.combat.p1 || !this.combat.p2) return;
    const isPortrait = this.camera.aspect < 0.85;
    const portraitExtraZ = this.camera.aspect < 1.0 ? (1.0 - this.camera.aspect) * 6.5 : 0;

    let shakeX = 0;
    let shakeY = 0;
    if (this.combat.shakeTime > 0) {
      const ratio = this.combat.shakeTime / Math.max(0.05, this.combat.shakeDuration);
      const mag = this.combat.shakeIntensity * ratio * ratio;
      shakeX = (Math.random() - 0.5) * 2 * mag;
      shakeY = (Math.random() - 0.5) * 2 * mag;
    }

    const phase = this.combat.matchPhase;
    let targetX = 0;
    let targetY = this.camera.aspect < 0.9 ? 3.25 : 2.95;
    let targetZ = 10.5;
    let lookX = 0;
    let lookY = this.camera.aspect < 0.9 ? 1.1 : 1.35;
    let desiredFov = this.baseFov - Math.min(4.2, this.combat.cameraPunch * 1.15);
    let lerpSpeed = 6.5;

    if (phase === 'ko_slowmo') {
      // Dynamic dramatic zoom & pan toward the KO impact / falling defeated fighter
      const loser =
        this.combat.koLoserSlot === 'p1' ? this.combat.p1 : this.combat.p2;
      const focusX = THREE.MathUtils.clamp(
        loser.x * 0.78 + this.combat.koOrigin.x * 0.22,
        -3.5,
        3.5
      );
      targetX = focusX;
      targetY = isPortrait ? 2.55 : 2.15;
      targetZ = isPortrait ? 8.2 : 5.95;
      lookX = THREE.MathUtils.clamp(loser.x * 0.88, -3.8, 3.8);
      lookY = Math.max(0.62, loser.y * 0.65 + 0.88);
      desiredFov = this.baseFov - 6.2 - Math.min(2.5, this.combat.cameraPunch * 0.7);
      lerpSpeed = 4.2;
    } else if (phase === 'victory_showcase' || phase === 'ended') {
      // Smoothly frame the celebrating winner heroically in the ring
      const winner =
        this.combat.koWinnerSlot === 'p1' ? this.combat.p1 : this.combat.p2;
      const clampedWinnerX = THREE.MathUtils.clamp(winner.x, -3.6, 3.6);
      const isResultDocked = phase === 'ended';

      if (isResultDocked && !isPortrait) {
        // Offset framing slightly right so winner sits prominently in the open left-center of the viewport
        targetX = clampedWinnerX + 1.15;
        lookX = clampedWinnerX + 1.15;
        targetY = 2.25;
        targetZ = 6.85;
        lookY = 1.38;
      } else if (isResultDocked && isPortrait) {
        // On portrait phones, frame winner in the upper half above the bottom-docked results card
        targetX = clampedWinnerX;
        lookX = clampedWinnerX;
        targetY = 2.45;
        targetZ = 8.6;
        lookY = 0.25;
      } else {
        // Full-screen victory showcase beat before results slide in
        targetX = clampedWinnerX;
        lookX = clampedWinnerX;
        targetY = isPortrait ? 2.35 : 2.22;
        targetZ = isPortrait ? 7.8 : 6.45;
        lookY = isPortrait ? 1.2 : 1.36;
      }
      desiredFov = this.baseFov - (isResultDocked ? 2.0 : 3.2);
      lerpSpeed = 3.8;
    } else {
      const midX = (this.combat.p1.x + this.combat.p2.x) * 0.5;
      const sep = Math.abs(this.combat.p1.x - this.combat.p2.x);
      targetZ = THREE.MathUtils.clamp(8.8 + sep * 0.48 + portraitExtraZ, 9.2, 16.5);
      targetX = THREE.MathUtils.clamp(midX * 0.62, -2.2, 2.2);
      lookX = targetX * 0.85;
    }

    if (Math.abs(this.camera.fov - desiredFov) > 0.04) {
      this.camera.fov = THREE.MathUtils.lerp(
        this.camera.fov,
        desiredFov,
        Math.min(1, dt * (phase === 'fighting' ? 16 : 5.5))
      );
      this.camera.updateProjectionMatrix();
    }

    const posAlpha = Math.min(1, dt * lerpSpeed);
    this.camera.position.x = THREE.MathUtils.lerp(this.camera.position.x, targetX, posAlpha) + shakeX;
    this.camera.position.y = THREE.MathUtils.lerp(this.camera.position.y, targetY, posAlpha) + shakeY;
    this.camera.position.z = THREE.MathUtils.lerp(this.camera.position.z, targetZ, posAlpha);

    this.camLookTarget.x = THREE.MathUtils.lerp(this.camLookTarget.x, lookX, posAlpha);
    this.camLookTarget.y = THREE.MathUtils.lerp(this.camLookTarget.y, lookY, posAlpha);
    this.camLookTarget.z = 0;
    this.camera.lookAt(this.camLookTarget);
  }

  private onResize = (): void => {
    this.applyResize();
  };

  private applyResize(): void {
    const parent = this.canvas.parentElement;
    const w = parent ? parent.clientWidth : window.innerWidth;
    const h = parent ? parent.clientHeight : window.innerHeight;
    if (w <= 0 || h <= 0) return;
    const aspect = w / h;
    this.camera.aspect = aspect;
    // Widen vertical FOV on narrow / portrait mobile viewports so both fighters stay framed cleanly
    if (aspect < 0.72) {
      this.baseFov = 64;
    } else if (aspect < 1.0) {
      this.baseFov = 56;
    } else if (aspect < 1.35) {
      this.baseFov = 50;
    } else {
      this.baseFov = 42;
    }
    this.camera.fov = this.baseFov;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  private registerWindowGame(): void {
    window.game = {
      state: {
        screen: this.screen,
        matchPhase: this.combat.matchPhase,
        timeScale: this.combat.timeScale,
        winnerSlot: this.combat.koWinnerSlot,
        score: this.save.totalWins,
        lives: 1,
        coins: this.save.coins,
        storyLevel: this.save.highestUnlockedStory,
        selectedFighter: this.save.selectedFighter,
        previewFighter: this.previewFighter,
        arenaId: this.arena.getCurrentArena(),
        arenaCount: ARENA_ORDER.length,
        rosterCount: FIGHTER_ORDER.length,
        p1Hp: 100,
        p2Hp: 100,
        p1Special: 0,
        p2Special: 0,
        timer: 99,
        player: { x: 0, y: 0, vx: 0, vy: 0, state: 'idle' },
        opponent: { x: 0, y: 0, vx: 0, vy: 0, state: 'idle' },
        hitstop: 0,
        ropeBounces: 0,
        ropeDeflection: { left: 0, right: 0 },
        announcer: this.announcer.getDebugState(),
        crowd: this.audio.getCrowdDebugState(),
      },
      sim: (seconds: number) => {
        const dt = 1 / 60;
        const steps = Math.max(1, Math.round(seconds / dt));
        for (let i = 0; i < steps; i++) {
          this.elapsedTime += dt;
          this.arena.setCrowdHype(this.screen === 'playing' ? this.audio.getCrowdEnergy() : 0);
          this.arena.update(dt, this.elapsedTime);
          if (this.screen === 'playing') {
            this.combat.step(dt);
            this.updateCombatCamera(dt);
          } else if (this.screen === 'gameover') {
            this.combat.stepPostMatch(dt);
            this.updateCombatCamera(dt);
          } else {
            this.previewTime += dt;
          }
        }
        this.updateWindowGameState();
      },
      pause: () => {
        if (this.screen === 'playing' && !this.combat.paused) {
          this.togglePause();
        }
      },
      resume: () => {
        if (this.screen === 'playing' && this.combat.paused) {
          this.togglePause();
        }
      },
      setArena: (arenaId: ArenaId) => this.handlePreviewArena(arenaId),
      startStoryLevel: (idx?: number) => this.startStoryLevel(idx),
      startCustomMatch: (p1?: FighterId, p2?: FighterId, arena?: ArenaId, twoP?: boolean) =>
        this.startCustomMatch(p1, p2, arena, twoP),
      openCustomInvite: (params: InviteParams) => this.openCustomInvite(params),
      forceKO: (winner: 'p1' | 'p2' = 'p1') => {
        this.combat.forceKO(winner);
        this.updateWindowGameState();
      },
      returnHome: () => this.returnHome(),
    };
  }

  private updateWindowGameState(): void {
    if (!window.game) return;
    const s = window.game.state;
    s.screen = this.screen;
    s.matchPhase = this.combat.matchPhase;
    s.timeScale = Number(this.combat.timeScale.toFixed(2));
    s.winnerSlot = this.combat.koWinnerSlot;
    s.score = this.save.totalWins;
    s.coins = this.save.coins;
    s.storyLevel = this.save.highestUnlockedStory;
    s.selectedFighter = this.save.selectedFighter;
    s.previewFighter = this.previewFighter;
    s.arenaId = this.arena.getCurrentArena();
    s.arenaCount = ARENA_ORDER.length;
    s.rosterCount = FIGHTER_ORDER.length;
    s.hitstop = Number(this.combat.hitstopRemaining.toFixed(3));
    s.ropeBounces = this.combat.ropeBounceCount;
    s.ropeDeflection = this.arena.getRopeDeflection();
    s.announcer = this.announcer.getDebugState();
    s.crowd = this.audio.getCrowdDebugState();
    if (this.combat.p1 && this.combat.p2) {
      s.p1Hp = this.combat.p1.hp;
      s.p2Hp = this.combat.p2.hp;
      s.p1Special = Math.round(this.combat.p1.special);
      s.p2Special = Math.round(this.combat.p2.special);
      s.timer = Math.ceil(this.combat.timer);
      s.player = {
        x: Number(this.combat.p1.x.toFixed(2)),
        y: Number(this.combat.p1.y.toFixed(2)),
        vx: Number(this.combat.p1.vx.toFixed(2)),
        vy: Number(this.combat.p1.vy.toFixed(2)),
        state: this.combat.p1.state,
      };
      s.opponent = {
        x: Number(this.combat.p2.x.toFixed(2)),
        y: Number(this.combat.p2.y.toFixed(2)),
        vx: Number(this.combat.p2.vx.toFixed(2)),
        vy: Number(this.combat.p2.vy.toFixed(2)),
        state: this.combat.p2.state,
      };
    }
  }
}

new RingApexClashApp();
