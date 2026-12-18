import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FIGHTERS, FIGHTER_ORDER } from './data';
import type { FighterId } from './types';

export type FighterAnimState =
  | 'idle'
  | 'walk'
  | 'dash'
  | 'jump'
  | 'block'
  | 'light'
  | 'heavy'
  | 'special'
  | 'hurt'
  | 'ko'
  | 'victory';

export interface FighterBones {
  pelvis: THREE.Object3D | null;
  torso: THREE.Object3D | null;
  head: THREE.Object3D | null;
  armL: THREE.Object3D | null;
  forearmL: THREE.Object3D | null;
  armR: THREE.Object3D | null;
  forearmR: THREE.Object3D | null;
  legL: THREE.Object3D | null;
  shinL: THREE.Object3D | null;
  legR: THREE.Object3D | null;
  shinR: THREE.Object3D | null;
}

export class FighterModelLibrary {
  private loader = new GLTFLoader();
  private templates = new Map<FighterId, THREE.Group>();
  private loading = new Map<FighterId, Promise<void>>();

  public has(id: FighterId): boolean {
    return this.templates.has(id);
  }

  public async ensureLoaded(id: FighterId): Promise<void> {
    if (this.templates.has(id)) return;
    const inflight = this.loading.get(id);
    if (inflight) return inflight;

    const p = (async () => {
      try {
        const def = FIGHTERS[id];
        const gltf = await this.loader.loadAsync(def.modelPath);
        const root = gltf.scene;
        root.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
          }
        });
        const box = new THREE.Box3().setFromObject(root);
        if (Number.isFinite(box.min.y)) {
          root.position.y -= box.min.y;
        }
        this.templates.set(id, root);
      } catch (err) {
        console.warn(`Failed to load model for ${id}, using fallback mesh:`, err);
        this.templates.set(id, this.createFallbackModel(id));
      } finally {
        this.loading.delete(id);
      }
    })();

    this.loading.set(id, p);
    return p;
  }

  public async preloadAll(): Promise<void> {
    await Promise.allSettled(FIGHTER_ORDER.map((id) => this.ensureLoaded(id)));
  }

  private createFallbackModel(id: FighterId): THREE.Group {
    const def = FIGHTERS[id];
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(def.accentHex),
      roughness: 0.5,
      metalness: 0.1,
    });
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(def.hitboxRadius * 1.3, def.hitboxHeight * 0.8, 0.45),
      mat
    );
    body.position.y = def.hitboxHeight * 0.4;
    body.castShadow = true;
    g.add(body);
    return g;
  }

  public createInstance(id: FighterId): FighterRig {
    const template = this.templates.get(id) ?? this.createFallbackModel(id);
    const clone = template.clone(true);
    // Clone material per instance so hit-flash emissive doesn't affect other fighters
    const materials: THREE.MeshStandardMaterial[] = [];
    clone.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
        const mat = obj.material.clone();
        mat.emissive = new THREE.Color(0x000000);
        mat.emissiveIntensity = 0;
        obj.material = mat;
        materials.push(mat);
      }
    });
    return new FighterRig(id, clone, materials);
  }
}

export class FighterRig {
  public readonly root = new THREE.Group();
  public readonly model: THREE.Group;
  private readonly bones: FighterBones;
  private readonly materials: THREE.MeshStandardMaterial[];
  private readonly basePelvisY: number;
  private readonly auraRing: THREE.Mesh;
  private readonly auraMat: THREE.MeshBasicMaterial;
  private readonly shadowBlob: THREE.Mesh;

  private flashTimer = 0;
  private flashDuration = 0.14;
  private flashPeak = 1.4;
  private flashColor = new THREE.Color(0xffffff);
  private accentColor: THREE.Color;
  private squashTimer = 0;
  private squashStrength = 0;
  private jitterX = 0;

  constructor(
    public readonly id: FighterId,
    model: THREE.Group,
    materials: THREE.MeshStandardMaterial[]
  ) {
    this.model = model;
    this.materials = materials;
    this.accentColor = new THREE.Color(FIGHTERS[id].accentHex);
    this.root.add(model);

    this.bones = {
      pelvis: model.getObjectByName('Pelvis') ?? null,
      torso: model.getObjectByName('Torso') ?? null,
      head: model.getObjectByName('Head') ?? null,
      armL: model.getObjectByName('ArmL') ?? null,
      forearmL: model.getObjectByName('ForearmL') ?? null,
      armR: model.getObjectByName('ArmR') ?? null,
      forearmR: model.getObjectByName('ForearmR') ?? null,
      legL: model.getObjectByName('LegL') ?? null,
      shinL: model.getObjectByName('ShinL') ?? null,
      legR: model.getObjectByName('LegR') ?? null,
      shinR: model.getObjectByName('ShinR') ?? null,
    };
    this.basePelvisY = this.bones.pelvis ? this.bones.pelvis.position.y : 1.0;

    // Grounded contact shadow disc
    const shadowGeo = new THREE.CircleGeometry(FIGHTERS[id].hitboxRadius * 1.15, 16);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x020617,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
    });
    this.shadowBlob = new THREE.Mesh(shadowGeo, shadowMat);
    this.shadowBlob.rotation.x = -Math.PI / 2;
    this.shadowBlob.position.y = 0.015;
    this.root.add(this.shadowBlob);

    // Special-ready & active special ground aura ring
    const ringGeo = new THREE.RingGeometry(
      FIGHTERS[id].hitboxRadius * 1.1,
      FIGHTERS[id].hitboxRadius * 1.42,
      24
    );
    this.auraMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(FIGHTERS[id].accentHex),
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.auraRing = new THREE.Mesh(ringGeo, this.auraMat);
    this.auraRing.rotation.x = -Math.PI / 2;
    this.auraRing.position.y = 0.025;
    this.root.add(this.auraRing);
  }

  public triggerFlash(colorHex = 0xffffff, duration = 0.16, peakIntensity = 1.65): void {
    this.flashColor.setHex(colorHex);
    this.flashTimer = duration;
    this.flashDuration = Math.max(0.01, duration);
    this.flashPeak = peakIntensity;
  }

  public triggerImpactSquash(strength = 0.16): void {
    this.squashStrength = Math.min(0.28, strength);
    this.squashTimer = 0.14;
  }

  public setHitstopJitter(offsetX: number): void {
    this.jitterX = offsetX;
  }

  public updateVisual(
    dt: number,
    time: number,
    state: FighterAnimState,
    stateProgress: number,
    facing: 1 | -1,
    groundHeight: number,
    specialReady: boolean,
    previewSpin = false
  ): void {
    // Model faces +Z by default in Three.js -> rotate +/-PI/2 for 2.5D side-view facing right (+X) or left (-X)
    if (!previewSpin) {
      let targetYaw = facing === 1 ? Math.PI * 0.46 : -Math.PI * 0.46;
      if (state === 'victory') {
        const group = FIGHTERS[this.id].archetypeGroup;
        // Turn heroically toward the audience/camera during victory celebration
        const heroYaw = facing === 1 ? 0.18 : -0.18;
        if (group === 'Light') {
          // Periodic celebratory 360-degree spin flourish
          const cycle = stateProgress % 2.8;
          const spin =
            cycle > 0.65 && cycle < 1.3
              ? ((cycle - 0.65) / 0.65) * Math.PI * 2
              : 0;
          targetYaw = heroYaw + spin;
        } else {
          targetYaw = heroYaw + Math.sin(stateProgress * 2.2) * 0.16;
        }
      }
      const yawLerp = state === 'victory' ? 8 : 16;
      this.model.rotation.y = THREE.MathUtils.lerp(
        this.model.rotation.y,
        targetYaw,
        Math.min(1, dt * yawLerp)
      );
    }
    this.model.position.x = this.jitterX;

    // Impact squash/stretch recovery
    if (this.squashTimer > 0) {
      this.squashTimer = Math.max(0, this.squashTimer - dt);
      const p = this.squashTimer / 0.14;
      const sx = 1 + this.squashStrength * p;
      const sy = 1 - this.squashStrength * 0.72 * p;
      this.model.scale.set(sx, sy, sx);
    } else if (this.model.scale.x !== 1) {
      this.model.scale.set(1, 1, 1);
    }

    // Keep contact shadow & aura anchored on the ring mat even when jumping
    this.shadowBlob.position.y = -groundHeight + 0.015;
    const heightScale = state === 'ko' ? 1.35 : Math.max(0.45, 1 - groundHeight * 0.16);
    this.shadowBlob.scale.setScalar(heightScale);

    const isSpecialActive = state === 'special';
    const isVictory = state === 'victory';
    this.auraRing.position.y = -groundHeight + 0.025;
    this.auraRing.rotation.z = time * (isSpecialActive ? 6.5 : isVictory ? 3.8 : 2.6);
    this.auraRing.scale.setScalar(
      isSpecialActive
        ? 1.38 + Math.sin(time * 24) * 0.12
        : isVictory
          ? 1.24 + Math.sin(time * 8) * 0.12
          : specialReady
            ? 1.05 + Math.sin(time * 9) * 0.08
            : 1.0
    );
    this.auraMat.opacity = isSpecialActive
      ? 0.88
      : isVictory
        ? 0.62 + Math.sin(time * 8) * 0.18
        : specialReady
          ? 0.52 + Math.sin(time * 9) * 0.24
          : 0.0;

    // Hit flash & active special emissive glow
    if (this.flashTimer > 0) {
      this.flashTimer = Math.max(0, this.flashTimer - dt);
      const ratio = this.flashTimer / this.flashDuration;
      for (const m of this.materials) {
        m.emissive.copy(this.flashColor);
        if (ratio > 0.65) {
          m.emissive.lerp(new THREE.Color(0xffffff), (ratio - 0.65) * 2.2);
        }
        m.emissiveIntensity = ratio * this.flashPeak;
      }
    } else if (isSpecialActive) {
      const pulse = 0.52 + Math.sin(time * 26) * 0.25;
      for (const m of this.materials) {
        m.emissive.copy(this.accentColor);
        m.emissiveIntensity = pulse;
      }
    } else if (this.materials.length > 0 && this.materials[0].emissiveIntensity > 0) {
      for (const m of this.materials) {
        m.emissiveIntensity = 0;
      }
    }

    this.applyPose(time, state, stateProgress);
  }

  private applyPose(time: number, state: FighterAnimState, t: number): void {
    const b = this.bones;
    if (!b.pelvis || !b.torso || !b.armL || !b.armR || !b.forearmL || !b.forearmR || !b.legL || !b.legR) {
      return;
    }

    // Reset root model tilt
    this.model.rotation.x = 0;
    this.model.rotation.z = 0;
    b.pelvis.position.y = this.basePelvisY;
    b.pelvis.rotation.set(0, 0, 0);
    b.torso.rotation.set(0, 0, 0);
    if (b.head) b.head.rotation.set(0, 0, 0);
    b.legL.rotation.set(0, 0, 0);
    b.legR.rotation.set(0, 0, 0);
    if (b.shinL) b.shinL.rotation.set(0, 0, 0);
    if (b.shinR) b.shinR.rotation.set(0, 0, 0);

    // Base boxing guard (arms bent up in front of face; in Three.js -X rotates arm forward toward +Z)
    const bob = Math.sin(time * 6.5);
    b.pelvis.position.y = this.basePelvisY + bob * 0.035;
    b.torso.rotation.x = 0.08 + bob * 0.03;
    b.torso.rotation.y = 0.18;

    b.armL.rotation.set(-0.95 + bob * 0.08, 0.2, 0.18);
    b.forearmL.rotation.set(-1.35, 0, -0.15);
    b.armR.rotation.set(-1.15 - bob * 0.08, -0.22, -0.18);
    b.forearmR.rotation.set(-1.45, 0, 0.15);

    b.legL.rotation.x = -0.22;
    if (b.shinL) b.shinL.rotation.x = 0.25;
    b.legR.rotation.x = 0.22;
    if (b.shinR) b.shinR.rotation.x = 0.18;

    if (state === 'walk') {
      const stride = Math.sin(time * 13);
      b.pelvis.position.y = this.basePelvisY + Math.abs(stride) * 0.05;
      b.torso.rotation.x = 0.14;
      b.legL.rotation.x = stride * 0.55;
      b.legR.rotation.x = -stride * 0.55;
      if (b.shinL) b.shinL.rotation.x = Math.max(0.1, -stride * 0.5 + 0.3);
      if (b.shinR) b.shinR.rotation.x = Math.max(0.1, stride * 0.5 + 0.3);
      b.armL.rotation.x = -1.0 + stride * 0.22;
      b.armR.rotation.x = -1.1 - stride * 0.22;
    } else if (state === 'dash') {
      const burst = Math.sin(Math.min(1, t) * Math.PI);
      b.pelvis.position.y = this.basePelvisY - 0.14 * burst;
      b.torso.rotation.x = 0.38 * burst + 0.12;
      b.torso.rotation.y = 0.1;
      b.legL.rotation.x = -0.68 * burst;
      b.legR.rotation.x = 0.62 * burst;
      if (b.shinL) b.shinL.rotation.x = 0.55 * burst + 0.2;
      if (b.shinR) b.shinR.rotation.x = 0.35 * burst + 0.15;
      b.armL.rotation.set(-0.75, 0.25, 0.28);
      b.armR.rotation.set(-1.25, -0.25, -0.22);
    } else if (state === 'jump') {
      b.torso.rotation.x = 0.2;
      b.legL.rotation.x = -0.65;
      b.legR.rotation.x = -0.35;
      if (b.shinL) b.shinL.rotation.x = 0.85;
      if (b.shinR) b.shinR.rotation.x = 0.7;
      b.armL.rotation.x = -1.45;
      b.armR.rotation.x = -1.25;
    } else if (state === 'block') {
      b.pelvis.position.y = this.basePelvisY - 0.18;
      b.torso.rotation.x = 0.24;
      b.torso.rotation.y = 0.0;
      b.armL.rotation.set(-1.35, 0.45, -0.15);
      b.forearmL.rotation.set(-1.65, 0, -0.35);
      b.armR.rotation.set(-1.35, -0.45, 0.15);
      b.forearmR.rotation.set(-1.65, 0, 0.35);
      b.legL.rotation.x = -0.48;
      b.legR.rotation.x = 0.38;
      if (b.shinL) b.shinL.rotation.x = 0.65;
      if (b.shinR) b.shinR.rotation.x = 0.55;
    } else if (state === 'light') {
      const punch = Math.sin(Math.min(1, t) * Math.PI);
      b.torso.rotation.y = -0.45 * punch;
      b.torso.rotation.x = 0.18 * punch;
      b.armL.rotation.set(-1.58 * punch - 0.8 * (1 - punch), 0.1, 0.05);
      b.forearmL.rotation.set(-0.15 * punch - 1.3 * (1 - punch), 0, 0);
      b.armR.rotation.set(-0.9, -0.3, -0.2);
    } else if (state === 'heavy') {
      // Wind-up then crushing cross/haymaker
      if (t < 0.35) {
        const w = t / 0.35;
        b.torso.rotation.y = 0.75 * w;
        b.armR.rotation.set(-0.5, -0.65 * w, -0.55 * w);
        b.forearmR.rotation.set(-1.4, 0, 0);
      } else {
        const s = Math.sin(((t - 0.35) / 0.65) * Math.PI);
        b.torso.rotation.y = 0.75 - 1.45 * s;
        b.torso.rotation.x = 0.28 * s;
        b.armR.rotation.set(-1.62 * s - 0.9 * (1 - s), 0.15 * s, -0.1);
        b.forearmR.rotation.set(-0.08 * s - 1.3 * (1 - s), 0, 0);
      }
    } else if (state === 'special') {
      const s = Math.sin(Math.min(1, t) * Math.PI);
      const style = FIGHTERS[this.id].specialStyle;
      if (style === 'flurry') {
        // Rapid cyclone flurry
        const flurry = Math.sin(t * Math.PI * 6);
        b.torso.rotation.y = flurry * 0.7;
        b.torso.rotation.x = 0.3;
        b.armL.rotation.set(-1.55 - flurry * 0.3, 0, 0.1);
        b.forearmL.rotation.set(-0.15, 0, 0);
        b.armR.rotation.set(-1.55 + flurry * 0.3, 0, -0.1);
        b.forearmR.rotation.set(-0.15, 0, 0);
      } else if (style === 'dash') {
        // Blinding forward blitz thrust
        b.torso.rotation.x = 0.42 * s;
        b.torso.rotation.y = -0.65 * s;
        b.armR.rotation.set(-1.68 * s - 0.6 * (1 - s), 0, -0.1);
        b.forearmR.rotation.set(-0.08, 0, 0);
        b.armL.rotation.set(-0.5, 0.3, 0.35);
      } else if (style === 'slam') {
        // Overhead double-fist seismic slam
        const slam = t < 0.4 ? -2.7 * (t / 0.4) : -2.7 + 2.3 * ((t - 0.4) / 0.6);
        b.torso.rotation.x = t < 0.4 ? -0.25 : 0.55;
        b.armL.rotation.set(slam, 0.15, 0.1);
        b.armR.rotation.set(slam, -0.15, -0.1);
        b.forearmL.rotation.set(-0.25, 0, 0);
        b.forearmR.rotation.set(-0.25, 0, 0);
      } else if (style === 'quake') {
        // Wide double-palm / shoulder shockwave thrust
        b.torso.rotation.x = 0.36 * s;
        b.armL.rotation.set(-1.52 * s - 0.8 * (1 - s), 0.25, 0.22);
        b.armR.rotation.set(-1.52 * s - 0.8 * (1 - s), -0.25, -0.22);
        b.forearmL.rotation.set(-0.2, 0, 0);
        b.forearmR.rotation.set(-0.2, 0, 0);
      } else if (style === 'lunge') {
        // Extended lunging high kick
        b.torso.rotation.x = -0.35 * s;
        b.legR.rotation.x = -1.65 * s;
        if (b.shinR) b.shinR.rotation.x = 0.05;
        b.legL.rotation.x = 0.35 * s;
        b.armL.rotation.x = -0.6;
        b.armR.rotation.x = -1.3;
      } else {
        // uppercut: rising spinning uppercut
        b.torso.rotation.y = t * Math.PI * 2;
        b.torso.rotation.x = -0.22 * s;
        b.armR.rotation.set(-2.55 * s - 0.8 * (1 - s), 0, -0.15);
        b.forearmR.rotation.set(-0.4, 0, 0);
      }
    } else if (state === 'hurt') {
      const h = Math.sin(Math.min(1, t) * Math.PI);
      b.torso.rotation.x = -0.45 * h;
      if (b.head) b.head.rotation.x = -0.4 * h;
      b.armL.rotation.set(-0.4, 0.3, 0.6 * h);
      b.armR.rotation.set(-0.4, -0.3, -0.6 * h);
    } else if (state === 'ko') {
      // 3-stage cinematic knockdown: airborne stagger -> mat slam & bounce -> collapsed flat on canvas
      const clamped = THREE.MathUtils.clamp(t, 0, 1);
      let pitch = 0;
      let roll = 0;
      let drop = 0;
      let legKick = 0;

      if (clamped < 0.38) {
        // Stage 1: Violent knockback arc in mid-air
        const p = clamped / 0.38;
        const ease = 1 - (1 - p) * (1 - p);
        pitch = -ease * 0.92;
        drop = ease * 0.18;
        b.torso.rotation.x = -0.52 * ease;
        if (b.head) {
          b.head.rotation.x = -0.55 * ease;
          b.head.rotation.y = 0.25 * ease;
        }
        b.armL.rotation.set(-0.35, 0.25, 1.15 * ease);
        b.forearmL.rotation.set(-0.35, 0, 0);
        b.armR.rotation.set(-0.25, -0.25, -1.25 * ease);
        b.forearmR.rotation.set(-0.4, 0, 0);
        b.legL.rotation.x = -0.45 * ease;
        b.legR.rotation.x = -0.18 * ease;
        if (b.shinL) b.shinL.rotation.x = 0.65 * ease;
        if (b.shinR) b.shinR.rotation.x = 0.45 * ease;
      } else if (clamped < 0.74) {
        // Stage 2: Slam onto canvas + natural rebound kick
        const p = (clamped - 0.38) / 0.36;
        const ease = 1 - Math.pow(1 - p, 3);
        const bounce = Math.sin(p * Math.PI);
        pitch = -0.92 - ease * 0.58;
        roll = 0.08 * ease;
        drop = 0.18 + ease * 0.48 - bounce * 0.08;
        legKick = bounce * 0.42;
        b.torso.rotation.x = -0.52 * (1 - ease) + 0.08 * bounce;
        if (b.head) {
          b.head.rotation.x = -0.45 * (1 - ease) - 0.16;
          b.head.rotation.y = 0.25 + 0.18 * ease;
        }
        b.armL.rotation.set(-0.12, 0.15, 1.15 + 0.25 * bounce);
        b.forearmL.rotation.set(-0.22, 0, -0.15);
        b.armR.rotation.set(-0.18, -0.15, -1.25 - 0.22 * bounce);
        b.forearmR.rotation.set(-0.28, 0, 0.15);
        b.legL.rotation.x = -0.35 - legKick;
        b.legR.rotation.x = -0.1 + legKick * 0.65;
        if (b.shinL) b.shinL.rotation.x = 0.45 * (1 - p) + 0.18;
        if (b.shinR) b.shinR.rotation.x = 0.32 * (1 - p) + 0.14;
      } else {
        // Stage 3: Out cold, sprawled limp on the ring mat
        const p = (clamped - 0.74) / 0.26;
        const settle = Math.sin(p * Math.PI) * 0.04;
        pitch = -1.52 + settle;
        roll = 0.09;
        drop = 0.68;
        b.torso.rotation.x = 0.04;
        b.torso.rotation.y = 0.06;
        if (b.head) {
          b.head.rotation.x = -0.18;
          b.head.rotation.y = 0.42;
        }
        b.armL.rotation.set(-0.08, 0.12, 1.28);
        b.forearmL.rotation.set(-0.26, 0, -0.2);
        b.armR.rotation.set(-0.14, -0.1, -1.18);
        b.forearmR.rotation.set(-0.35, 0, 0.25);
        b.legL.rotation.x = -0.14;
        b.legL.rotation.z = 0.16;
        b.legR.rotation.x = 0.08;
        b.legR.rotation.z = -0.12;
        if (b.shinL) b.shinL.rotation.x = 0.22;
        if (b.shinR) b.shinR.rotation.x = 0.14;
      }

      this.model.rotation.x = pitch;
      this.model.rotation.z = roll;
      b.pelvis.position.y = this.basePelvisY * (1 - drop);
    } else if (state === 'victory') {
      // Energetic archetype-flavored celebratory victory choreography (t = elapsed victory seconds)
      const vt = t;
      const group = FIGHTERS[this.id].archetypeGroup;
      b.torso.rotation.y = 0;

      if (group === 'Light') {
        // Bouncy victory hops + rapid double-fist sky pumps + spin flourish
        const hop = Math.abs(Math.sin(vt * 6.2));
        const pump = Math.sin(vt * 12.4) * 0.28;
        b.pelvis.position.y = this.basePelvisY + hop * 0.28;
        b.torso.rotation.x = -0.12 - hop * 0.08;
        if (b.head) b.head.rotation.x = -0.14;
        b.armL.rotation.set(-2.85 + pump, 0.12, 0.42);
        b.forearmL.rotation.set(-0.28, 0, 0);
        b.armR.rotation.set(-2.85 - pump, -0.12, -0.42);
        b.forearmR.rotation.set(-0.28, 0, 0);
        b.legL.rotation.x = -hop * 0.38;
        b.legR.rotation.x = -hop * 0.24;
        if (b.shinL) b.shinL.rotation.x = hop * 0.65 + 0.12;
        if (b.shinR) b.shinR.rotation.x = hop * 0.55 + 0.12;
      } else if (group === 'Heavy') {
        // Heavy chest-pound beat -> massive overhead double-fist victory roar
        const cycle = vt % 2.4;
        if (cycle < 0.72) {
          const beat = Math.abs(Math.sin(cycle * Math.PI * 3.5));
          b.pelvis.position.y = this.basePelvisY - 0.08 + beat * 0.05;
          b.torso.rotation.x = 0.14;
          b.armL.rotation.set(-1.15, 0.55 + beat * 0.35, -0.15);
          b.forearmL.rotation.set(-1.55, 0, -0.35);
          b.armR.rotation.set(-1.15, -0.55 - beat * 0.35, 0.15);
          b.forearmR.rotation.set(-1.55, 0, 0.35);
          b.legL.rotation.x = -0.22;
          b.legR.rotation.x = 0.22;
        } else {
          const roar = Math.sin(((cycle - 0.72) / 1.68) * Math.PI);
          const shake = Math.sin(vt * 16) * 0.06;
          b.pelvis.position.y = this.basePelvisY + roar * 0.12;
          b.torso.rotation.x = -0.26 * roar;
          if (b.head) b.head.rotation.x = -0.28 * roar;
          b.armL.rotation.set(-2.65 + shake, 0.15, 0.58 * roar + 0.25);
          b.forearmL.rotation.set(-0.85 * roar - 0.2, 0, -0.25);
          b.armR.rotation.set(-2.65 - shake, -0.15, -0.58 * roar - 0.25);
          b.forearmR.rotation.set(-0.85 * roar - 0.2, 0, 0.25);
          b.legL.rotation.x = -0.28;
          b.legR.rotation.x = 0.28;
        }
      } else if (group === 'Tall') {
        // Champion's wide arms-outstretched salute -> high right-arm sky pump
        const cycle = vt % 2.6;
        const sway = Math.sin(vt * 4.5) * 0.12;
        b.pelvis.position.y = this.basePelvisY + Math.abs(Math.sin(vt * 4.5)) * 0.1;
        b.torso.rotation.z = sway * 0.5;
        if (cycle < 1.15) {
          b.torso.rotation.x = -0.14;
          b.armL.rotation.set(-1.35, 0.2, 0.95);
          b.forearmL.rotation.set(-0.25, 0, 0);
          b.armR.rotation.set(-1.35, -0.2, -0.95);
          b.forearmR.rotation.set(-0.25, 0, 0);
        } else {
          const pump = Math.sin(vt * 10) * 0.22;
          b.torso.rotation.x = -0.18;
          b.armL.rotation.set(-0.55, 0.25, 0.45);
          b.forearmL.rotation.set(-0.9, 0, 0);
          b.armR.rotation.set(-3.0 + pump, -0.08, -0.22);
          b.forearmR.rotation.set(-0.18, 0, 0);
        }
        b.legL.rotation.x = -0.16;
        b.legR.rotation.x = 0.16;
      } else if (group === 'Short') {
        // Hyper-energetic consecutive celebration jumps with star-jump arms
        const jump = Math.abs(Math.sin(vt * 7.8));
        const windmill = Math.sin(vt * 13) * 0.35;
        b.pelvis.position.y = this.basePelvisY + jump * 0.34;
        b.torso.rotation.x = -0.15 * jump;
        b.armL.rotation.set(-2.75 + windmill, 0.1, 0.55 + jump * 0.25);
        b.forearmL.rotation.set(-0.2, 0, 0);
        b.armR.rotation.set(-2.75 - windmill, -0.1, -0.55 - jump * 0.25);
        b.forearmR.rotation.set(-0.2, 0, 0);
        b.legL.rotation.x = -jump * 0.45;
        b.legR.rotation.x = -jump * 0.45;
        if (b.shinL) b.shinL.rotation.x = jump * 0.8 + 0.1;
        if (b.shinR) b.shinR.rotation.x = jump * 0.8 + 0.1;
      } else if (group === 'Wide') {
        // Power sumo stomp into towering double-fist sky thrust
        const cycle = vt % 2.2;
        if (cycle < 0.65) {
          const p = Math.sin((cycle / 0.65) * Math.PI);
          b.pelvis.position.y = this.basePelvisY - 0.18 * p;
          b.torso.rotation.x = 0.24 * p;
          b.armL.rotation.set(-0.65, 0.35, 0.65);
          b.forearmL.rotation.set(-0.8, 0, 0);
          b.armR.rotation.set(-0.65, -0.35, -0.65);
          b.forearmR.rotation.set(-0.8, 0, 0);
          b.legL.rotation.x = -0.52 * p - 0.15;
          b.legR.rotation.x = 0.38 * p + 0.15;
          if (b.shinL) b.shinL.rotation.x = 0.72 * p + 0.15;
          if (b.shinR) b.shinR.rotation.x = 0.58 * p + 0.15;
        } else {
          const pump = Math.sin(vt * 8.5) * 0.18;
          b.pelvis.position.y = this.basePelvisY + Math.abs(Math.sin(vt * 4.2)) * 0.1;
          b.torso.rotation.x = -0.22;
          b.armL.rotation.set(-2.8 + pump, 0.1, 0.48);
          b.forearmL.rotation.set(-0.35, 0, 0);
          b.armR.rotation.set(-2.8 - pump, -0.1, -0.48);
          b.forearmR.rotation.set(-0.35, 0, 0);
          b.legL.rotation.x = -0.24;
          b.legR.rotation.x = 0.24;
        }
      } else {
        // Balanced (Phantom): Championship boxer bounce -> twin skyward fist pumps
        const bounce = Math.abs(Math.sin(vt * 6.8));
        const alt = Math.sin(vt * 9.5);
        b.pelvis.position.y = this.basePelvisY + bounce * 0.18;
        b.torso.rotation.x = -0.12;
        b.torso.rotation.y = alt * 0.24;
        b.armL.rotation.set(-2.65 + alt * 0.42, 0.15, 0.32);
        b.forearmL.rotation.set(-0.35 - Math.max(0, -alt) * 0.4, 0, 0);
        b.armR.rotation.set(-2.65 - alt * 0.42, -0.15, -0.32);
        b.forearmR.rotation.set(-0.35 - Math.max(0, alt) * 0.4, 0, 0);
        b.legL.rotation.x = -0.22 - bounce * 0.16;
        b.legR.rotation.x = 0.22 - bounce * 0.1;
        if (b.shinL) b.shinL.rotation.x = 0.28 + bounce * 0.22;
        if (b.shinR) b.shinR.rotation.x = 0.22 + bounce * 0.18;
      }
    }
  }

  public dispose(): void {
    for (const m of this.materials) {
      m.dispose();
    }
    (this.shadowBlob.material as THREE.Material).dispose();
    this.shadowBlob.geometry.dispose();
    this.auraMat.dispose();
    this.auraRing.geometry.dispose();
  }
}
