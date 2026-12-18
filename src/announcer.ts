import type { SoundEngine } from './audio';
import { ARENAS } from './data';
import type { ArenaId } from './types';

export type AnnouncerEventKind =
  | 'round_start'
  | 'combo'
  | 'knockdown'
  | 'low_hp'
  | 'ko'
  | 'winner';

export interface AnnouncerBannerEvent {
  kicker: string;
  headline: string;
  tone: 'gold' | 'cyan' | 'orange' | 'red';
  durationMs: number;
}

interface QueuedCallout {
  kind: AnnouncerEventKind;
  spokenText: string;
  banner: AnnouncerBannerEvent;
  priority: number;
  pitch: number;
  rate: number;
  syllables: number;
}

const SPECIAL_SPOKEN_NAMES: Record<string, string> = {
  SUMOX: 'Sumo X',
  BOULDA: 'Boulda',
  ZEPHYR: 'Zephyr',
  VORTEX: 'Vortex',
  SPARK: 'Spark',
  TITAN: 'Titan',
  GOLIATH: 'Goliath',
  ANVIL: 'Anvil',
  STRIDE: 'Stride',
  REACHER: 'Reacher',
  APEX: 'Apex',
  BLINK: 'Blink',
  PEBBLE: 'Pebble',
  ZIP: 'Zip',
  CRATER: 'Crater',
  PHANTOM: 'Phantom',
};

/** Converts ALL-CAPS fighter names into natural Title Case so TTS never spells them out. */
export function formatSpokenName(rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return 'Fighter';
  const upper = trimmed.toUpperCase();
  if (SPECIAL_SPOKEN_NAMES[upper]) {
    return SPECIAL_SPOKEN_NAMES[upper];
  }
  return trimmed
    .split(/\s+/)
    .map((word) => {
      const wUpper = word.toUpperCase();
      if (SPECIAL_SPOKEN_NAMES[wUpper]) return SPECIAL_SPOKEN_NAMES[wUpper];
      if (/^[IVXLCDM]+$/i.test(word) && word.length <= 3) return word;
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

function pickRandom<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

export class RingAnnouncer {
  private enabled = true;
  private unlocked = false;
  private preferredVoice: SpeechSynthesisVoice | null = null;
  private voicesBound = false;
  private speaking = false;
  private speakGuardTimer: number | null = null;
  private lastFlavorAt = -10000;
  private lastKindAt: Partial<Record<AnnouncerEventKind, number>> = {};
  private lowHpAnnounced = new Set<'p1' | 'p2'>();
  private calloutCount = 0;
  private lastLine = '';

  constructor(
    private readonly audio: SoundEngine,
    private readonly onBanner?: (event: AnnouncerBannerEvent | null) => void
  ) {
    this.bindVoiceDiscovery();
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', this.handleUnload);
    }
  }

  private handleUnload = (): void => {
    this.cancelSpeechOnly();
  };

  private hasSpeechApi(): boolean {
    return (
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof window.speechSynthesis !== 'undefined' &&
      typeof SpeechSynthesisUtterance !== 'undefined'
    );
  }

  private bindVoiceDiscovery(): void {
    if (!this.hasSpeechApi() || this.voicesBound) return;
    this.voicesBound = true;
    const refresh = () => {
      this.preferredVoice = this.selectAnnouncerVoice();
    };
    refresh();
    try {
      window.speechSynthesis.addEventListener?.('voiceschanged', refresh);
    } catch {
      // Older browsers only support onvoiceschanged
      window.speechSynthesis.onvoiceschanged = refresh;
    }
  }

  private selectAnnouncerVoice(): SpeechSynthesisVoice | null {
    if (!this.hasSpeechApi()) return null;
    let voices: SpeechSynthesisVoice[] = [];
    try {
      voices = window.speechSynthesis.getVoices();
    } catch {
      return null;
    }
    if (!voices || voices.length === 0) return null;

    const english = voices.filter((v) => /^en(-|_|$)/i.test(v.lang));
    const pool = english.length > 0 ? english : voices;

    let best: SpeechSynthesisVoice | null = null;
    let bestScore = -1;

    for (const v of pool) {
      let score = 0;
      const name = v.name.toLowerCase();
      const lang = v.lang.toLowerCase();

      if (lang.startsWith('en-us')) score += 20;
      else if (lang.startsWith('en-gb') || lang.startsWith('en-au')) score += 16;
      else if (lang.startsWith('en')) score += 10;

      // Prefer deeper / crisp broadcast-style English voices when available
      if (
        /\b(david|guy|andrew|mark|daniel|alex|aaron|fred|ryan|eric|christopher|arthur|oliver|george|james|thomas)\b/.test(
          name
        )
      ) {
        score += 30;
      }
      if (/google us english|microsoft .* natural|enhanced|premium/.test(name)) {
        score += 18;
      }
      if (v.localService) {
        score += 5;
      }
      if (v.default) {
        score += 3;
      }
      // Avoid robotic novelty voices if better ones exist
      if (/zarvox|trinoids|whisper|bells|boing|bubbles/.test(name)) {
        score -= 40;
      }

      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }

    return best;
  }

  public unlock(): void {
    this.unlocked = true;
    this.bindVoiceDiscovery();
    if (!this.preferredVoice) {
      this.preferredVoice = this.selectAnnouncerVoice();
    }
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.cancelSpeechOnly();
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getDebugState(): { lastLine: string; calloutCount: number; enabled: boolean } {
    return {
      lastLine: this.lastLine,
      calloutCount: this.calloutCount,
      enabled: this.enabled,
    };
  }

  public resetMatchState(): void {
    this.lowHpAnnounced.clear();
    this.lastFlavorAt = -10000;
    this.lastKindAt = {};
    this.cancel();
  }

  public cancel(): void {
    this.cancelSpeechOnly();
    this.onBanner?.(null);
  }

  private cancelSpeechOnly(): void {
    this.speaking = false;
    if (this.speakGuardTimer !== null) {
      window.clearTimeout(this.speakGuardTimer);
      this.speakGuardTimer = null;
    }
    if (this.hasSpeechApi()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser speechSynthesis cancel errors
      }
    }
  }

  // ==================== PUBLIC MATCH CALLOUT TRIGGERS ====================

  public announceRoundStart(arenaId: ArenaId, matchLabel?: string): void {
    this.lowHpAnnounced.clear();
    this.lastFlavorAt = -10000;
    this.lastKindAt = {};

    const arenaName = ARENAS[arenaId]?.name ?? 'Apex Ring';
    const spokenVariants = [
      'Round 1... Fight!',
      'Touch gloves... Fight!',
      'Round 1! Let them fight!',
    ];
    const spoken = pickRandom(spokenVariants);
    const kicker = matchLabel
      ? `RING ANNOUNCER • ${arenaName.toUpperCase()}`
      : `LIVE FROM ${arenaName.toUpperCase()}`;

    this.dispatch({
      kind: 'round_start',
      spokenText: spoken,
      banner: {
        kicker,
        headline: 'ROUND 1 — FIGHT!',
        tone: 'gold',
        durationMs: 1750,
      },
      priority: 2,
      pitch: 0.84,
      rate: 1.12,
      syllables: 3,
    });
  }

  public announceCombo(attackerName: string, comboCount: number): void {
    if (comboCount < 3) return;
    const spokenName = formatSpokenName(attackerName);
    const options =
      comboCount >= 5
        ? [
            { spoken: `Unstoppable combo by ${spokenName}!`, headline: `${comboCount}-HIT FURY!` },
            { spoken: `What a relentless barrage!`, headline: `${comboCount}-HIT BARRAGE!` },
          ]
        : [
            { spoken: 'What a combo!', headline: `${comboCount}-HIT COMBO!` },
            { spoken: `${spokenName} lights it up!`, headline: `WHAT A COMBO!` },
            { spoken: 'Three-piece combination!', headline: `${comboCount}-HIT COMBO!` },
          ];
    const choice = pickRandom(options);
    this.dispatch({
      kind: 'combo',
      spokenText: choice.spoken,
      banner: {
        kicker: 'RING ANNOUNCER',
        headline: choice.headline,
        tone: 'cyan',
        durationMs: 1450,
      },
      priority: 1,
      pitch: 0.9,
      rate: 1.18,
      syllables: 4,
    });
  }

  public announceKnockdown(defenderName: string, isSpecial: boolean): void {
    const spokenName = formatSpokenName(defenderName);
    const options = isSpecial
      ? [
          { spoken: `Huge knockdown! ${spokenName} goes flying!`, headline: 'HUGE KNOCKDOWN!' },
          { spoken: 'What a devastating hit!', headline: 'WHAT A HIT!' },
          { spoken: `Timber! ${spokenName} gets rocked!`, headline: 'CRUSHING BLOW!' },
        ]
      : [
          { spoken: 'What a hit!', headline: 'WHAT A HIT!' },
          { spoken: 'Knockdown!', headline: 'KNOCKDOWN!' },
          { spoken: `Massive shot on ${spokenName}!`, headline: 'MASSIVE SHOT!' },
        ];
    const choice = pickRandom(options);
    this.dispatch({
      kind: 'knockdown',
      spokenText: choice.spoken,
      banner: {
        kicker: 'RING ANNOUNCER',
        headline: choice.headline,
        tone: 'orange',
        durationMs: 1500,
      },
      priority: 1,
      pitch: 0.82,
      rate: 1.15,
      syllables: 3,
    });
  }

  public announceLowHpDanger(slot: 'p1' | 'p2', defenderName: string): void {
    if (this.lowHpAnnounced.has(slot)) return;
    this.lowHpAnnounced.add(slot);

    const spokenName = formatSpokenName(defenderName);
    const options = [
      { spoken: `${spokenName} is on the ropes!`, headline: `${defenderName.toUpperCase()} ON THE ROPES!` },
      { spoken: `Danger zone! ${spokenName} is reeling!`, headline: 'ON THE ROPES!' },
      { spoken: `One big shot could end it!`, headline: 'FINISH IN SIGHT!' },
    ];
    const choice = pickRandom(options);
    this.dispatch({
      kind: 'low_hp',
      spokenText: choice.spoken,
      banner: {
        kicker: 'DANGER ZONE',
        headline: choice.headline,
        tone: 'red',
        durationMs: 1550,
      },
      priority: 1,
      pitch: 0.88,
      rate: 1.16,
      syllables: 4,
    });
  }

  public announceKO(defenderName: string): void {
    const spokenName = formatSpokenName(defenderName);
    const spoken = pickRandom([
      `Knockout! ${spokenName} is out cold!`,
      'Down and out! Knockout!',
      'Knockout!',
    ]);
    this.dispatch({
      kind: 'ko',
      spokenText: spoken,
      banner: {
        kicker: 'IT IS ALL OVER',
        headline: 'KNOCKOUT!',
        tone: 'red',
        durationMs: 1650,
      },
      priority: 3,
      pitch: 0.78,
      rate: 1.08,
      syllables: 3,
    });
  }

  public announceWinner(winnerName: string, koType: 'KO' | 'TIME'): void {
    const spokenName = formatSpokenName(winnerName);
    const spoken =
      koType === 'KO'
        ? pickRandom([
            `Knockout! ${spokenName} wins!`,
            `${spokenName} takes the victory!`,
            `Your winner by knockout, ${spokenName}!`,
          ])
        : pickRandom([
            `Time! ${spokenName} wins by decision!`,
            `${spokenName} takes the victory!`,
          ]);

    this.dispatch({
      kind: 'winner',
      spokenText: spoken,
      banner: {
        kicker: koType === 'KO' ? 'WINNER BY KNOCKOUT' : 'WINNER BY DECISION',
        headline: `${winnerName.toUpperCase()} WINS!`,
        tone: 'gold',
        durationMs: 2400,
      },
      priority: 3,
      pitch: 0.8,
      rate: 1.06,
      syllables: 5,
    });
  }

  // ==================== CORE DISPATCH & VOICE + PA SYNTH ====================

  private dispatch(callout: QueuedCallout): void {
    const now = performance.now();

    // Throttle low-priority mid-fight flavor callouts so they never spam or cut off active speech
    if (callout.priority === 1) {
      if (this.speaking) return;
      if (now - this.lastFlavorAt < 3400) return;
      const lastSame = this.lastKindAt[callout.kind] ?? -10000;
      const minKindGap = callout.kind === 'combo' ? 5200 : 4400;
      if (now - lastSame < minKindGap) return;
      this.lastFlavorAt = now;
    }

    this.lastKindAt[callout.kind] = now;
    this.calloutCount += 1;
    this.lastLine = callout.spokenText;

    // Always show the punchy on-screen broadcast banner synced to the moment
    this.onBanner?.(callout.banner);

    // Respect the Settings SFX toggle for all announcer audio (Web Speech + PA synth)
    if (!this.enabled) return;

    // Higher-priority callouts cleanly interrupt any ongoing utterance
    if (callout.priority >= 2) {
      this.cancelSpeechOnly();
    }

    const speechDispatched = this.trySpeakWebSpeech(callout);
    // Always layer the crisp stadium PA mic/chime stinger; add formant vocal cadence when TTS is unavailable
    this.audio.playAnnouncerPA(callout.kind, !speechDispatched, callout.syllables);
  }

  private trySpeakWebSpeech(callout: QueuedCallout): boolean {
    if (!this.hasSpeechApi() || !this.unlocked) return false;

    try {
      const synth = window.speechSynthesis;
      // Check if voices exist; some headless/restricted browsers have 0 voices and stay silent
      if (!this.preferredVoice) {
        this.preferredVoice = this.selectAnnouncerVoice();
      }
      const hasVoices = Boolean(this.preferredVoice) || synth.getVoices().length > 0;

      const utter = new SpeechSynthesisUtterance(callout.spokenText);
      utter.lang = this.preferredVoice?.lang || 'en-US';
      if (this.preferredVoice) {
        utter.voice = this.preferredVoice;
      }
      utter.pitch = callout.pitch;
      utter.rate = callout.rate;
      utter.volume = 0.94;

      this.speaking = true;
      const clearSpeaking = () => {
        this.speaking = false;
        if (this.speakGuardTimer !== null) {
          window.clearTimeout(this.speakGuardTimer);
          this.speakGuardTimer = null;
        }
      };

      utter.onend = clearSpeaking;
      utter.onerror = clearSpeaking;

      // Safety fallback in case the browser drops the onend callback
      if (this.speakGuardTimer !== null) {
        window.clearTimeout(this.speakGuardTimer);
      }
      this.speakGuardTimer = window.setTimeout(clearSpeaking, 2800);

      synth.speak(utter);
      return hasVoices;
    } catch {
      this.speaking = false;
      return false;
    }
  }

  public dispose(): void {
    this.cancel();
    if (typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this.handleUnload);
    }
  }
}
