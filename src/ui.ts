import type { AnnouncerBannerEvent } from './announcer';
import type { CinematicEvent, CombatHudSnapshot, TouchAction } from './combat';
import {
  ARENAS,
  ARENA_ORDER,
  FIGHTERS,
  FIGHTER_ORDER,
  formatStoryIndicator,
  getEffectiveFighterStats,
  getStoryLevel,
  getUpgradeCost,
  MAX_STAT_LEVEL,
  STAT_KEYS,
  STAT_LABELS,
  STORY_LEVELS,
  STORY_PARTS,
} from './data';
import { isTouchDevice, shouldShowTouchControls } from './platform';
import type {
  ArchetypeCategory,
  ArenaId,
  Difficulty,
  FighterId,
  InviteParams,
  MatchResult,
  SaveData,
  StatKey,
  TouchControlsMode,
} from './types';

export type ActiveModal = null | 'store' | 'story' | 'custom' | 'settings' | 'pause';

export interface UIActions {
  onPreviewFighter(id: FighterId): void;
  onPreviewArena(arenaId: ArenaId): void;
  onSelectFighter(id: FighterId): void;
  onUnlockFighter(id: FighterId): void;
  onUpgradeStat(id: FighterId, stat: StatKey): void;
  onStartStoryLevel(levelIndex: number): void;
  onStartCustomMatch(p1: FighterId, p2: FighterId, arena: ArenaId, twoPlayer: boolean): void;
  onToggleMusic(enabled: boolean): void;
  onToggleSfx(enabled: boolean): void;
  onSetDifficulty(diff: Difficulty): void;
  onSetTouchControls(mode: TouchControlsMode): void;
  onTouchAction(action: TouchAction, pressed: boolean): void;
  onClearTouchInput(): void;
  onAudioUnlock(): void;
  onTogglePause(): void;
  onRematch(): void;
  onReturnHome(): void;
  onClickSound(): void;
}

const ARCHETYPE_FILTERS: Array<'ALL' | ArchetypeCategory> = [
  'ALL',
  'Light',
  'Heavy',
  'Tall',
  'Short',
  'Wide',
  'Balanced',
];

export class GameUI {
  private modal: ActiveModal = null;
  private storyTab: 1 | 2 | 3 | 4 = 1;
  private storeFilter: 'ALL' | ArchetypeCategory = 'ALL';
  private customP1: FighterId = 'zephyr';
  private customP2: FighterId = 'titan';
  private customArena: ArenaId = 'classic';
  private customTwoPlayer = false;
  private inviteBanner = false;
  private lastInviteUrl = '';
  private inviteCopied = false;
  private inviteCopyTimer = 0;
  private lastPreviewId: FighterId = 'zephyr';
  private ready = false;
  private touchControlsShown = false;
  private activeTouchPointers = new Map<number, TouchAction>();
  private cleanupTouchListeners: (() => void) | null = null;
  private announcerBannerTimer: number | null = null;

  // Cached combat HUD elements for zero-allocation 60fps updates
  private hudRefs: {
    p1Name?: HTMLElement;
    p2Name?: HTMLElement;
    p1HpNum?: HTMLElement;
    p2HpNum?: HTMLElement;
    p1HpFill?: HTMLElement;
    p2HpFill?: HTMLElement;
    p1SpFill?: HTMLElement;
    p2SpFill?: HTMLElement;
    p1SpReady?: HTMLElement;
    p2SpReady?: HTMLElement;
    timer?: HTMLElement;
    matchLabel?: HTMLElement;
    announcerSlot?: HTMLElement;
    cinematicLayer?: HTMLElement;
    pauseBtn?: HTMLElement;
    bottomHint?: HTMLElement;
    touchControls?: HTMLElement;
    touchSpecialBtn?: HTMLElement;
    touchSpecialSub?: HTMLElement;
  } = {};

  constructor(
    private readonly root: HTMLElement,
    private readonly actions: UIActions
  ) {}

  public setReady(ready: boolean): void {
    this.ready = ready;
    const cta = this.root.querySelector<HTMLButtonElement>('[data-action="quick-story"]');
    if (cta) {
      cta.dataset.gate = ready ? 'ready' : 'loading';
      cta.disabled = !ready;
      cta.textContent = ready ? 'FIGHT NEXT BATTLE' : 'LOADING ARENA...';
    }
  }

  public openCustomInvite(params: InviteParams, save: SaveData, previewFighter: FighterId): void {
    this.customP1 = params.p1;
    this.customP2 = params.p2;
    this.customArena = params.arena;
    this.customTwoPlayer = params.twoPlayer;
    this.inviteBanner = true;
    this.lastInviteUrl = '';
    this.inviteCopied = false;
    this.modal = 'custom';
    this.renderHome(save, previewFighter);
  }

  public closeModal(save: SaveData): void {
    const wasCustom = this.modal === 'custom';
    this.modal = null;
    this.inviteBanner = false;
    this.inviteCopied = false;
    if (wasCustom) {
      const curLv = getStoryLevel(save.highestUnlockedStory);
      this.actions.onPreviewArena(curLv.arenaId);
    }
    this.renderHome(save, this.lastPreviewId);
  }

  private buildInviteUrl(save: SaveData): string {
    const base = new URL(window.location.href);
    base.search = '';
    base.hash = '';
    base.searchParams.set('mode', 'custom');
    base.searchParams.set('p1', this.customP1);
    base.searchParams.set('p2', this.customP2);
    base.searchParams.set('arena', this.customArena);
    base.searchParams.set('vs', this.customTwoPlayer ? '2p' : 'ai');
    base.searchParams.set('diff', save.settings.difficulty);
    base.searchParams.set('invite', '1');
    return base.toString();
  }

  private copyToClipboard(text: string): void {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(text).catch(() => {
        this.fallbackCopy(text);
      });
    } else {
      this.fallbackCopy(text);
    }
  }

  private fallbackCopy(text: string): void {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.execCommand('copy');
      ta.remove();
    } catch {
      // Read-only URL input box remains visible for manual copy
    }
  }

  public renderHome(save: SaveData, previewId?: FighterId): void {
    this.releaseTouchControls();
    this.clearAnnouncerBannerTimer();
    this.hudRefs = {};
    this.touchControlsShown = false;
    const activePreview: FighterId = previewId ?? save.selectedFighter;
    this.lastPreviewId = activePreview;
    if (!this.inviteBanner && this.modal !== 'custom') {
      this.customP1 = save.selectedFighter;
    }

    const curLevel = getStoryLevel(save.highestUnlockedStory);
    const fighter = FIGHTERS[activePreview];
    const isUnlocked = save.unlockedFighters.includes(activePreview);
    const canAfford = save.coins >= fighter.cost;
    const previewIdx = FIGHTER_ORDER.indexOf(activePreview) + 1;
    const eff = getEffectiveFighterStats(activePreview, save.upgrades[activePreview]);
    const completedCount = save.completedStoryLevels.length;

    const hpPct = Math.min(100, Math.round((eff.display.health / 260) * 100));
    const atkPct = Math.min(100, Math.round((eff.display.attack / 32) * 100));
    const spdPct = Math.min(100, Math.round((eff.display.speed / 13) * 100));
    const defPct = Math.min(100, Math.round((eff.display.defense / 38) * 100));

    const lockBarHtml = isUnlocked
      ? `<div class="fighter-lock-bar">
           <span class="fighter-equipped-note">STATUS: <strong>EQUIPPED FOR BATTLE</strong></span>
         </div>`
      : `<div class="fighter-lock-bar">
           <span class="fighter-equipped-note">Equipped: <strong>${FIGHTERS[save.selectedFighter].name}</strong></span>
           <button class="inline-unlock-btn" data-inline-unlock="${fighter.id}" ${canAfford ? '' : 'disabled'}>
             UNLOCK • ${fighter.cost}C
           </button>
         </div>`;

    this.root.innerHTML = `
      <div class="home-shell">
        <div class="home-header">
          <div class="brand-lockup">
            <h1 class="brand-title">RING <span>APEX</span> CLASH</h1>
          </div>
          <div class="header-right">
            <div class="coin-pill" title="Coins">
              <span class="coin-dot"></span>
              <span>${save.coins} COINS</span>
            </div>
          </div>
        </div>

        <div class="home-body">
          <!-- SECTION 1: Currently Selected / Previewed Fighter -->
          <section class="fighter-panel" aria-label="Selected Fighter">
            <div class="story-hero-top">
              <span class="section-kicker">${isUnlocked ? 'SELECTED FIGHTER' : 'PREVIEWING (LOCKED)'}</span>
              <span class="fighter-index-tag">${previewIdx} / ${FIGHTER_ORDER.length}</span>
            </div>
            <div class="fighter-name-row">
              <div class="fighter-name" style="color:${fighter.accentHex}">${fighter.name}</div>
              <div class="fighter-nav">
                <button class="mini-arrow" type="button" data-action="prev-fighter" aria-label="Previous Fighter" title="Previous Fighter">&#9664;</button>
                <button class="mini-arrow" type="button" data-action="next-fighter" aria-label="Next Fighter" title="Next Fighter">&#9654;</button>
              </div>
            </div>
            <span class="archetype-badge">${fighter.archetype}</span>
            <div class="fighter-special-line">Special: <strong>${fighter.specialName}</strong></div>
            <div class="mini-stats">
              <div class="mini-stat">
                <div class="mini-stat-top"><span>HP</span><span>${eff.display.health}</span></div>
                <div class="mini-bar"><div class="mini-bar-fill" style="width:${hpPct}%"></div></div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-top"><span>ATK</span><span>${eff.display.attack}</span></div>
                <div class="mini-bar"><div class="mini-bar-fill" style="width:${atkPct}%"></div></div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-top"><span>SPD</span><span>${eff.display.speed}</span></div>
                <div class="mini-bar"><div class="mini-bar-fill" style="width:${spdPct}%"></div></div>
              </div>
              <div class="mini-stat">
                <div class="mini-stat-top"><span>DEF</span><span>${eff.display.defense}</span></div>
                <div class="mini-bar"><div class="mini-bar-fill" style="width:${defPct}%"></div></div>
              </div>
            </div>
            ${lockBarHtml}
          </section>

          <!-- RIGHT STACK: Section 4 + Sections 2, 3, 5, 6 -->
          <div class="home-right-stack">
            <!-- SECTION 4: Current Story Level Indicator -->
            <section class="story-hero-card" aria-label="Current Story Level">
              <div class="story-hero-top">
                <span class="section-kicker">CURRENT STORY LEVEL</span>
                <span class="section-kicker" style="color:#facc15">+${curLevel.coinReward} COINS</span>
              </div>
              <div class="story-level-title">${formatStoryIndicator(save.highestUnlockedStory)}</div>
              <div class="story-sub">vs <strong>${curLevel.opponentName}</strong> • ${ARENAS[curLevel.arenaId].name}</div>
              <button class="primary-cta" type="button" data-action="quick-story" data-gate="${this.ready ? 'ready' : 'loading'}" ${this.ready ? '' : 'disabled'}>
                ${this.ready ? 'FIGHT NEXT BATTLE' : 'LOADING ARENA...'}
              </button>
            </section>

            <!-- SECTIONS 6, 5, 2, 3 -->
            <div class="nav-grid">
              <button class="nav-card accent-story" type="button" data-action="open-story">
                <span class="nav-card-title">STORY MODE</span>
                <span class="nav-card-meta">${completedCount} / 53 Levels • 4 Parts</span>
              </button>
              <button class="nav-card accent-custom" type="button" data-action="open-custom">
                <span class="nav-card-title">CUSTOM MODE</span>
                <span class="nav-card-meta">1v1 • ${ARENA_ORDER.length} Arenas • AI, 2P &amp; Invite</span>
              </button>
              <button class="nav-card accent-store" type="button" data-action="open-store">
                <span class="nav-card-title">STORE</span>
                <span class="nav-card-meta">${save.unlockedFighters.length}/${FIGHTER_ORDER.length} Fighters • Upgrades</span>
              </button>
              <button class="nav-card accent-settings" type="button" data-action="open-settings">
                <span class="nav-card-title">SETTINGS</span>
                <span class="nav-card-meta">${save.settings.difficulty.toUpperCase()} • Audio &amp; Keys</span>
              </button>
            </div>
          </div>
        </div>
      </div>
      ${this.renderModalHtml(save)}
    `;

    this.bindHomeEvents(save, activePreview);
  }

  private renderModalHtml(save: SaveData): string {
    if (!this.modal) return '';

    if (this.modal === 'store') {
      const selId = save.selectedFighter;
      const selUpgrades = save.upgrades[selId];
      const filterPills = ARCHETYPE_FILTERS.map(
        (cat) => `
          <button class="filter-pill ${this.storeFilter === cat ? 'active' : ''}" type="button" data-store-filter="${cat}">
            ${cat === 'ALL' ? `ALL (${FIGHTER_ORDER.length})` : cat.toUpperCase()}
          </button>`
      ).join('');

      const visibleFighters =
        this.storeFilter === 'ALL'
          ? FIGHTER_ORDER
          : FIGHTER_ORDER.filter((id) => FIGHTERS[id].archetypeGroup === this.storeFilter);

      const rosterCards = visibleFighters
        .map((id) => {
          const f = FIGHTERS[id];
          const unlocked = save.unlockedFighters.includes(id);
          const isSelected = selId === id;
          const canAfford = save.coins >= f.cost;
          let btnHtml = '';
          if (isSelected) {
            btnHtml = `<button class="roster-btn active" type="button" disabled>EQUIPPED</button>`;
          } else if (unlocked) {
            btnHtml = `<button class="roster-btn" type="button" data-select-fighter="${id}">EQUIP</button>`;
          } else {
            btnHtml = `<button class="roster-btn buy" type="button" data-buy-fighter="${id}" ${canAfford ? '' : 'disabled'}>UNLOCK • ${f.cost}C</button>`;
          }
          return `
            <div class="roster-card ${isSelected ? 'selected' : ''}" style="border-top:3px solid ${f.accentHex}">
              <div class="roster-card-head">
                <span style="color:${f.accentHex}">${f.name}</span>
                <span style="font-size:11px;color:#94a3b8">${f.archetypeGroup}</span>
              </div>
              <div style="font-size:12px;color:#cbd5e1">${f.tagline}</div>
              <div style="font-size:11px;color:#facc15">Special: ${f.specialName}</div>
              ${btnHtml}
            </div>
          `;
        })
        .join('');

      const upgradeRows = STAT_KEYS.map((stat) => {
        const lv = selUpgrades[stat];
        const cost = getUpgradeCost(lv);
        const isMax = lv >= MAX_STAT_LEVEL;
        const canBuy = !isMax && save.coins >= cost;
        return `
          <div class="upgrade-row">
            <div class="upgrade-info">
              <span class="upgrade-name">${STAT_LABELS[stat]}</span>
              <span class="upgrade-lv">Lv. ${lv} / ${MAX_STAT_LEVEL}</span>
            </div>
            <button class="upgrade-btn" type="button" data-upgrade-stat="${stat}" ${canBuy ? '' : 'disabled'}>
              ${isMax ? 'MAXED' : `UP • ${cost}C`}
            </button>
          </div>
        `;
      }).join('');

      return `
        <div class="modal-backdrop" data-modal-backdrop="true">
          <div class="modal-panel">
            <div class="modal-head">
              <h2 class="modal-title">FIGHTER STORE &amp; UPGRADES</h2>
              <div style="display:flex;align-items:center;gap:10px">
                <span style="color:#facc15;font-weight:700">${save.coins} COINS</span>
                <button class="close-btn" type="button" data-action="close-modal">CLOSE</button>
              </div>
            </div>
            <div class="modal-body">
              <div class="option-label">ROSTER (${FIGHTER_ORDER.length} FIGHTERS • 6 ARCHETYPES)</div>
              <div class="filter-row">${filterPills}</div>
              <div class="roster-grid">${rosterCards}</div>
              <div class="option-label">STAT UPGRADES FOR ${FIGHTERS[selId].name} (DIRECT COMBAT BOOST)</div>
              <div class="upgrade-list">${upgradeRows}</div>
            </div>
          </div>
        </div>
      `;
    }

    if (this.modal === 'story') {
      const partInfo = STORY_PARTS.find((p) => p.part === this.storyTab) ?? STORY_PARTS[0];
      const partLevels = STORY_LEVELS.filter((l) => l.part === this.storyTab);

      const tabsHtml = STORY_PARTS.map(
        (p) => `
        <button class="part-tab ${p.part === this.storyTab ? 'active' : ''}" type="button" data-story-tab="${p.part}">
          Part ${p.part} (${p.count})
        </button>`
      ).join('');

      const tilesHtml = partLevels
        .map((lv) => {
          const unlocked = lv.index <= save.highestUnlockedStory;
          const completed = save.completedStoryLevels.includes(lv.index);
          const isCurrent = lv.index === save.highestUnlockedStory;
          const arena = ARENAS[lv.arenaId];
          const cls = `level-tile ${unlocked ? 'unlocked' : 'locked'} ${completed ? 'completed' : ''} ${isCurrent ? 'current' : ''}`;
          return `
            <button class="${cls}" type="button" data-play-story="${lv.index}" ${unlocked ? '' : 'disabled'}>
              <span class="level-num">LV ${lv.levelInPart} ${lv.isBoss ? '★ BOSS' : ''}</span>
              <span class="level-opp">${lv.opponentName}</span>
              <span class="level-arena"><span class="level-arena-dot" style="background:${arena.accentHex}"></span>${arena.name}</span>
              <span class="level-rew">${completed ? 'CLEARED • ' : ''}+${lv.coinReward}C</span>
            </button>
          `;
        })
        .join('');

      return `
        <div class="modal-backdrop" data-modal-backdrop="true">
          <div class="modal-panel">
            <div class="modal-head">
              <h2 class="modal-title">STORY MODE • 53 LEVELS</h2>
              <button class="close-btn" type="button" data-action="close-modal">CLOSE</button>
            </div>
            <div class="modal-body">
              <div class="part-tabs">${tabsHtml}</div>
              <div style="font-size:14px;color:#cbd5e1">
                <strong>${partInfo.name}</strong> — ${partInfo.subtitle}
              </div>
              <div class="level-grid">${tilesHtml}</div>
            </div>
          </div>
        </div>
      `;
    }

    if (this.modal === 'custom') {
      const p1Chips = FIGHTER_ORDER.map((id) => {
        const unlocked = save.unlockedFighters.includes(id) || (this.inviteBanner && id === this.customP1);
        return `
          <button class="chip-btn ${this.customP1 === id ? 'selected' : ''}" style="border-left:3px solid ${FIGHTERS[id].accentHex}" type="button" data-custom-p1="${id}" ${unlocked ? '' : 'disabled'}>
            ${FIGHTERS[id].name}${unlocked ? '' : ' 🔒'}
          </button>`;
      }).join('');

      const p2Chips = FIGHTER_ORDER.map(
        (id) => `
          <button class="chip-btn ${this.customP2 === id ? 'selected' : ''}" style="border-left:3px solid ${FIGHTERS[id].accentHex}" type="button" data-custom-p2="${id}">
            ${FIGHTERS[id].name}
          </button>`
      ).join('');

      const arenaChips = ARENA_ORDER.map((id) => {
        const a = ARENAS[id];
        return `
          <button class="arena-chip ${this.customArena === id ? 'selected' : ''}" style="border-left:4px solid ${a.accentHex}" type="button" data-custom-arena="${id}">
            <span class="arena-chip-name">${a.name}</span>
            <span class="arena-chip-sub">${a.subtitle}</span>
          </button>`;
      }).join('');

      const inviteBannerHtml = this.inviteBanner
        ? `<div class="invite-banner">
             <strong>FRIEND MATCH INVITE!</strong> Player 1 (<strong>${FIGHTERS[this.customP1].name}</strong>) &amp;
             <strong>${ARENAS[this.customArena].name}</strong> are pre-selected. Pick Player 2&apos;s fighter and hit <strong>START MATCH</strong>!
           </div>`
        : '';

      const inviteUrlHtml = this.lastInviteUrl
        ? `<div class="invite-url-box">
             <span>SHARE LINK:</span>
             <input class="invite-url-input" type="text" readonly value="${this.lastInviteUrl.replace(/"/g, '&quot;')}" aria-label="Invite match link" />
           </div>`
        : '';

      return `
        <div class="modal-backdrop" data-modal-backdrop="true">
          <div class="modal-panel">
            <div class="modal-head">
              <h2 class="modal-title">CUSTOM 1v1 MATCH</h2>
              <button class="close-btn" type="button" data-action="close-modal">CLOSE</button>
            </div>
            <div class="modal-body">
              ${inviteBannerHtml}
              <div class="option-section">
                <span class="option-label">MATCH MODE</span>
                <div class="chip-row">
                  <button class="chip-btn ${!this.customTwoPlayer ? 'selected' : ''}" type="button" data-custom-mode="ai">VS AI (${save.settings.difficulty.toUpperCase()})</button>
                  <button class="chip-btn ${this.customTwoPlayer ? 'selected' : ''}" type="button" data-custom-mode="2p">LOCAL 2-PLAYER</button>
                </div>
              </div>
              <div class="option-section">
                <span class="option-label">PLAYER 1 FIGHTER</span>
                <div class="chip-row">${p1Chips}</div>
              </div>
              <div class="option-section">
                <span class="option-label">${this.customTwoPlayer ? 'PLAYER 2 FIGHTER' : 'AI OPPONENT'}</span>
                <div class="chip-row">${p2Chips}</div>
              </div>
              <div class="option-section">
                <span class="option-label">ARENA (${ARENA_ORDER.length} ENVIRONMENTS • LIVE PREVIEW)</span>
                <div class="arena-grid">${arenaChips}</div>
              </div>
              <div class="custom-actions-row">
                <button class="primary-cta" type="button" data-action="start-custom">START MATCH</button>
                <button class="invite-btn ${this.inviteCopied ? 'copied' : ''}" type="button" data-action="copy-invite">
                  ${this.inviteCopied ? '✓ LINK COPIED!' : 'INVITE FRIEND (COPY LINK)'}
                </button>
              </div>
              ${inviteUrlHtml}
            </div>
          </div>
        </div>
      `;
    }

    if (this.modal === 'settings') {
      const diffs: Difficulty[] = ['easy', 'normal', 'hard'];
      const diffChips = diffs
        .map(
          (d) =>
            `<button class="chip-btn ${save.settings.difficulty === d ? 'selected' : ''}" type="button" data-set-diff="${d}">${d.toUpperCase()}</button>`
        )
        .join('');

      const touchModes: Array<{ id: TouchControlsMode; label: string }> = [
        { id: 'auto', label: isTouchDevice() ? 'AUTO (TOUCH)' : 'AUTO (DESKTOP)' },
        { id: 'on', label: 'ALWAYS ON' },
        { id: 'off', label: 'OFF' },
      ];
      const touchChips = touchModes
        .map(
          (m) =>
            `<button class="chip-btn ${save.settings.touchControls === m.id ? 'selected' : ''}" type="button" data-set-touch="${m.id}">${m.label}</button>`
        )
        .join('');

      return `
        <div class="modal-backdrop" data-modal-backdrop="true">
          <div class="modal-panel">
            <div class="modal-head">
              <h2 class="modal-title">SETTINGS &amp; CONTROLS</h2>
              <button class="close-btn" type="button" data-action="close-modal">CLOSE</button>
            </div>
            <div class="modal-body">
              <div class="option-section">
                <span class="option-label">AUDIO</span>
                <div class="chip-row">
                  <button class="chip-btn ${save.settings.music ? 'selected' : ''}" type="button" data-toggle-music="true">
                    MUSIC: ${save.settings.music ? 'ON' : 'OFF'}
                  </button>
                  <button class="chip-btn ${save.settings.sfx ? 'selected' : ''}" type="button" data-toggle-sfx="true">
                    SFX: ${save.settings.sfx ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
              <div class="option-section">
                <span class="option-label">TOUCH CONTROLS (MOBILE / ANDROID)</span>
                <div class="chip-row">${touchChips}</div>
              </div>
              <div class="option-section">
                <span class="option-label">AI DIFFICULTY (CUSTOM MODE)</span>
                <div class="chip-row">${diffChips}</div>
              </div>
              <div class="option-section">
                <span class="option-label">CONTROLS REFERENCE</span>
                <div class="controls-grid">
                  <div class="controls-box">
                    <strong style="color:#22d3ee">MOBILE / TOUCH (P1)</strong><br/>
                    Left Thumb: <strong>◀ / ▶</strong> Move (Double-Tap Dash), <strong>▲ JUMP</strong>, <strong>BLOCK</strong><br/>
                    Right Thumb: <strong>LIGHT</strong>, <strong>HEAVY</strong>, <strong>SPECIAL</strong> (glows at 100%)<br/>
                    Multi-touch supported for simultaneous move/block &amp; attack.
                  </div>
                  <div class="controls-box">
                    <strong style="color:#22d3ee">KEYBOARD (P1)</strong><br/>
                    Move: <strong>A / D</strong> &nbsp;|&nbsp; Dash: <strong>Shift / Double-Tap</strong><br/>
                    Jump: <strong>W</strong> &nbsp;|&nbsp; Block / Crouch: <strong>S</strong><br/>
                    Light: <strong>J / F</strong> &nbsp;|&nbsp; Heavy: <strong>K / G</strong> &nbsp;|&nbsp; Special: <strong>L / H</strong>
                  </div>
                  <div class="controls-box">
                    <strong style="color:#facc15">PLAYER 2 (LOCAL 2P)</strong><br/>
                    Move: <strong>Left / Right</strong> &nbsp;|&nbsp; Dash: <strong>R-Shift / Num 0 / Double-Tap</strong><br/>
                    Jump: <strong>Up</strong> &nbsp;|&nbsp; Block / Crouch: <strong>Down</strong><br/>
                    Light: <strong>Num 1 / ,</strong> &nbsp;|&nbsp; Heavy: <strong>Num 2 / .</strong> &nbsp;|&nbsp; Special: <strong>Num 3 / /</strong>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    return '';
  }

  private bindHomeEvents(save: SaveData, activePreview: FighterId): void {
    this.root.querySelector('[data-action="quick-story"]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.actions.onStartStoryLevel(save.highestUnlockedStory);
    });

    this.root.querySelector('[data-action="prev-fighter"]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      const idx = FIGHTER_ORDER.indexOf(activePreview);
      const prev = FIGHTER_ORDER[(idx - 1 + FIGHTER_ORDER.length) % FIGHTER_ORDER.length];
      this.actions.onPreviewFighter(prev);
    });

    this.root.querySelector('[data-action="next-fighter"]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      const idx = FIGHTER_ORDER.indexOf(activePreview);
      const next = FIGHTER_ORDER[(idx + 1) % FIGHTER_ORDER.length];
      this.actions.onPreviewFighter(next);
    });

    this.root.querySelector<HTMLButtonElement>('[data-inline-unlock]')?.addEventListener('click', (e) => {
      const id = (e.currentTarget as HTMLButtonElement).dataset.inlineUnlock as FighterId;
      if (id) {
        this.actions.onUnlockFighter(id);
      }
    });

    this.root.querySelector('[data-action="open-story"]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.storyTab = getStoryLevel(save.highestUnlockedStory).part;
      this.modal = 'story';
      this.renderHome(save, activePreview);
    });

    this.root.querySelector('[data-action="open-custom"]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.inviteBanner = false;
      this.inviteCopied = false;
      this.modal = 'custom';
      this.actions.onPreviewArena(this.customArena);
      this.renderHome(save, activePreview);
    });

    this.root.querySelector('[data-action="open-store"]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.modal = 'store';
      this.renderHome(save, activePreview);
    });

    this.root.querySelector('[data-action="open-settings"]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.modal = 'settings';
      this.renderHome(save, activePreview);
    });

    this.root.querySelector('[data-action="close-modal"]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.closeModal(save);
    });

    this.root.querySelector('[data-modal-backdrop]')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) {
        this.actions.onClickSound();
        this.closeModal(save);
      }
    });

    // Store bindings
    this.root.querySelectorAll<HTMLButtonElement>('[data-store-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onClickSound();
        this.storeFilter = btn.dataset.storeFilter as 'ALL' | ArchetypeCategory;
        this.renderHome(save, activePreview);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-select-fighter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onClickSound();
        this.actions.onSelectFighter(btn.dataset.selectFighter as FighterId);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-buy-fighter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onUnlockFighter(btn.dataset.buyFighter as FighterId);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-upgrade-stat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onUpgradeStat(save.selectedFighter, btn.dataset.upgradeStat as StatKey);
      });
    });

    // Story map bindings
    this.root.querySelectorAll<HTMLButtonElement>('[data-story-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onClickSound();
        this.storyTab = Number(btn.dataset.storyTab) as 1 | 2 | 3 | 4;
        this.renderHome(save, activePreview);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-play-story]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onClickSound();
        this.modal = null;
        this.actions.onStartStoryLevel(Number(btn.dataset.playStory));
      });
    });

    // Custom mode bindings
    this.root.querySelectorAll<HTMLButtonElement>('[data-custom-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onClickSound();
        this.customTwoPlayer = btn.dataset.customMode === '2p';
        this.inviteCopied = false;
        this.renderHome(save, activePreview);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-custom-p1]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onClickSound();
        this.customP1 = btn.dataset.customP1 as FighterId;
        this.inviteCopied = false;
        this.renderHome(save, activePreview);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-custom-p2]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onClickSound();
        this.customP2 = btn.dataset.customP2 as FighterId;
        this.inviteCopied = false;
        this.renderHome(save, activePreview);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-custom-arena]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onClickSound();
        this.customArena = btn.dataset.customArena as ArenaId;
        this.inviteCopied = false;
        this.actions.onPreviewArena(this.customArena);
        this.renderHome(save, activePreview);
      });
    });

    this.root.querySelector('[data-action="copy-invite"]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      const url = this.buildInviteUrl(save);
      this.lastInviteUrl = url;
      this.copyToClipboard(url);
      this.inviteCopied = true;
      window.clearTimeout(this.inviteCopyTimer);
      this.inviteCopyTimer = window.setTimeout(() => {
        this.inviteCopied = false;
        if (this.modal === 'custom') {
          const btn = this.root.querySelector<HTMLButtonElement>('[data-action="copy-invite"]');
          if (btn) {
            btn.classList.remove('copied');
            btn.textContent = 'INVITE FRIEND (COPY LINK)';
          }
        }
      }, 2600);
      this.renderHome(save, activePreview);
    });

    this.root.querySelector<HTMLInputElement>('.invite-url-input')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLInputElement).select();
    });

    this.root.querySelector('[data-action="start-custom"]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.modal = null;
      this.inviteBanner = false;
      this.actions.onStartCustomMatch(
        this.customP1,
        this.customP2,
        this.customArena,
        this.customTwoPlayer
      );
    });

    // Settings bindings
    this.root.querySelector('[data-toggle-music]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.actions.onToggleMusic(!save.settings.music);
    });

    this.root.querySelector('[data-toggle-sfx]')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.actions.onToggleSfx(!save.settings.sfx);
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-set-diff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onClickSound();
        this.actions.onSetDifficulty(btn.dataset.setDiff as Difficulty);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-set-touch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.actions.onClickSound();
        this.actions.onSetTouchControls(btn.dataset.setTouch as TouchControlsMode);
      });
    });
  }

  private releaseTouchControls(): void {
    if (this.cleanupTouchListeners) {
      this.cleanupTouchListeners();
      this.cleanupTouchListeners = null;
    }
    this.activeTouchPointers.clear();
    this.actions.onClearTouchInput();
    this.root.querySelectorAll('.touch-btn.pressed').forEach((el) => {
      el.classList.remove('pressed');
    });
  }

  public renderCombatHud(
    initial: CombatHudSnapshot,
    twoPlayer: boolean,
    touchControlsMode: TouchControlsMode = 'auto'
  ): void {
    this.modal = null;
    this.releaseTouchControls();
    this.clearAnnouncerBannerTimer();
    const showTouch = shouldShowTouchControls(touchControlsMode);
    this.touchControlsShown = showTouch;

    const hint = twoPlayer
      ? 'P1: A/D Move • Shift Dash • W Jump • S Block • J/K/L Attacks  |  P2: Arrows Move • Num0 Dash • Num1/2/3 or , . / Attacks'
      : 'A/D Move • Shift/Double-Tap Dash • W Jump • S Block • J Light • K Heavy • L Special (100%)';

    const touchHtml = showTouch
      ? `
        <div class="touch-controls" id="touch-controls" aria-label="On-screen fight controls">
          <div class="touch-cluster touch-left">
            <div class="touch-row touch-left-top">
              <button class="touch-btn touch-jump" type="button" data-touch-action="jump" aria-label="Jump">
                <span class="touch-icon">&#9650;</span>
                <span class="touch-label">JUMP</span>
              </button>
              <button class="touch-btn touch-block" type="button" data-touch-action="block" aria-label="Block (Hold)">
                <span class="touch-icon">&#9635;</span>
                <span class="touch-label">BLOCK</span>
              </button>
            </div>
            <div class="touch-row touch-dpad-row">
              <button class="touch-btn touch-dir" type="button" data-touch-action="left" aria-label="Move Left">
                <span class="touch-icon">&#9664;</span>
                <span class="touch-label">LEFT</span>
              </button>
              <button class="touch-btn touch-dir" type="button" data-touch-action="right" aria-label="Move Right">
                <span class="touch-icon">&#9654;</span>
                <span class="touch-label">RIGHT</span>
              </button>
            </div>
          </div>

          <div class="touch-cluster touch-right">
            <div class="touch-row touch-special-row">
              <button class="touch-btn touch-special" id="touch-btn-special" type="button" data-touch-action="special" aria-label="Special Attack">
                <span class="touch-label">SPECIAL</span>
                <span class="touch-sub" id="touch-special-sub">0%</span>
              </button>
            </div>
            <div class="touch-row touch-attack-row">
              <button class="touch-btn touch-light" type="button" data-touch-action="light" aria-label="Light Attack">
                <span class="touch-label">LIGHT</span>
                <span class="touch-sub">JAB</span>
              </button>
              <button class="touch-btn touch-heavy" type="button" data-touch-action="heavy" aria-label="Heavy Attack">
                <span class="touch-label">HEAVY</span>
                <span class="touch-sub">SLAM</span>
              </button>
            </div>
          </div>
        </div>
      `
      : '';

    this.root.innerHTML = `
      <div class="combat-hud ${showTouch ? 'touch-controls-active' : ''}">
        <div class="hud-top">
          <div class="fighter-hud-bar p1">
            <div class="hud-name-line">
              <span class="hud-fighter-name" id="hud-p1-name">${initial.p1Name}</span>
              <span class="hud-hp-num" id="hud-p1-hp">${initial.p1Hp}/${initial.p1MaxHp}</span>
            </div>
            <div class="hp-track"><div class="hp-fill" id="hud-p1-hp-fill" style="width:100%"></div></div>
            <div class="sp-track"><div class="sp-fill" id="hud-p1-sp-fill" style="width:0%"></div></div>
            <div class="sp-ready-tag" id="hud-p1-sp-ready">SPECIAL 0%</div>
          </div>

          <div class="hud-center">
            <div class="timer-box" id="hud-timer">${initial.timer}</div>
            <div class="match-badge" id="hud-match-label">${initial.matchLabel}</div>
            <button class="pause-btn" id="hud-pause-btn" type="button">PAUSE</button>
          </div>

          <div class="fighter-hud-bar p2">
            <div class="hud-name-line">
              <span class="hud-fighter-name" id="hud-p2-name">${initial.p2Name}</span>
              <span class="hud-hp-num" id="hud-p2-hp">${initial.p2Hp}/${initial.p2MaxHp}</span>
            </div>
            <div class="hp-track"><div class="hp-fill" id="hud-p2-hp-fill" style="width:100%"></div></div>
            <div class="sp-track"><div class="sp-fill" id="hud-p2-sp-fill" style="width:0%"></div></div>
            <div class="sp-ready-tag" id="hud-p2-sp-ready">SPECIAL 0%</div>
          </div>
        </div>

        <div class="announcer-banner-slot" id="announcer-banner-slot" aria-live="polite"></div>

        ${touchHtml}
        <div class="hud-bottom-hint" id="hud-bottom-hint">${hint}</div>
      </div>
      <div class="cinematic-layer" id="cinematic-layer" aria-hidden="true"></div>
      <div id="combat-overlay-slot"></div>
    `;

    this.hudRefs = {
      p1Name: this.root.querySelector<HTMLElement>('#hud-p1-name') ?? undefined,
      p2Name: this.root.querySelector<HTMLElement>('#hud-p2-name') ?? undefined,
      p1HpNum: this.root.querySelector<HTMLElement>('#hud-p1-hp') ?? undefined,
      p2HpNum: this.root.querySelector<HTMLElement>('#hud-p2-hp') ?? undefined,
      p1HpFill: this.root.querySelector<HTMLElement>('#hud-p1-hp-fill') ?? undefined,
      p2HpFill: this.root.querySelector<HTMLElement>('#hud-p2-hp-fill') ?? undefined,
      p1SpFill: this.root.querySelector<HTMLElement>('#hud-p1-sp-fill') ?? undefined,
      p2SpFill: this.root.querySelector<HTMLElement>('#hud-p2-sp-fill') ?? undefined,
      p1SpReady: this.root.querySelector<HTMLElement>('#hud-p1-sp-ready') ?? undefined,
      p2SpReady: this.root.querySelector<HTMLElement>('#hud-p2-sp-ready') ?? undefined,
      timer: this.root.querySelector<HTMLElement>('#hud-timer') ?? undefined,
      matchLabel: this.root.querySelector<HTMLElement>('#hud-match-label') ?? undefined,
      announcerSlot: this.root.querySelector<HTMLElement>('#announcer-banner-slot') ?? undefined,
      cinematicLayer: this.root.querySelector<HTMLElement>('#cinematic-layer') ?? undefined,
      pauseBtn: this.root.querySelector<HTMLElement>('#hud-pause-btn') ?? undefined,
      bottomHint: this.root.querySelector<HTMLElement>('#hud-bottom-hint') ?? undefined,
      touchControls: this.root.querySelector<HTMLElement>('#touch-controls') ?? undefined,
      touchSpecialBtn: this.root.querySelector<HTMLElement>('#touch-btn-special') ?? undefined,
      touchSpecialSub: this.root.querySelector<HTMLElement>('#touch-special-sub') ?? undefined,
    };

    this.root.querySelector('#hud-pause-btn')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.actions.onTogglePause();
    });

    if (showTouch && this.hudRefs.touchControls) {
      this.bindTouchControls(this.hudRefs.touchControls);
    }
  }

  public handleCinematicEvent(event: CinematicEvent): void {
    const layer = this.hudRefs.cinematicLayer;
    if (!layer) return;

    // Hide touch buttons, pause button, and bottom hint during cinematic KO / victory beats
    this.releaseTouchControls();
    this.hudRefs.touchControls?.classList.add('hidden');
    this.hudRefs.pauseBtn?.classList.add('hud-hidden');
    this.hudRefs.bottomHint?.classList.add('hud-hidden');

    if (event.type === 'ko_impact') {
      layer.innerHTML = `
        <div class="ko-screen-flash"></div>
        <div class="cinematic-vignette"></div>
        <div class="cinematic-bar-bottom"></div>
        <div class="ko-stamp-wrap">
          <div class="ko-stamp">K.O.!</div>
          <div class="ko-sub-tag">${event.loserName.toUpperCase()} KNOCKED OUT</div>
        </div>
      `;
    } else if (event.type === 'victory_start') {
      this.showAnnouncerBanner(null);
      layer.innerHTML = `
        <div class="cinematic-vignette"></div>
        <div class="cinematic-bar-bottom"></div>
        <div class="victory-ribbon-wrap">
          <div class="victory-ribbon" style="border-color:${event.accentHex}">
            <span class="victory-ribbon-kicker">${event.koType === 'KO' ? 'KNOCKOUT WINNER' : 'DECISION WINNER'}</span>
            <span class="victory-ribbon-name" style="color:${event.accentHex}">${event.winnerName}</span>
          </div>
        </div>
      `;
    }
  }

  public clearCinematicLayer(): void {
    if (this.hudRefs.cinematicLayer) {
      this.hudRefs.cinematicLayer.innerHTML = '';
    }
  }

  private clearAnnouncerBannerTimer(): void {
    if (this.announcerBannerTimer !== null) {
      window.clearTimeout(this.announcerBannerTimer);
      this.announcerBannerTimer = null;
    }
  }

  public showAnnouncerBanner(event: AnnouncerBannerEvent | null): void {
    this.clearAnnouncerBannerTimer();
    const slot = this.hudRefs.announcerSlot;
    if (!slot) return;
    if (!event) {
      slot.innerHTML = '';
      return;
    }

    const banner = document.createElement('div');
    banner.className = `announcer-banner tone-${event.tone}`;

    const kicker = document.createElement('div');
    kicker.className = 'announcer-kicker';
    kicker.textContent = event.kicker;

    const headline = document.createElement('div');
    headline.className = 'announcer-headline';
    headline.textContent = event.headline;

    banner.appendChild(kicker);
    banner.appendChild(headline);
    slot.innerHTML = '';
    slot.appendChild(banner);

    this.announcerBannerTimer = window.setTimeout(() => {
      this.announcerBannerTimer = null;
      if (this.hudRefs.announcerSlot === slot) {
        slot.innerHTML = '';
      }
    }, event.durationMs);
  }

  private bindTouchControls(container: HTMLElement): void {
    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-touch-action]')
    );
    const btnByAction = new Map<TouchAction, HTMLButtonElement>();
    for (const btn of buttons) {
      const action = btn.dataset.touchAction as TouchAction | undefined;
      if (action) {
        btnByAction.set(action, btn);
      }
    }

    const syncPressedState = (): void => {
      const activeActions = new Set<TouchAction>(this.activeTouchPointers.values());
      for (const [action, btn] of btnByAction.entries()) {
        const isHeld = activeActions.has(action);
        btn.classList.toggle('pressed', isHeld);
        this.actions.onTouchAction(action, isHeld);
      }
    };

    const pulseHaptic = (action: TouchAction): void => {
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(action === 'special' ? 24 : action === 'heavy' ? 16 : 10);
        }
      } catch {
        // Ignore on unsupported browsers
      }
    };

    const onContextMenu = (e: Event): void => {
      e.preventDefault();
    };
    container.addEventListener('contextmenu', onContextMenu);

    const onPointerDown = (e: PointerEvent): void => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        '[data-touch-action]'
      );
      if (!target) return;
      const action = target.dataset.touchAction as TouchAction | undefined;
      if (!action) return;

      e.preventDefault();
      this.actions.onAudioUnlock();

      // Do not capture pointer on left/right so thumb can slide smoothly between LEFT and RIGHT
      if (action !== 'left' && action !== 'right') {
        try {
          target.setPointerCapture(e.pointerId);
        } catch {
          // Ignore if capture is unsupported
        }
      }

      this.activeTouchPointers.set(e.pointerId, action);
      pulseHaptic(action);
      syncPressedState();
    };

    const onPointerMove = (e: PointerEvent): void => {
      const cur = this.activeTouchPointers.get(e.pointerId);
      if (cur !== 'left' && cur !== 'right') return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const hitBtn = el?.closest<HTMLButtonElement>('[data-touch-action]');
      const nextAction = hitBtn?.dataset.touchAction as TouchAction | undefined;
      if (nextAction === 'left' || nextAction === 'right') {
        if (nextAction !== cur) {
          this.activeTouchPointers.set(e.pointerId, nextAction);
          syncPressedState();
        }
      }
    };

    const onPointerEnd = (e: PointerEvent): void => {
      if (!this.activeTouchPointers.has(e.pointerId)) return;
      this.activeTouchPointers.delete(e.pointerId);
      syncPressedState();
    };

    const onWindowBlur = (): void => {
      if (this.activeTouchPointers.size === 0) return;
      this.activeTouchPointers.clear();
      syncPressedState();
    };

    container.addEventListener('pointerdown', onPointerDown, { passive: false });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerEnd, { passive: true });
    window.addEventListener('pointercancel', onPointerEnd, { passive: true });
    window.addEventListener('blur', onWindowBlur);

    this.cleanupTouchListeners = () => {
      container.removeEventListener('contextmenu', onContextMenu);
      container.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      window.removeEventListener('blur', onWindowBlur);
    };
  }

  public updateCombatHud(snap: CombatHudSnapshot): void {
    const r = this.hudRefs;
    if (!r.p1HpFill || !r.p2HpFill) return;
    if (r.p1HpNum) r.p1HpNum.textContent = `${snap.p1Hp}/${snap.p1MaxHp}`;
    if (r.p2HpNum) r.p2HpNum.textContent = `${snap.p2Hp}/${snap.p2MaxHp}`;
    r.p1HpFill.style.width = `${Math.max(0, Math.min(100, (snap.p1Hp / snap.p1MaxHp) * 100))}%`;
    r.p2HpFill.style.width = `${Math.max(0, Math.min(100, (snap.p2Hp / snap.p2MaxHp) * 100))}%`;
    const p1Ready = snap.p1Special >= 100;
    const p2Ready = snap.p2Special >= 100;
    if (r.p1SpFill) {
      r.p1SpFill.style.width = `${Math.min(100, snap.p1Special)}%`;
      r.p1SpFill.parentElement?.classList.toggle('ready', p1Ready);
    }
    if (r.p2SpFill) {
      r.p2SpFill.style.width = `${Math.min(100, snap.p2Special)}%`;
      r.p2SpFill.parentElement?.classList.toggle('ready', p2Ready);
    }
    if (r.p1SpReady) {
      r.p1SpReady.classList.toggle('ready', p1Ready);
      r.p1SpReady.textContent = p1Ready
        ? this.touchControlsShown
          ? `${snap.p1SpecialName.toUpperCase()} READY!`
          : `${snap.p1SpecialName.toUpperCase()} READY! (L)`
        : `SPECIAL ${Math.floor(snap.p1Special)}%`;
    }
    if (r.p2SpReady) {
      r.p2SpReady.classList.toggle('ready', p2Ready);
      r.p2SpReady.textContent = p2Ready
        ? `${snap.p2SpecialName.toUpperCase()} READY!`
        : `SPECIAL ${Math.floor(snap.p2Special)}%`;
    }
    if (r.touchSpecialBtn) {
      r.touchSpecialBtn.classList.toggle('special-ready', p1Ready);
    }
    if (r.touchSpecialSub) {
      r.touchSpecialSub.textContent = p1Ready ? 'READY!' : `${Math.floor(snap.p1Special)}%`;
    }
    if (r.timer) r.timer.textContent = String(snap.timer);
  }

  public renderPauseOverlay(paused: boolean): void {
    const slot = this.root.querySelector('#combat-overlay-slot');
    if (!slot) return;
    if (this.hudRefs.touchControls) {
      this.hudRefs.touchControls.classList.toggle('hidden', paused);
    }
    if (paused) {
      this.activeTouchPointers.clear();
      this.actions.onClearTouchInput();
      this.root.querySelectorAll('.touch-btn.pressed').forEach((el) => {
        el.classList.remove('pressed');
      });
    }
    if (!paused) {
      slot.innerHTML = '';
      return;
    }
    slot.innerHTML = `
      <div class="modal-backdrop">
        <div class="result-card">
          <h2 class="result-headline win">PAUSED</h2>
          <div class="result-actions">
            <button class="primary-cta" id="btn-resume" type="button">RESUME</button>
            <button class="sec-btn" id="btn-restart" type="button">REMATCH</button>
            <button class="sec-btn" id="btn-home" type="button">HOME</button>
          </div>
        </div>
      </div>
    `;
    slot.querySelector('#btn-resume')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.actions.onTogglePause();
    });
    slot.querySelector('#btn-restart')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.actions.onRematch();
    });
    slot.querySelector('#btn-home')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.actions.onReturnHome();
    });
  }

  public renderResultOverlay(result: MatchResult, totalCoins: number): void {
    this.releaseTouchControls();
    this.clearCinematicLayer();
    if (this.hudRefs.touchControls) {
      this.hudRefs.touchControls.classList.add('hidden');
    }
    this.hudRefs.pauseBtn?.classList.add('hud-hidden');
    this.hudRefs.bottomHint?.classList.add('hud-hidden');

    const slot = this.root.querySelector('#combat-overlay-slot') ?? this.root;
    const isWin = result.winner === 'p1';
    const headline =
      result.mode === 'custom_2p'
        ? isWin
          ? 'PLAYER 1 WINS!'
          : 'PLAYER 2 WINS!'
        : isWin
          ? result.koType === 'KO'
            ? 'K.O. VICTORY!'
            : 'DECISION WIN!'
          : 'DEFEAT';

    const hasNextStory =
      isWin &&
      result.mode === 'story' &&
      result.storyLevel &&
      result.storyLevel.index < STORY_LEVELS.length;

    slot.innerHTML = `
      <div class="result-overlay">
        <div class="result-card">
          <h2 class="result-headline ${isWin ? 'win' : 'lose'}">${headline}</h2>
          <div style="font-size:14px;color:#cbd5e1">
            ${result.storyLevel ? `${formatStoryIndicator(result.storyLevel.index)} • Winner: <strong>${result.winnerName}</strong>` : `Winner: <strong>${result.winnerName}</strong> • Ring Apex Clash`}
          </div>
          <div class="result-coins">
            <span class="coin-dot"></span>
            <span>+${result.coinsEarned} COINS EARNED</span>
          </div>
          <div style="font-size:12px;color:#94a3b8">Total Balance: ${totalCoins} Coins</div>
          <div class="result-actions">
            ${hasNextStory ? `<button class="primary-cta" id="btn-next-level" type="button">NEXT LEVEL</button>` : ''}
            <button class="${hasNextStory ? 'sec-btn' : 'primary-cta'}" id="btn-rematch" type="button">REMATCH</button>
            <button class="sec-btn" id="btn-result-home" type="button">HOME</button>
          </div>
        </div>
      </div>
    `;

    slot.querySelector('#btn-next-level')?.addEventListener('click', () => {
      this.actions.onClickSound();
      if (result.storyLevel) {
        this.actions.onStartStoryLevel(result.storyLevel.index + 1);
      }
    });
    slot.querySelector('#btn-rematch')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.actions.onRematch();
    });
    slot.querySelector('#btn-result-home')?.addEventListener('click', () => {
      this.actions.onClickSound();
      this.actions.onReturnHome();
    });
  }
}
