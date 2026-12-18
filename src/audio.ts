import type { CrowdChantStyle, CrowdDebugState, SpecialStyle } from './types';

export type CrowdSurgeReason = 'rope_bounce' | 'combo' | 'knockdown' | 'corner_hit' | 'danger';

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private crowdGain: GainNode | null = null;
  private crowdSwellGain: GainNode | null = null;
  private crowdChantGain: GainNode | null = null;

  private musicEnabled = true;
  private sfxEnabled = true;
  private unlocked = false;
  private paused = false;

  private seqTimer: number | null = null;
  private step = 0;
  private inCombat = false;
  private highIntensity = false;

  private noiseBuffer: AudioBuffer | null = null;
  private crowdBuffer: AudioBuffer | null = null;
  private crowdNodesStarted = false;
  private crowdSource: AudioBufferSourceNode | null = null;
  private crowdLfo: OscillatorNode | null = null;
  private lastCheerTime = 0;

  // Dynamic crowd reaction chant & hype surge state
  private crowdEnergy = 0;
  private crowdImpulse = 0;
  private crowdCornered = false;
  private crowdLowHp = false;
  private crowdDanger = false;
  private crowdChantStyle: CrowdChantStyle = 'none';
  private crowdSurgeCount = 0;
  private lastSurgeSoundTime = 0;

  public isRunning(): boolean {
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  public unlock(): void {
    if (this.unlocked && this.ctx) {
      if (this.ctx.state !== 'running') {
        void this.ctx.resume().catch(() => {});
      }
      return;
    }
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.78;
      this.masterGain.connect(this.ctx.destination);

      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = this.musicEnabled ? 0.34 : 0;
      this.musicGain.connect(this.masterGain);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = this.sfxEnabled ? 0.85 : 0;
      this.sfxGain.connect(this.masterGain);

      this.crowdGain = this.ctx.createGain();
      this.crowdGain.gain.value = this.sfxEnabled ? (this.inCombat ? 0.24 : 0.05) : 0;
      this.crowdGain.connect(this.masterGain);

      this.crowdSwellGain = this.ctx.createGain();
      this.crowdSwellGain.gain.value = 1.0;
      this.crowdSwellGain.connect(this.crowdGain);

      this.crowdChantGain = this.ctx.createGain();
      this.crowdChantGain.gain.value = 0.0;
      this.crowdChantGain.connect(this.crowdGain);

      this.buildSharedNoiseBuffers();
      this.startCrowdAmbience();

      this.unlocked = true;

      // Play a 1-sample silent buffer to reliably unlock audio output on Android Chrome & iOS Safari
      try {
        const silent = this.ctx.createBuffer(1, 1, 22050);
        const src = this.ctx.createBufferSource();
        src.buffer = silent;
        src.connect(this.ctx.destination);
        src.start(0);
      } catch {
        // Ignore if context cannot schedule yet
      }

      if (this.ctx.state !== 'running') {
        void this.ctx.resume().catch(() => {});
      }
      this.startSequencer();
    } catch {
      // AudioContext unavailable in restricted environments
    }
  }

  private buildSharedNoiseBuffers(): void {
    if (!this.ctx) return;
    const sr = this.ctx.sampleRate;

    // 1s white noise buffer for crisp percussion & impacts
    const shortLen = sr;
    const nBuf = this.ctx.createBuffer(1, shortLen, sr);
    const nData = nBuf.getChannelData(0);
    for (let i = 0; i < shortLen; i++) {
      nData[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = nBuf;

    // 3s seamless pink-ish noise buffer for warm stadium crowd murmur
    const crowdLen = sr * 3;
    const cBuf = this.ctx.createBuffer(1, crowdLen, sr);
    const cData = cBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < crowdLen; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      cData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
    // Smooth loop seam crossfade over last 2048 samples
    const fade = Math.min(2048, Math.floor(crowdLen * 0.05));
    for (let i = 0; i < fade; i++) {
      const a = i / fade;
      cData[crowdLen - fade + i] = cData[crowdLen - fade + i] * (1 - a) + cData[i] * a;
    }
    this.crowdBuffer = cBuf;
  }

  private startCrowdAmbience(): void {
    if (!this.ctx || !this.crowdBuffer || !this.crowdSwellGain || this.crowdNodesStarted) return;
    this.crowdNodesStarted = true;

    const src = this.ctx.createBufferSource();
    src.buffer = this.crowdBuffer;
    src.loop = true;

    // Three parallel vocal-formant filters to emulate thousands of stadium voices murmuring
    const fLow = this.ctx.createBiquadFilter();
    fLow.type = 'bandpass';
    fLow.frequency.value = 340;
    fLow.Q.value = 1.1;

    const fMid = this.ctx.createBiquadFilter();
    fMid.type = 'bandpass';
    fMid.frequency.value = 880;
    fMid.Q.value = 1.6;

    const fHigh = this.ctx.createBiquadFilter();
    fHigh.type = 'bandpass';
    fHigh.frequency.value = 2050;
    fHigh.Q.value = 1.8;

    const gLow = this.ctx.createGain();
    gLow.gain.value = 0.55;
    const gMid = this.ctx.createGain();
    gMid.gain.value = 0.65;
    const gHigh = this.ctx.createGain();
    gHigh.gain.value = 0.30;

    src.connect(fLow);
    src.connect(fMid);
    src.connect(fHigh);
    fLow.connect(gLow);
    fMid.connect(gMid);
    fHigh.connect(gHigh);
    gLow.connect(this.crowdSwellGain);
    gMid.connect(this.crowdSwellGain);
    gHigh.connect(this.crowdSwellGain);

    // Subtle organic breathing LFO on crowd mid-formant frequency
    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.value = 0.24;
    lfoGain.gain.value = 110;
    lfo.connect(lfoGain);
    lfoGain.connect(fMid.frequency);

    src.start();
    lfo.start();
    this.crowdSource = src;
    this.crowdLfo = lfo;
  }

  public setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    this.updateMixGains();
  }

  public setSfxEnabled(enabled: boolean): void {
    this.sfxEnabled = enabled;
    this.updateMixGains();
  }

  public setCombatMode(combat: boolean): void {
    this.inCombat = combat;
    if (!combat) {
      this.highIntensity = false;
      this.resetCrowdTension();
    }
    this.updateMixGains();
  }

  public setHighIntensity(intense: boolean): void {
    this.highIntensity = intense;
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    this.updateMixGains();
  }

  public resetCrowdTension(): void {
    this.crowdEnergy = 0;
    this.crowdImpulse = 0;
    this.crowdCornered = false;
    this.crowdLowHp = false;
    this.crowdDanger = false;
    this.crowdChantStyle = 'none';
    if (this.ctx && this.crowdChantGain) {
      this.crowdChantGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.14);
    }
    this.updateMixGains();
  }

  public getCrowdEnergy(): number {
    return this.crowdEnergy;
  }

  public getCrowdDebugState(): CrowdDebugState {
    return {
      energy: Number(this.crowdEnergy.toFixed(3)),
      style: this.crowdChantStyle,
      surgeCount: this.crowdSurgeCount,
      cornered: this.crowdCornered,
      lowHp: this.crowdLowHp,
      danger: this.crowdDanger,
    };
  }

  /**
   * Updates continuous crowd reaction energy based on corner pressure and low-health drama.
   * Smoothly swells when tension rises and ducks back down when fighters return to center.
   */
  public updateCrowdTension(
    corneredPressure: number,
    lowHpIntensity: number,
    dangerState: boolean,
    dt: number
  ): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    const clampedCorner = Math.max(0, Math.min(1, corneredPressure));
    const clampedLowHp = Math.max(0, Math.min(1, lowHpIntensity));

    // Smoothly decay transient hype impulses (rope bounces, combos, knockdowns)
    this.crowdImpulse = Math.max(0, this.crowdImpulse - safeDt * 0.48);

    this.crowdCornered = clampedCorner >= 0.28;
    this.crowdLowHp = clampedLowHp > 0.02;
    this.crowdDanger = dangerState;

    const targetEnergy = this.inCombat && !this.paused
      ? Math.max(
          0,
          Math.min(
            1,
            clampedCorner * 0.62 +
              clampedLowHp * 0.68 +
              (dangerState ? 0.24 : 0) +
              this.crowdImpulse * 0.72
          )
        )
      : 0;

    // Fast swell when hype rises, gentle non-fatiguing duck when fighters reset to center
    const rate = targetEnergy > this.crowdEnergy ? 4.8 : 1.35;
    this.crowdEnergy += (targetEnergy - this.crowdEnergy) * Math.min(1, safeDt * rate);
    if (this.crowdEnergy < 0.005) this.crowdEnergy = 0;

    // Select active rhythmic chant cadence
    if (!this.inCombat || this.paused || this.crowdEnergy < 0.16) {
      this.crowdChantStyle = 'none';
    } else if (dangerState || clampedLowHp >= 0.78) {
      this.crowdChantStyle = 'danger';
    } else if (this.crowdImpulse >= 0.34) {
      this.crowdChantStyle = 'hype';
    } else if (clampedCorner >= 0.32) {
      this.crowdChantStyle = 'corner';
    } else if (clampedLowHp > 0.02) {
      this.crowdChantStyle = 'low_hp';
    } else {
      this.crowdChantStyle = 'hype';
    }

    if (this.ctx) {
      const now = this.ctx.currentTime;
      if (this.crowdChantGain) {
        const chantDrive =
          this.sfxEnabled && this.inCombat && !this.paused && this.crowdEnergy >= 0.16
            ? Math.min(1, (this.crowdEnergy - 0.14) / 0.86)
            : 0;
        this.crowdChantGain.gain.setTargetAtTime(chantDrive * 0.92, now, 0.12);
      }
      if (this.crowdGain && this.sfxEnabled && this.inCombat && !this.paused) {
        const dynamicBase = 0.22 + this.crowdEnergy * 0.20;
        this.crowdGain.gain.setTargetAtTime(dynamicBase, now, 0.15);
      }
    }
  }

  /**
   * Triggers a discrete crowd surge impulse (rope bounce, corner hit, big combo, knockdown, danger).
   */
  public triggerCrowdSurge(reason: CrowdSurgeReason, amount = 0.45): void {
    if (!this.inCombat) return;
    const boost = Math.max(0.15, Math.min(0.95, amount));
    this.crowdImpulse = Math.min(1.0, Math.max(this.crowdImpulse, boost) + boost * 0.22);
    this.crowdEnergy = Math.min(1.0, Math.max(this.crowdEnergy, boost * 0.78));
    this.crowdSurgeCount += 1;

    if (!this.ctx || !this.sfxEnabled || this.paused) return;
    const now = this.ctx.currentTime;

    // Swell ambient murmur immediately
    if (this.crowdSwellGain) {
      const peak =
        reason === 'danger' || reason === 'knockdown'
          ? 2.25
          : reason === 'rope_bounce'
            ? 1.95
            : 1.65;
      const hold = reason === 'danger' || reason === 'knockdown' ? 0.75 : 0.45;
      this.crowdSwellGain.gain.cancelScheduledValues(now);
      this.crowdSwellGain.gain.setTargetAtTime(peak, now, 0.06);
      this.crowdSwellGain.gain.setTargetAtTime(1.0, now + hold, 0.55);
    }

    // Throttle discrete vocal gasp/surge bursts so rapid hits stay clean
    if (now - this.lastSurgeSoundTime < 0.42) return;
    this.lastSurgeSoundTime = now;

    if (reason === 'rope_bounce') {
      // Collective stadium "WHOA-OH!" gasp + quick vocal swell on rope rebound
      this.playCrowdRoar(now, 0.55, 0.16);
      this.playChantChord(now + 0.02, 195, 255, 480, 1020, 0.34, 0.13);
    } else if (reason === 'danger') {
      // Dramatic low-HP crowd gasp & rising tension roar
      this.playCrowdRoar(now, 0.85, 0.22);
      this.playChantChord(now + 0.03, 210, 275, 560, 1280, 0.42, 0.16);
    } else if (reason === 'knockdown') {
      this.playCrowdRoar(now, 0.72, 0.20);
      this.playChantChord(now + 0.02, 240, 175, 460, 960, 0.36, 0.15);
    } else if (reason === 'combo') {
      this.playChantChord(now + 0.01, 200, 245, 620, 1480, 0.26, 0.12);
    } else if (reason === 'corner_hit') {
      this.playChantChord(now + 0.01, 185, 215, 520, 1140, 0.20, 0.09);
    }
  }

  private updateMixGains(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.musicGain) {
      const targetMusic = !this.musicEnabled ? 0.0 : this.paused ? 0.12 : this.inCombat ? 0.36 : 0.28;
      this.musicGain.gain.setTargetAtTime(targetMusic, now, 0.06);
    }
    if (this.sfxGain) {
      this.sfxGain.gain.setTargetAtTime(this.sfxEnabled ? 0.85 : 0.0, now, 0.02);
    }
    if (this.crowdGain) {
      const targetCrowd = !this.sfxEnabled
        ? 0.0
        : this.paused
          ? 0.04
          : this.inCombat
            ? this.highIntensity
              ? Math.max(0.32, 0.22 + this.crowdEnergy * 0.20)
              : 0.22 + this.crowdEnergy * 0.20
            : 0.04;
      this.crowdGain.gain.setTargetAtTime(targetCrowd, now, 0.12);
    }
    if (this.crowdChantGain && (!this.sfxEnabled || this.paused || !this.inCombat)) {
      this.crowdChantGain.gain.setTargetAtTime(0.0, now, 0.08);
    }
  }

  // ==================== PROCEDURAL ARENA MUSIC & CROWD CHANTS ====================

  private startSequencer(): void {
    if (this.seqTimer !== null) return;
    // 136 BPM -> 16th note = ~110.3 ms
    const stepMs = 110;
    this.seqTimer = window.setInterval(() => {
      if (!this.ctx || this.paused) return;
      if (this.ctx.state !== 'running') return;
      if (this.musicGain && this.musicEnabled) {
        this.playMusicStep(this.step);
      }
      if (this.sfxEnabled && this.inCombat && this.crowdEnergy >= 0.16) {
        this.playCrowdChantStep(this.step);
      }
      this.step = (this.step + 1) % 64;
    }, stepMs);
  }

  private playMusicStep(step: number): void {
    if (!this.ctx || !this.musicGain) return;
    const now = this.ctx.currentTime;
    const barStep = step % 16;
    const phrase = Math.floor(step / 16); // 0..3 (4-bar loop)

    // --- KICK ---
    const combatKick = [0, 3, 6, 8, 10, 14];
    const menuKick = [0, 6, 8, 14];
    const kicks = this.inCombat ? combatKick : menuKick;
    if (kicks.includes(barStep)) {
      this.synthKick(now, this.inCombat ? 0.56 : 0.36);
    }

    // --- SNARE / CLAP ---
    if (barStep === 4 || barStep === 12) {
      this.synthSnare(now, this.inCombat ? 0.32 : 0.18);
    } else if (this.inCombat && phrase === 3 && (barStep === 14 || barStep === 15)) {
      // Bar 4 fill roll
      this.synthSnare(now, 0.22);
    }

    // --- HI-HATS ---
    if (this.inCombat) {
      if (barStep % 2 === 1) {
        this.synthHat(now, this.highIntensity ? 0.12 : 0.09, barStep === 15 ? 0.08 : 0.032);
      } else if (this.highIntensity && barStep % 4 === 2) {
        this.synthHat(now, 0.06, 0.025);
      }
    } else if (barStep % 4 === 2) {
      this.synthHat(now, 0.055, 0.035);
    }

    // --- BASSLINE (4-bar E minor / C / D / B arena progression) ---
    const rootByPhrase = [82.41, 82.41, 65.41, 73.42]; // E2, E2, C2, D2
    const root = rootByPhrase[phrase];
    const bassPattern = this.inCombat
      ? [1, 0, 1, 1.189, 1.335, 0, 1.189, 1, 1, 0, 1.5, 1.335, 1.189, 0, 1.335, 1.5]
      : [1, 0, 0, 1, 1.189, 0, 1, 0, 1, 0, 1.335, 0, 1.189, 0, 1, 0];
    const mult = bassPattern[barStep];
    if (mult > 0) {
      this.synthBass(now, root * mult, this.inCombat ? 0.095 : 0.14, this.inCombat ? 0.30 : 0.20);
    }

    // --- MENU ARENA CHORD STABS / PAD ---
    if (!this.inCombat && (barStep === 0 || barStep === 10)) {
      const chords: number[][] = [
        [164.81, 196.0, 246.94], // Em
        [164.81, 220.0, 246.94], // Em add4
        [130.81, 164.81, 196.0], // C
        [146.83, 185.0, 220.0], // D
      ];
      this.synthPadChord(now, chords[phrase], 0.38, 0.065);
    }

    // --- COMBAT BRASS/SYNTH HEROIC LEAD ---
    if (this.inCombat) {
      const leadA = [
        329.63, 0, 392.0, 0, 440.0, 0, 392.0, 329.63,
        293.66, 0, 329.63, 392.0, 493.88, 0, 440.0, 0,
      ];
      const leadB = [
        523.25, 0, 493.88, 440.0, 392.0, 0, 440.0, 0,
        493.88, 0, 587.33, 0, 659.25, 0, 587.33, 493.88,
      ];
      const freq = phrase % 2 === 0 ? leadA[barStep] : leadB[barStep];
      if (freq > 0) {
        this.synthLead(now, freq, 0.13, this.highIntensity ? 0.15 : 0.12);
      }
      // Subtle stadium power chord punch on beat 1 of each bar
      if (barStep === 0) {
        this.synthPadChord(now, [root * 2, root * 3], 0.28, 0.07);
      }
    }
  }

  private synthKick(t: number, vol: number): void {
    if (!this.ctx || !this.musicGain) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(155, t);
    osc.frequency.exponentialRampToValueAtTime(40, t + 0.105);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    osc.connect(g);
    g.connect(this.musicGain);
    osc.start(t);
    osc.stop(t + 0.14);
  }

  private synthSnare(t: number, vol: number): void {
    if (!this.ctx || !this.musicGain) return;
    this.playNoiseBurst(t, 0.095, 1600, 'highpass', vol, this.musicGain);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, t);
    osc.frequency.exponentialRampToValueAtTime(110, t + 0.06);
    g.gain.setValueAtTime(vol * 0.55, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    osc.connect(g);
    g.connect(this.musicGain);
    osc.start(t);
    osc.stop(t + 0.075);
  }

  private synthHat(t: number, vol: number, dur = 0.035): void {
    if (!this.ctx || !this.musicGain) return;
    this.playNoiseBurst(t, dur, 6200, 'highpass', vol, this.musicGain);
  }

  private synthBass(t: number, freq: number, dur: number, vol: number): void {
    if (!this.ctx || !this.musicGain) return;
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, t);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(this.inCombat ? 560 : 380, t);
    filter.frequency.exponentialRampToValueAtTime(180, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(filter);
    filter.connect(g);
    g.connect(this.musicGain);
    osc.start(t);
    osc.stop(t + dur + 0.01);
  }

  private synthLead(t: number, freq: number, dur: number, vol: number): void {
    if (!this.ctx || !this.musicGain) return;
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();
    osc1.type = 'sawtooth';
    osc2.type = 'square';
    osc1.frequency.setValueAtTime(freq, t);
    osc2.frequency.setValueAtTime(freq * 1.006, t);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2200, t);
    filter.frequency.exponentialRampToValueAtTime(750, t + dur);
    g.gain.setValueAtTime(vol * 0.55, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(g);
    g.connect(this.musicGain);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + dur + 0.01);
    osc2.stop(t + dur + 0.01);
  }

  private synthPadChord(t: number, freqs: number[], dur: number, vol: number): void {
    if (!this.ctx || !this.musicGain) return;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1250, t);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    filter.connect(g);
    g.connect(this.musicGain);

    for (const f of freqs) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f, t);
      osc.connect(filter);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  }

  // ==================== DYNAMIC CROWD REACTION CHANTS ====================

  private playCrowdChantStep(step: number): void {
    if (!this.ctx || !this.crowdChantGain || !this.sfxEnabled || this.paused) return;
    const style = this.crowdChantStyle;
    if (style === 'none') return;

    const now = this.ctx.currentTime;
    const barStep = step % 16;
    const phrase = Math.floor(step / 16);
    const drive = Math.max(0, Math.min(1, (this.crowdEnergy - 0.14) / 0.86));
    if (drive <= 0.02) return;

    // 1) Rhythmic stadium bleacher stomp + handclaps ("STOMP - CLAP" arena energy)
    if (drive > 0.22) {
      if (barStep === 0 || barStep === 8 || (style === 'danger' && (barStep === 4 || barStep === 12))) {
        this.playCrowdStomp(now, 0.08 + drive * 0.12);
      }
      if (
        barStep === 4 ||
        barStep === 12 ||
        ((style === 'danger' || drive > 0.68) && (barStep === 2 || barStep === 6 || barStep === 10 || barStep === 14))
      ) {
        this.playCrowdClap(now, 0.055 + drive * 0.095);
      }
    }

    // 2) Rhythmic vocal-formant stadium chants tailored to the combat moment
    const vol = 0.08 + drive * 0.14;
    if (style === 'corner') {
      // Driving corner-pressure chant: "LET'S - GO! ... FIGHT! ... FIGHT!"
      if (barStep === 0) {
        this.playChantChord(now, 165, 178, 560, 1680, 0.17, vol * 0.95); // "LET'S"
      } else if (barStep === 2) {
        this.playChantChord(now, 196, 224, 460, 960, 0.26, vol * 1.12); // "GO!"
      } else if (barStep === 8 || barStep === 12) {
        const pitch = barStep === 12 ? 210 : 192;
        this.playChantChord(now, pitch, pitch * 0.96, 700, 1180, 0.22, vol); // "FIGHT!"
      }
    } else if (style === 'low_hp') {
      // Hypnotic rising stadium tension chant: "OH - OH - OH - OH!"
      if (barStep === 0 || barStep === 4 || barStep === 8 || barStep === 12) {
        const rise = barStep === 12 ? 1.14 : barStep === 8 ? 1.07 : 1.0;
        const base = (phrase % 2 === 0 ? 164.81 : 174.61) * rise;
        this.playChantChord(now, base, base * 1.04, 460, 940, 0.28, vol * 0.95);
      }
    } else if (style === 'danger') {
      // Urgent climax chant when <15% HP: rapid pulsing "OH! OH! OH! OH!"
      if (barStep % 2 === 0) {
        const accent = barStep % 4 === 0 ? 1.15 : 0.78;
        const base = barStep >= 8 ? 220 : 196;
        const f1 = barStep % 4 === 0 ? 540 : 470;
        const f2 = barStep % 4 === 0 ? 1240 : 980;
        this.playChantChord(now, base, base * 1.06, f1, f2, 0.17, vol * accent);
      }
    } else if (style === 'hype') {
      // Exuberant surge chant after rope bounces, big combos, or knockdowns: "WHOA-OH-OH-YEAH!"
      if (barStep === 0) {
        this.playChantChord(now, 185, 232, 480, 1020, 0.32, vol * 1.15); // "WHOA-"
      } else if (barStep === 4 || barStep === 8) {
        this.playChantChord(now, 220, 208, 450, 920, 0.22, vol); // "OH!"
      } else if (barStep === 10) {
        this.playChantChord(now, 246.94, 277.18, 620, 1520, 0.28, vol * 1.18); // "YEAH!"
      }
    }
  }

  /**
   * Synthesizes a unison stadium crowd chant syllable using a 3-voice detuned chorus
   * plus breathy filtered crowd noise routed through dual vowel-formant bandpass filters.
   */
  private playChantChord(
    t: number,
    startFreq: number,
    endFreq: number,
    formant1: number,
    formant2: number,
    dur: number,
    vol: number
  ): void {
    if (!this.ctx || !this.crowdChantGain) return;

    const f1 = this.ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.setValueAtTime(formant1, t);
    f1.Q.value = 3.4;

    const f2 = this.ctx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.frequency.setValueAtTime(formant2, t);
    f2.Q.value = 4.2;

    const outG = this.ctx.createGain();
    outG.gain.setValueAtTime(0.001, t);
    outG.gain.linearRampToValueAtTime(vol, t + Math.min(0.045, dur * 0.24));
    outG.gain.setTargetAtTime(vol * 0.72, t + dur * 0.35, dur * 0.25);
    outG.gain.exponentialRampToValueAtTime(0.001, t + dur);

    f1.connect(outG);
    f2.connect(outG);
    outG.connect(this.crowdChantGain);

    // Three slightly detuned vocal registers (baritone, tenor, upper crowd harmonic) for chorus warmth
    const detunes = [0.985, 1.0, 1.505];
    for (let i = 0; i < detunes.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = i === 2 ? 'triangle' : 'sawtooth';
      const jitter = 1 + (Math.random() - 0.5) * 0.025;
      const offset = i * 0.005;
      osc.frequency.setValueAtTime(startFreq * detunes[i] * jitter, t + offset);
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(60, endFreq * detunes[i] * jitter),
        t + dur
      );
      osc.connect(f1);
      osc.connect(f2);
      osc.start(t + offset);
      osc.stop(t + dur + 0.03);
    }

    // Breathy crowd air layer through the same vowel formants so it blends naturally with arena murmur
    if (this.crowdBuffer) {
      const nSrc = this.ctx.createBufferSource();
      nSrc.buffer = this.crowdBuffer;
      nSrc.loop = true;
      const nGain = this.ctx.createGain();
      nGain.gain.value = 0.7;
      nSrc.connect(nGain);
      nGain.connect(f1);
      nGain.connect(f2);
      nSrc.start(t, Math.random() * 1.8);
      nSrc.stop(t + dur + 0.03);
    }
  }

  /** Warm muffled stadium bleacher stomp on rhythmic downbeats. */
  private playCrowdStomp(t: number, vol: number): void {
    if (!this.ctx || !this.crowdChantGain) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(86, t);
    osc.frequency.exponentialRampToValueAtTime(36, t + 0.11);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    osc.connect(g);
    g.connect(this.crowdChantGain);
    osc.start(t);
    osc.stop(t + 0.14);
  }

  /** Layered micro-staggered handclap cluster representing a stadium audience clapping on beat. */
  private playCrowdClap(t: number, vol: number): void {
    if (!this.ctx || !this.crowdChantGain) return;
    for (let i = 0; i < 3; i++) {
      const dt = i * 0.008 + Math.random() * 0.006;
      const freq = 1450 + i * 320 + Math.random() * 250;
      this.playNoiseBurst(t + dt, 0.048, freq, 'bandpass', vol * (0.55 + i * 0.12), this.crowdChantGain, 1.4);
    }
  }

  // ==================== CROWD CHEERING & ARENA VOICES ====================

  public triggerCrowdCheer(intensity: 'small' | 'big' | 'special' | 'ko'): void {
    if (!this.ctx || !this.sfxEnabled || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    // Prevent overlapping small cheers too rapidly
    if (intensity === 'small' && now - this.lastCheerTime < 0.65) return;
    this.lastCheerTime = now;

    // 1) Swell ambient stadium murmur
    if (this.crowdSwellGain) {
      const peak =
        intensity === 'ko' ? 3.2 : intensity === 'special' ? 2.4 : intensity === 'big' ? 2.0 : 1.55;
      const hold = intensity === 'ko' ? 1.8 : intensity === 'special' ? 0.95 : 0.55;
      this.crowdSwellGain.gain.cancelScheduledValues(now);
      this.crowdSwellGain.gain.setTargetAtTime(peak, now, 0.08);
      this.crowdSwellGain.gain.setTargetAtTime(1.0, now + hold, 0.55);
    }

    // 2) Roaring crowd noise burst (filtered vocal band)
    const roarDur =
      intensity === 'ko' ? 2.2 : intensity === 'special' ? 1.25 : intensity === 'big' ? 0.85 : 0.45;
    const roarVol =
      intensity === 'ko' ? 0.42 : intensity === 'special' ? 0.30 : intensity === 'big' ? 0.24 : 0.14;
    this.playCrowdRoar(now, roarDur, roarVol);

    // 3) Synthesized cheering human-like vocal bursts ("Ooh!", "Whoa!", "Wooo!", "Yeah!")
    const voiceCount =
      intensity === 'ko' ? 6 : intensity === 'special' ? 4 : intensity === 'big' ? 3 : 2;
    for (let i = 0; i < voiceCount; i++) {
      const delay = 0.03 + i * (intensity === 'ko' ? 0.11 : 0.07) + Math.random() * 0.06;
      const isExclaim = intensity === 'ko' || intensity === 'special' || Math.random() > 0.45;
      this.playCheerVoice(now + delay, isExclaim, intensity === 'ko' ? 0.11 : 0.08);
    }

    // 4) Scattered applause claps on big moments / KOs
    if (intensity === 'ko' || intensity === 'special') {
      const claps = intensity === 'ko' ? 14 : 6;
      for (let i = 0; i < claps; i++) {
        const dt = 0.12 + Math.random() * (intensity === 'ko' ? 1.5 : 0.7);
        this.playNoiseBurst(
          now + dt,
          0.035,
          1700 + Math.random() * 1400,
          'bandpass',
          0.08 + Math.random() * 0.06,
          this.sfxGain
        );
      }
    }
  }

  private playCrowdRoar(t: number, dur: number, vol: number): void {
    if (!this.ctx || !this.sfxGain || !this.crowdBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.crowdBuffer;
    src.loop = true;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(680, t);
    bp.frequency.linearRampToValueAtTime(1180, t + dur * 0.25);
    bp.frequency.exponentialRampToValueAtTime(620, t + dur);
    bp.Q.value = 0.9;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vol, t + Math.min(0.18, dur * 0.22));
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.sfxGain);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.05);
  }

  /** Synthesizes a single formant-filtered cheering voice ("Wooo!" / "Ooh!" / "Yeah!") */
  private playCheerVoice(t: number, risingCheer: boolean, vol: number): void {
    if (!this.ctx || !this.sfxGain) return;
    const dur = 0.28 + Math.random() * 0.34;
    const isFemaleRange = Math.random() > 0.45;
    const basePitch = isFemaleRange ? 260 + Math.random() * 130 : 145 + Math.random() * 85;

    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    if (risingCheer) {
      // "Wooo!" / "Yeah!" upward inflection then gentle fall
      osc.frequency.setValueAtTime(basePitch * 0.92, t);
      osc.frequency.exponentialRampToValueAtTime(basePitch * 1.38, t + dur * 0.38);
      osc.frequency.exponentialRampToValueAtTime(basePitch * 1.05, t + dur);
    } else {
      // "Ooh!" / "Whoa!" downward gasp
      osc.frequency.setValueAtTime(basePitch * 1.22, t);
      osc.frequency.exponentialRampToValueAtTime(basePitch * 0.86, t + dur);
    }

    // Two vowel formants (F1 & F2)
    const f1 = this.ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.setValueAtTime(risingCheer ? 620 : 480, t);
    f1.Q.value = 4.2;

    const f2 = this.ctx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.frequency.setValueAtTime(risingCheer ? 1650 : 1050, t);
    f2.Q.value = 4.8;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.045);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(f1);
    osc.connect(f2);
    f1.connect(g);
    f2.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  // ==================== NOISE HELPER ====================

  private playNoiseBurst(
    t: number,
    dur: number,
    filterFreq: number,
    filterType: BiquadFilterType,
    vol: number,
    dest: AudioNode,
    q = 1.0
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(filterFreq, t);
    filter.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(dest);
    src.start(t, Math.random() * 0.4);
    src.stop(t + dur + 0.02);
  }

  // ==================== SOUND EFFECTS ====================

  public playClick(): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(680, t);
    osc.frequency.exponentialRampToValueAtTime(1040, t + 0.04);
    g.gain.setValueAtTime(0.22, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + 0.055);
  }

  public playUpgrade(): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const t = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      if (!this.ctx || !this.sfxGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      const st = t + i * 0.055;
      osc.frequency.setValueAtTime(freq, st);
      g.gain.setValueAtTime(0.24, st);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.16);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(st);
      osc.stop(st + 0.17);
    });
  }

  public playCoin(): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const t = this.ctx.currentTime;
    [987.77, 1318.51, 1567.98].forEach((freq, i) => {
      if (!this.ctx || !this.sfxGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      const st = t + i * 0.055;
      osc.frequency.setValueAtTime(freq, st);
      g.gain.setValueAtTime(0.22, st);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.18);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(st);
      osc.stop(st + 0.19);
    });
  }

  public playWhoosh(weight: 'light' | 'heavy' | 'special' = 'light'): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const dur = weight === 'light' ? 0.095 : weight === 'heavy' ? 0.17 : 0.22;
    const startF = weight === 'light' ? 1400 : weight === 'heavy' ? 720 : 950;
    const endF = weight === 'light' ? 520 : weight === 'heavy' ? 240 : 1850;
    const vol = weight === 'light' ? 0.22 : weight === 'heavy' ? 0.34 : 0.38;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(startF, t);
    bp.frequency.exponentialRampToValueAtTime(endF, t + dur);
    bp.Q.value = 1.8;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vol, t + dur * 0.25);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.sfxGain);
    src.start(t, Math.random() * 0.3);
    src.stop(t + dur + 0.02);
  }

  public playJump(): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(190, t);
    osc.frequency.exponentialRampToValueAtTime(440, t + 0.11);
    g.gain.setValueAtTime(0.18, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + 0.13);
  }

  public playLand(heavy = false): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(heavy ? 115 : 95, t);
    osc.frequency.exponentialRampToValueAtTime(34, t + (heavy ? 0.16 : 0.09));
    g.gain.setValueAtTime(heavy ? 0.36 : 0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + (heavy ? 0.18 : 0.1));
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + 0.19);
  }

  public playSpecialActivate(style: SpecialStyle): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const t = this.ctx.currentTime;

    // Power surge riser tailored to each fighter's special archetype
    const osc = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const g = this.ctx.createGain();

    if (style === 'flurry' || style === 'uppercut') {
      osc.type = 'sawtooth';
      osc2.type = 'triangle';
      osc.frequency.setValueAtTime(240, t);
      osc.frequency.exponentialRampToValueAtTime(980, t + 0.24);
      osc2.frequency.setValueAtTime(480, t);
      osc2.frequency.exponentialRampToValueAtTime(1480, t + 0.24);
    } else if (style === 'dash') {
      osc.type = 'square';
      osc2.type = 'sawtooth';
      osc.frequency.setValueAtTime(880, t);
      osc.frequency.exponentialRampToValueAtTime(220, t + 0.12);
      osc.frequency.exponentialRampToValueAtTime(1320, t + 0.24);
      osc2.frequency.setValueAtTime(1200, t);
      osc2.frequency.exponentialRampToValueAtTime(440, t + 0.22);
    } else if (style === 'slam' || style === 'quake') {
      osc.type = 'sawtooth';
      osc2.type = 'sine';
      osc.frequency.setValueAtTime(140, t);
      osc.frequency.exponentialRampToValueAtTime(360, t + 0.18);
      osc.frequency.exponentialRampToValueAtTime(68, t + 0.34);
      osc2.frequency.setValueAtTime(90, t);
      osc2.frequency.exponentialRampToValueAtTime(45, t + 0.34);
    } else {
      // lunge
      osc.type = 'triangle';
      osc2.type = 'sawtooth';
      osc.frequency.setValueAtTime(320, t);
      osc.frequency.exponentialRampToValueAtTime(1120, t + 0.22);
      osc2.frequency.setValueAtTime(160, t);
      osc2.frequency.exponentialRampToValueAtTime(640, t + 0.22);
    }

    const dur = style === 'slam' || style === 'quake' ? 0.36 : 0.26;
    g.gain.setValueAtTime(0.01, t);
    g.gain.linearRampToValueAtTime(0.32, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(g);
    osc2.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc2.start(t);
    osc.stop(t + dur + 0.02);
    osc2.stop(t + dur + 0.02);

    this.playWhoosh('special');
    this.triggerCrowdCheer('special');
  }

  public playHit(kind: 'light' | 'heavy' | 'special', heavyFighter = false, pitchBoost = 1.0): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const t = this.ctx.currentTime;

    // 1) Sub/body punch thud
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = kind === 'light' ? 'triangle' : 'sawtooth';
    const startF =
      (kind === 'light' ? 220 : kind === 'heavy' ? 165 : 210) *
      (heavyFighter ? 0.82 : 1.0) *
      pitchBoost;
    const endF = kind === 'light' ? 62 : kind === 'heavy' ? 32 : 26;
    const dur = kind === 'light' ? 0.11 : kind === 'heavy' ? 0.22 : 0.34;
    const vol = kind === 'light' ? 0.42 : kind === 'heavy' ? 0.62 : 0.74;

    osc.frequency.setValueAtTime(startF, t);
    osc.frequency.exponentialRampToValueAtTime(endF, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + dur + 0.015);

    // 2) Crisp leather glove slap / crack transient
    this.playNoiseBurst(
      t,
      kind === 'light' ? 0.065 : kind === 'heavy' ? 0.14 : 0.22,
      kind === 'light' ? 1850 : kind === 'heavy' ? 1100 : 880,
      'bandpass',
      vol * 0.82,
      this.sfxGain,
      1.2
    );

    // 3) Extra sub-bass impact layer for heavy & special punches
    if (kind === 'heavy' || kind === 'special') {
      const sub = this.ctx.createOscillator();
      const subG = this.ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(kind === 'special' ? 125 : 105, t);
      sub.frequency.exponentialRampToValueAtTime(28, t + (kind === 'special' ? 0.32 : 0.20));
      subG.gain.setValueAtTime(kind === 'special' ? 0.68 : 0.48, t);
      subG.gain.exponentialRampToValueAtTime(0.001, t + (kind === 'special' ? 0.34 : 0.22));
      sub.connect(subG);
      subG.connect(this.sfxGain);
      sub.start(t);
      sub.stop(t + 0.35);
    }

    // 4) High crisp impact crack for special finisher
    if (kind === 'special') {
      this.playNoiseBurst(t, 0.08, 3400, 'highpass', 0.34, this.sfxGain);
    }
  }

  public playBlock(heavy = false): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const t = this.ctx.currentTime;
    // Metallic/guard clang using two detuned harmonics + tight thump
    const freqs = heavy ? [420, 650] : [520, 790];
    freqs.forEach((f, idx) => {
      if (!this.ctx || !this.sfxGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = idx === 0 ? 'square' : 'triangle';
      osc.frequency.setValueAtTime(f, t);
      osc.frequency.exponentialRampToValueAtTime(f * 0.48, t + 0.09);
      g.gain.setValueAtTime(heavy ? 0.26 : 0.18, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(t);
      osc.stop(t + 0.11);
    });
    this.playNoiseBurst(t, 0.06, 2600, 'bandpass', heavy ? 0.24 : 0.16, this.sfxGain, 2.0);
  }

  /** Elastic tensioned rope twang + turnbuckle thud when a fighter rebounds off the ring ropes. */
  public playRopeBounce(intensity = 0.85): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const t = this.ctx.currentTime;
    const k = Math.max(0.35, Math.min(1.4, intensity));

    // 1) Tensioned elastic rope twang (low-mid pitch spring with damped pitch wobble)
    const twang = this.ctx.createOscillator();
    const twangG = this.ctx.createGain();
    twang.type = 'triangle';
    twang.frequency.setValueAtTime(92 * (0.92 + k * 0.12), t);
    twang.frequency.exponentialRampToValueAtTime(168 * (0.94 + k * 0.1), t + 0.055);
    twang.frequency.exponentialRampToValueAtTime(112, t + 0.14);
    twang.frequency.exponentialRampToValueAtTime(134, t + 0.21);
    twang.frequency.exponentialRampToValueAtTime(84, t + 0.34);

    twangG.gain.setValueAtTime(0.001, t);
    twangG.gain.linearRampToValueAtTime(0.34 * k, t + 0.015);
    twangG.gain.exponentialRampToValueAtTime(0.001, t + 0.36);

    twang.connect(twangG);
    twangG.connect(this.sfxGain);
    twang.start(t);
    twang.stop(t + 0.38);

    // 2) Taut cable harmonic ring (subtle bandpass-filtered overtone)
    const cable = this.ctx.createOscillator();
    const cableFilter = this.ctx.createBiquadFilter();
    const cableG = this.ctx.createGain();
    cable.type = 'sawtooth';
    cable.frequency.setValueAtTime(255 * (0.95 + k * 0.08), t);
    cable.frequency.exponentialRampToValueAtTime(175, t + 0.24);
    cableFilter.type = 'bandpass';
    cableFilter.frequency.setValueAtTime(620, t);
    cableFilter.Q.value = 3.2;
    cableG.gain.setValueAtTime(0.001, t);
    cableG.gain.linearRampToValueAtTime(0.16 * k, t + 0.012);
    cableG.gain.exponentialRampToValueAtTime(0.001, t + 0.25);

    cable.connect(cableFilter);
    cableFilter.connect(cableG);
    cableG.connect(this.sfxGain);
    cable.start(t);
    cable.stop(t + 0.27);

    // 3) Brief padded rope / body thud
    this.playNoiseBurst(t, 0.075, 920, 'bandpass', 0.22 * k, this.sfxGain, 1.4);
  }

  public playBell(rings = 1): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const baseT = this.ctx.currentTime;
    const partials = [
      { mult: 1.0, amp: 0.26, dur: 0.85 },
      { mult: 2.02, amp: 0.15, dur: 0.65 },
      { mult: 2.76, amp: 0.11, dur: 0.52 },
      { mult: 4.07, amp: 0.07, dur: 0.38 },
    ];
    for (let r = 0; r < rings; r++) {
      const t = baseT + r * 0.19;
      for (const p of partials) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(840 * p.mult, t);
        g.gain.setValueAtTime(p.amp, t);
        g.gain.exponentialRampToValueAtTime(0.0008, t + p.dur);
        osc.connect(g);
        g.connect(this.sfxGain);
        osc.start(t);
        osc.stop(t + p.dur + 0.02);
      }
      // Crisp clapper strike transient
      this.playNoiseBurst(t, 0.025, 3800, 'highpass', 0.18, this.sfxGain);
    }
  }

  public playKO(): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    this.playBell(3);
    const t = this.ctx.currentTime;

    // 1) Heavy knockout impact crack + mid punch drop
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(175, t);
    osc.frequency.exponentialRampToValueAtTime(24, t + 0.72);
    g.gain.setValueAtTime(0.64, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.76);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + 0.8);

    // 2) Cinematic slow-motion sub-bass time-warp boom
    const sub = this.ctx.createOscillator();
    const subG = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(112, t + 0.02);
    sub.frequency.exponentialRampToValueAtTime(28, t + 0.95);
    subG.gain.setValueAtTime(0.01, t);
    subG.gain.linearRampToValueAtTime(0.62, t + 0.05);
    subG.gain.exponentialRampToValueAtTime(0.001, t + 1.05);
    sub.connect(subG);
    subG.connect(this.sfxGain);
    sub.start(t);
    sub.stop(t + 1.1);

    // 3) Filtered slow-motion air-pressure sweep
    this.playNoiseBurst(t + 0.04, 0.75, 520, 'lowpass', 0.42, this.sfxGain);
    this.triggerCrowdCheer('ko');
  }

  public playVictoryFanfare(): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const t = this.ctx.currentTime;
    const chords: Array<{ offset: number; freqs: number[]; dur: number; vol: number }> = [
      { offset: 0.0, freqs: [261.63, 329.63, 392.0], dur: 0.16, vol: 0.2 },
      { offset: 0.14, freqs: [329.63, 392.0, 523.25], dur: 0.16, vol: 0.22 },
      { offset: 0.28, freqs: [392.0, 493.88, 587.33], dur: 0.2, vol: 0.24 },
      { offset: 0.44, freqs: [523.25, 659.25, 783.99, 1046.5], dur: 0.72, vol: 0.26 },
    ];
    for (const c of chords) {
      this.playPAStingerChord(t + c.offset, c.freqs, c.dur, c.vol, 'triangle');
    }
    this.triggerCrowdCheer('big');
  }

  // ==================== RING ANNOUNCER STADIUM PA LAYER ====================

  public playAnnouncerPA(
    kind: 'round_start' | 'combo' | 'knockdown' | 'low_hp' | 'ko' | 'winner',
    withVocalFallback: boolean,
    syllables = 3
  ): void {
    if (!this.ctx || !this.sfxGain || !this.sfxEnabled) return;
    const t = this.ctx.currentTime;

    // 1) Crisp PA microphone key-click & low stadium desk thump
    this.playNoiseBurst(t, 0.022, 2600, 'bandpass', 0.16, this.sfxGain, 2.2);
    const thump = this.ctx.createOscillator();
    const thumpG = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(120, t);
    thump.frequency.exponentialRampToValueAtTime(52, t + 0.045);
    thumpG.gain.setValueAtTime(0.14, t);
    thumpG.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    thump.connect(thumpG);
    thumpG.connect(this.sfxGain);
    thump.start(t);
    thump.stop(t + 0.055);

    // 2) Event-specific stadium PA chime / brass stinger
    if (kind === 'round_start') {
      this.playPAStingerChord(t + 0.03, [523.25, 659.25], 0.14, 0.16, 'triangle');
      this.playPAStingerChord(t + 0.16, [659.25, 783.99, 1046.5], 0.28, 0.17, 'triangle');
    } else if (kind === 'ko') {
      this.playPAStingerChord(t + 0.02, [146.83, 220.0, 293.66], 0.42, 0.24, 'sawtooth');
      this.playPAStingerChord(t + 0.06, [587.33, 880.0], 0.26, 0.14, 'triangle');
    } else if (kind === 'winner') {
      const fanfare: Array<{ offset: number; freqs: number[]; dur: number }> = [
        { offset: 0.03, freqs: [329.63, 493.88], dur: 0.14 },
        { offset: 0.15, freqs: [415.3, 622.25], dur: 0.14 },
        { offset: 0.27, freqs: [493.88, 659.25, 987.77], dur: 0.46 },
      ];
      for (const note of fanfare) {
        this.playPAStingerChord(t + note.offset, note.freqs, note.dur, 0.16, 'triangle');
      }
    } else {
      // Hype / knockdown / combo / low-HP crisp PA ping
      const root = kind === 'low_hp' ? 440 : kind === 'knockdown' ? 392 : 523.25;
      this.playPAStingerChord(t + 0.02, [root, root * 1.5], 0.16, 0.13, 'triangle');
    }

    // 3) Procedural vocal-formant announcer cadence fallback when Web Speech API is silent/unavailable
    if (withVocalFallback) {
      this.playAnnouncerFormantCadence(t + 0.06, kind, syllables);
    }
  }

  private playPAStingerChord(
    t: number,
    freqs: number[],
    dur: number,
    vol: number,
    type: OscillatorType
  ): void {
    if (!this.ctx || !this.sfxGain) return;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1150, t);
    filter.Q.value = 0.85;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.018);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    filter.connect(g);
    g.connect(this.sfxGain);

    for (const freq of freqs) {
      const osc = this.ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      osc.connect(filter);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  }

  /** Synthesizes a punchy, low-pitched radio/PA announcer vocal cadence via vowel formants. */
  private playAnnouncerFormantCadence(
    startTime: number,
    kind: 'round_start' | 'combo' | 'knockdown' | 'low_hp' | 'ko' | 'winner',
    syllables: number
  ): void {
    if (!this.ctx || !this.sfxGain) return;
    const count = Math.max(2, Math.min(5, syllables));
    const vowels: Array<[number, number]> = [
      [700, 1150], // "ah"
      [520, 1750], // "eh"
      [440, 960],  // "oh"
      [620, 1480], // "uh"
    ];

    let cursor = startTime;
    for (let i = 0; i < count; i++) {
      const isLast = i === count - 1;
      const dur = isLast ? (kind === 'ko' || kind === 'winner' ? 0.34 : 0.24) : 0.13;
      const basePitch =
        kind === 'ko'
          ? isLast
            ? 102
            : 128
          : kind === 'winner'
            ? 112 + i * 7
            : kind === 'round_start'
              ? isLast
                ? 136
                : 112
              : 118 + (i % 2) * 14;

      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(basePitch, cursor);
      osc.frequency.exponentialRampToValueAtTime(
        isLast ? basePitch * 1.16 : basePitch * 0.94,
        cursor + dur * 0.45
      );
      osc.frequency.exponentialRampToValueAtTime(basePitch * 0.86, cursor + dur);

      const [v1, v2] = vowels[(i + (kind === 'ko' ? 2 : 0)) % vowels.length];
      const f1 = this.ctx.createBiquadFilter();
      f1.type = 'bandpass';
      f1.frequency.setValueAtTime(v1, cursor);
      f1.Q.value = 5.0;

      const f2 = this.ctx.createBiquadFilter();
      f2.type = 'bandpass';
      f2.frequency.setValueAtTime(v2, cursor);
      f2.Q.value = 6.0;

      // PA megaphone EQ coloration
      const paEq = this.ctx.createBiquadFilter();
      paEq.type = 'bandpass';
      paEq.frequency.setValueAtTime(1250, cursor);
      paEq.Q.value = 1.1;

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, cursor);
      g.gain.linearRampToValueAtTime(isLast ? 0.24 : 0.18, cursor + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, cursor + dur);

      osc.connect(f1);
      osc.connect(f2);
      f1.connect(paEq);
      f2.connect(paEq);
      paEq.connect(g);
      g.connect(this.sfxGain);

      osc.start(cursor);
      osc.stop(cursor + dur + 0.02);
      cursor += dur + (isLast ? 0 : 0.045);
    }
  }

  public dispose(): void {
    if (this.seqTimer !== null) {
      clearInterval(this.seqTimer);
      this.seqTimer = null;
    }
    try {
      this.crowdSource?.stop();
      this.crowdLfo?.stop();
    } catch {
      // ignore
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
