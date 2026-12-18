import * as THREE from 'three';
import { ARENAS, ARENA_ORDER } from './data';
import type { ArenaId } from './types';

export const RING_HALF_X = 5.4;
export const RING_HALF_Z = 4.6;
export const RING_FLOOR_Y = 0;

interface AmbientParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  phase: number;
  scale: number;
  colorIdx: 0 | 1;
}

interface DynamicRope {
  geo: THREE.BufferGeometry;
  basePos: Float32Array;
  side: -1 | 1;
  heightY: number;
  halfLen: number;
  displacement: number;
  velocity: number;
  verticalDisp: number;
  verticalVel: number;
  active: boolean;
}

export class RingArena {
  public readonly group = new THREE.Group();
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly keyLight: THREE.DirectionalLight;
  public readonly rimLight: THREE.DirectionalLight;
  public readonly spotLeft: THREE.SpotLight;
  public readonly spotRight: THREE.SpotLight;

  private currentArena: ArenaId = 'classic';
  private matMaterial: THREE.MeshStandardMaterial;
  private apronMaterial: THREE.MeshStandardMaterial;
  private floorMaterial: THREE.MeshStandardMaterial;
  private frontEdgeMaterial: THREE.MeshStandardMaterial;
  private postSteelMaterial: THREE.MeshStandardMaterial;
  private ropeMaterials: [
    THREE.MeshStandardMaterial,
    THREE.MeshStandardMaterial,
    THREE.MeshStandardMaterial,
  ];
  private postMatA: THREE.MeshStandardMaterial;
  private postMatB: THREE.MeshStandardMaterial;
  private backdropMat: THREE.MeshBasicMaterial;
  private floodGlowLeftMat: THREE.MeshBasicMaterial;
  private floodGlowRightMat: THREE.MeshBasicMaterial;

  private trussGroup = new THREE.Group();
  private cageGroup = new THREE.Group();
  private propGroups: Record<ArenaId, THREE.Group>;
  private backdropTextures: Record<ArenaId, THREE.Texture>;
  private matTextures: Record<ArenaId, THREE.CanvasTexture>;
  private textures: THREE.Texture[] = [];
  private dynamicRopes: DynamicRope[] = [];

  // Animated prop references (no lights inside)
  private classicFlashBulbs: THREE.Mesh[] = [];
  private undergroundLamps: THREE.Group[] = [];
  private neonEqBars: THREE.Mesh[] = [];
  private rooftopBeaconMat: THREE.MeshBasicMaterial | null = null;
  private dojoLanterns: THREE.Group[] = [];
  private infernoFlames: THREE.Mesh[] = [];
  private infernoLavaMats: THREE.MeshBasicMaterial[] = [];

  // Pooled instanced ambient particles (zero per-frame allocations)
  private readonly particleCount = 44;
  private readonly particleMesh: THREE.InstancedMesh;
  private readonly particles: AmbientParticle[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly tempColor = new THREE.Color();
  private readonly pColorA = new THREE.Color(0xffffff);
  private readonly pColorB = new THREE.Color(0xfef08a);
  private baseSpotIntensity = 58;
  private baseRimIntensity = 1.45;
  private baseRopeEmissive = 0;
  private baseBackdropColor = new THREE.Color(0xc2d4f4);
  private crowdHypeTarget = 0;
  private crowdHype = 0;

  constructor(private readonly scene: THREE.Scene) {
    this.group.name = 'RingArena';

    // Constant light rig (never added/removed at runtime to avoid WebGL2 shader recompiles)
    this.hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x33271e, 1.65);
    scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff5e0, 3.0);
    this.keyLight.position.set(4, 14, 9);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 34;
    this.keyLight.shadow.camera.left = -8.5;
    this.keyLight.shadow.camera.right = 8.5;
    this.keyLight.shadow.camera.top = 7;
    this.keyLight.shadow.camera.bottom = -4;
    this.keyLight.shadow.bias = -0.0005;
    scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0x38bdf8, 1.45);
    this.rimLight.position.set(-6, 8, -9);
    scene.add(this.rimLight);

    this.spotLeft = new THREE.SpotLight(0xffe8b6, 58, 30, Math.PI / 4, 0.45, 1.4);
    this.spotLeft.position.set(-4.5, 10.5, 2.5);
    this.spotLeft.target.position.set(-1.5, 0, 0);
    scene.add(this.spotLeft);
    scene.add(this.spotLeft.target);

    this.spotRight = new THREE.SpotLight(0xffe8b6, 58, 30, Math.PI / 4, 0.45, 1.4);
    this.spotRight.position.set(4.5, 10.5, 2.5);
    this.spotRight.target.position.set(1.5, 0, 0);
    scene.add(this.spotRight);
    scene.add(this.spotRight.target);

    // Preload all 6 arena backdrop textures
    const loader = new THREE.TextureLoader();
    this.backdropTextures = {} as Record<ArenaId, THREE.Texture>;
    for (const id of ARENA_ORDER) {
      const tex = loader.load(ARENAS[id].backdropPath);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.repeat.x = -1;
      tex.offset.x = 1;
      this.backdropTextures[id] = tex;
      this.textures.push(tex);
    }

    // Generate crisp procedural ring mat textures for each arena
    this.matTextures = {} as Record<ArenaId, THREE.CanvasTexture>;
    for (const id of ARENA_ORDER) {
      const mTex = this.createMatTexture(id);
      this.matTextures[id] = mTex;
      this.textures.push(mTex);
    }

    // Shared materials updated per arena theme
    this.matMaterial = new THREE.MeshStandardMaterial({
      map: this.matTextures.classic,
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.05,
    });
    this.apronMaterial = new THREE.MeshStandardMaterial({
      color: 0x1e3a8a,
      roughness: 0.65,
      metalness: 0.15,
    });
    this.floorMaterial = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.9,
      metalness: 0.08,
    });
    this.frontEdgeMaterial = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.4,
      metalness: 0.3,
      emissive: 0x000000,
      emissiveIntensity: 0.5,
    });
    this.postSteelMaterial = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.35,
      metalness: 0.72,
    });
    this.ropeMaterials = [
      new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45, metalness: 0.1, emissive: 0x000000 }),
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45, metalness: 0.1, emissive: 0x000000 }),
      new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.45, metalness: 0.1, emissive: 0x000000 }),
    ];
    this.postMatA = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.4, metalness: 0.25 });
    this.postMatB = new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.4, metalness: 0.25 });
    this.backdropMat = new THREE.MeshBasicMaterial({
      map: this.backdropTextures.classic,
      color: 0xc2d4f4,
      side: THREE.BackSide,
      fog: false,
    });
    this.floodGlowLeftMat = new THREE.MeshBasicMaterial({ color: 0xfff3d1 });
    this.floodGlowRightMat = new THREE.MeshBasicMaterial({ color: 0xfff3d1 });

    this.propGroups = {
      classic: new THREE.Group(),
      underground: new THREE.Group(),
      neon: new THREE.Group(),
      rooftop: new THREE.Group(),
      dojo: new THREE.Group(),
      inferno: new THREE.Group(),
    };

    this.buildRingGeometry();
    this.buildTrussAndBackdrop();
    this.buildCageOverlay();
    this.buildArenaPropGroups();

    // Pooled ambient atmosphere particles
    const pGeo = new THREE.OctahedronGeometry(0.085, 0);
    const pMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.78,
    });
    this.particleMesh = new THREE.InstancedMesh(pGeo, pMat, this.particleCount);
    this.particleMesh.frustumCulled = false;
    for (let i = 0; i < this.particleCount; i++) {
      const p: AmbientParticle = {
        x: (Math.random() - 0.5) * 20,
        y: 0.4 + Math.random() * 8.2,
        z: -10.5 + Math.random() * 7.5,
        vx: (Math.random() - 0.5) * 0.45,
        vy: 0.25 + Math.random() * 0.65,
        phase: Math.random() * Math.PI * 2,
        scale: 0.5 + Math.random() * 0.75,
        colorIdx: i % 2 === 0 ? 0 : 1,
      };
      this.particles.push(p);
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.scale.setScalar(p.scale);
      this.dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, this.dummy.matrix);
      this.particleMesh.setColorAt(i, this.pColorA);
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
    this.group.add(this.particleMesh);

    scene.add(this.group);
    this.applyTheme('classic');
  }

  public getCurrentArena(): ArenaId {
    return this.currentArena;
  }

  public getTextures(): THREE.Texture[] {
    return this.textures;
  }

  /** Flexes the left (-1) or right (+1) ring ropes outward at impactY with a springy oscillation. */
  public triggerRopeBounce(side: -1 | 1, impactY: number, intensity = 0.85): void {
    const k = THREE.MathUtils.clamp(intensity, 0.35, 1.45);
    const clampedY = THREE.MathUtils.clamp(impactY, 0.35, 2.2);
    for (const rope of this.dynamicRopes) {
      if (rope.side !== side) continue;
      const yDist = Math.abs(rope.heightY - clampedY);
      const weight = THREE.MathUtils.clamp(1.18 - yDist * 0.52, 0.38, 1.0);
      rope.displacement = THREE.MathUtils.clamp(
        rope.displacement + side * 0.34 * k * weight,
        -1.35,
        1.35
      );
      rope.velocity += side * 14.5 * k * weight;
      rope.verticalVel += (Math.random() - 0.5) * 2.6 * k * weight;
      rope.active = true;
    }
  }

  /** Snaps all dynamic side ropes back to their taut rest state. */
  public resetRopes(): void {
    for (const rope of this.dynamicRopes) {
      rope.displacement = 0;
      rope.velocity = 0;
      rope.verticalDisp = 0;
      rope.verticalVel = 0;
      if (rope.active) {
        const posAttr = rope.geo.getAttribute('position') as THREE.BufferAttribute;
        (posAttr.array as Float32Array).set(rope.basePos);
        posAttr.needsUpdate = true;
        rope.active = false;
      }
    }
  }

  /** Returns the peak current horizontal deflection magnitude for left and right ropes. */
  public getRopeDeflection(): { left: number; right: number } {
    let left = 0;
    let right = 0;
    for (const rope of this.dynamicRopes) {
      const mag = Math.abs(rope.displacement);
      if (rope.side === -1) left = Math.max(left, mag);
      else right = Math.max(right, mag);
    }
    return {
      left: Number(left.toFixed(3)),
      right: Number(right.toFixed(3)),
    };
  }

  private updateDynamicRopes(dt: number): void {
    const subSteps = 2;
    const subDt = Math.min(0.03, dt) / subSteps;
    const stiffness = 285;
    const damping = 6.6;
    const vStiffness = 360;
    const vDamping = 8.4;
    const halfPi = Math.PI * 0.5;

    for (const rope of this.dynamicRopes) {
      if (!rope.active) continue;

      for (let s = 0; s < subSteps; s++) {
        const acc = -stiffness * rope.displacement - damping * rope.velocity;
        rope.velocity += acc * subDt;
        rope.displacement += rope.velocity * subDt;

        const vAcc = -vStiffness * rope.verticalDisp - vDamping * rope.verticalVel;
        rope.verticalVel += vAcc * subDt;
        rope.verticalDisp += rope.verticalVel * subDt;
      }

      rope.displacement = THREE.MathUtils.clamp(rope.displacement, -1.4, 1.4);
      rope.verticalDisp = THREE.MathUtils.clamp(rope.verticalDisp, -0.35, 0.35);

      const posAttr = rope.geo.getAttribute('position') as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const base = rope.basePos;

      const settled =
        Math.abs(rope.displacement) < 0.002 &&
        Math.abs(rope.velocity) < 0.015 &&
        Math.abs(rope.verticalDisp) < 0.002 &&
        Math.abs(rope.verticalVel) < 0.015;

      if (settled) {
        rope.displacement = 0;
        rope.velocity = 0;
        rope.verticalDisp = 0;
        rope.verticalVel = 0;
        arr.set(base);
        posAttr.needsUpdate = true;
        rope.active = false;
        continue;
      }

      const invHalfLen = 1 / rope.halfLen;
      const dispX = rope.displacement;
      const dispY = rope.verticalDisp;
      for (let i = 0; i < arr.length; i += 3) {
        const u = Math.max(-1, Math.min(1, base[i + 1] * invHalfLen));
        const c = Math.cos(u * halfPi);
        const profile = c * (0.35 + 0.65 * c);
        arr[i] = base[i] + dispX * profile;
        arr[i + 2] = base[i + 2] - dispY * profile;
      }
      posAttr.needsUpdate = true;
    }
  }

  private createMatTexture(arenaId: ArenaId): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    if (arenaId === 'classic') {
      ctx.fillStyle = '#efeae0';
      ctx.fillRect(0, 0, size, size);
      // Subtle canvas weave
      ctx.strokeStyle = 'rgba(120, 113, 108, 0.1)';
      ctx.lineWidth = 1;
      for (let i = 0; i < size; i += 16) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, size);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(size, i);
        ctx.stroke();
      }
      // Navy outer border & gold inner trim
      ctx.strokeStyle = '#1e3a8a';
      ctx.lineWidth = 28;
      ctx.strokeRect(14, 14, size - 28, size - 28);
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 4;
      ctx.strokeRect(36, 36, size - 72, size - 72);
      // Center championship circle
      ctx.strokeStyle = 'rgba(30, 58, 138, 0.35)';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, 108, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(217, 119, 6, 0.45)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, 92, 0, Math.PI * 2);
      ctx.stroke();
      // Corner red/blue accents
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(28, 28, 44, 44);
      ctx.fillRect(28, size - 72, 44, 44);
      ctx.fillStyle = '#2563eb';
      ctx.fillRect(size - 72, 28, 44, 44);
      ctx.fillRect(size - 72, size - 72, 44, 44);
    } else if (arenaId === 'underground') {
      ctx.fillStyle = '#8b7e70';
      ctx.fillRect(0, 0, size, size);
      // Gritty worn scuffs & patched seams
      for (let i = 0; i < 90; i++) {
        const rx = (Math.sin(i * 12.9898) * 0.5 + 0.5) * size;
        const ry = (Math.cos(i * 78.233) * 0.5 + 0.5) * size;
        const rad = 12 + (i % 24);
        ctx.fillStyle = i % 3 === 0 ? 'rgba(30, 20, 16, 0.18)' : 'rgba(180, 160, 135, 0.14)';
        ctx.beginPath();
        ctx.arc(rx, ry, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      // Dark crimson industrial border
      ctx.strokeStyle = '#5c1818';
      ctx.lineWidth = 24;
      ctx.strokeRect(12, 12, size - 24, size - 24);
      // Chalk fight circle & X center
      ctx.strokeStyle = 'rgba(245, 235, 220, 0.42)';
      ctx.lineWidth = 6;
      ctx.setLineDash([14, 10]);
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, 118, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(185, 28, 28, 0.38)';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(size / 2 - 48, size / 2 - 48);
      ctx.lineTo(size / 2 + 48, size / 2 + 48);
      ctx.moveTo(size / 2 + 48, size / 2 - 48);
      ctx.lineTo(size / 2 - 48, size / 2 + 48);
      ctx.stroke();
    } else if (arenaId === 'neon') {
      ctx.fillStyle = '#182036';
      ctx.fillRect(0, 0, size, size);
      // Cyber grid lines
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.22)';
      ctx.lineWidth = 2;
      for (let i = 0; i <= size; i += 32) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, size);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(size, i);
        ctx.stroke();
      }
      // Neon outer frame
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 10;
      ctx.strokeRect(20, 20, size - 40, size - 40);
      ctx.strokeStyle = '#e879f9';
      ctx.lineWidth = 4;
      ctx.strokeRect(36, 36, size - 72, size - 72);
      // Glowing octagonal cyber ring in center
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 6;
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
        const px = size / 2 + Math.cos(a) * 112;
        const py = size / 2 + Math.sin(a) * 112;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.strokeStyle = '#e879f9';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, 72, 0, Math.PI * 2);
      ctx.stroke();
    } else if (arenaId === 'rooftop') {
      ctx.fillStyle = '#737d8c';
      ctx.fillRect(0, 0, size, size);
      // Concrete slab joints
      ctx.strokeStyle = 'rgba(30, 41, 59, 0.35)';
      ctx.lineWidth = 3;
      for (let i = 64; i < size; i += 64) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, size);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(size, i);
        ctx.stroke();
      }
      // Hazard yellow rooftop perimeter stripe
      ctx.strokeStyle = '#eab308';
      ctx.lineWidth = 16;
      ctx.strokeRect(22, 22, size - 44, size - 44);
      // Helipad-style sunset center ring
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.72)';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, 114, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(64, size / 2);
      ctx.lineTo(size - 64, size / 2);
      ctx.stroke();
    } else if (arenaId === 'dojo') {
      // Woven tatami straw-gold mat
      ctx.fillStyle = '#d6be86';
      ctx.fillRect(0, 0, size, size);
      ctx.strokeStyle = 'rgba(138, 108, 52, 0.22)';
      ctx.lineWidth = 2;
      for (let i = 0; i < size; i += 8) {
        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(size, i);
        ctx.stroke();
      }
      // Tatami panel dividers (dark indigo/crimson cloth borders)
      ctx.strokeStyle = '#451a03';
      ctx.lineWidth = 10;
      ctx.strokeRect(10, 10, size - 20, size - 20);
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(size / 2, 16);
      ctx.lineTo(size / 2, size - 16);
      ctx.moveTo(16, size / 3);
      ctx.lineTo(size - 16, size / 3);
      ctx.moveTo(16, (size * 2) / 3);
      ctx.lineTo(size - 16, (size * 2) / 3);
      ctx.stroke();
      // Crimson painted dojo center ring
      ctx.strokeStyle = 'rgba(153, 27, 27, 0.65)';
      ctx.lineWidth = 12;
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, 104, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      // Inferno: scorched dark basalt stone with glowing molten cracks
      ctx.fillStyle = '#2d2629';
      ctx.fillRect(0, 0, size, size);
      // Basalt stone facets
      ctx.strokeStyle = '#181214';
      ctx.lineWidth = 4;
      for (let i = 0; i < 16; i++) {
        const x1 = (Math.sin(i * 7.3) * 0.5 + 0.5) * size;
        const y1 = (Math.cos(i * 4.1) * 0.5 + 0.5) * size;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 + 90, y1 + 45);
        ctx.lineTo(x1 + 35, y1 + 100);
        ctx.closePath();
        ctx.stroke();
      }
      // Molten magma perimeter ring
      ctx.strokeStyle = '#ea580c';
      ctx.lineWidth = 14;
      ctx.strokeRect(18, 18, size - 36, size - 36);
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 3;
      ctx.strokeRect(18, 18, size - 36, size - 36);
      // Glowing cracked magma circle at center
      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, 106, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(254, 240, 138, 0.65)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, 106, 0, Math.PI * 2);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  private buildRingGeometry(): void {
    const w = RING_HALF_X * 2 + 1.4;
    const d = RING_HALF_Z * 2 + 1.4;

    // Main canvas mat (top surface at y = 0)
    const matGeo = new THREE.BoxGeometry(w, 0.28, d);
    const matMesh = new THREE.Mesh(matGeo, this.matMaterial);
    matMesh.position.set(0, -0.14, 0);
    matMesh.receiveShadow = true;
    this.group.add(matMesh);

    // Raised ring apron skirt
    const apronGeo = new THREE.BoxGeometry(w + 0.14, 1.35, d + 0.14);
    const apronMesh = new THREE.Mesh(apronGeo, this.apronMaterial);
    apronMesh.position.set(0, -0.95, 0);
    apronMesh.receiveShadow = true;
    this.group.add(apronMesh);

    // Arena floor surrounding ring
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(76, 56), this.floorMaterial);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -1.62;
    floor.receiveShadow = true;
    this.group.add(floor);

    // Corner posts & padded turnbuckles
    const postX = RING_HALF_X + 0.45;
    const postZ = RING_HALF_Z + 0.45;
    const corners: Array<[number, number, boolean]> = [
      [-postX, -postZ, true],
      [postX, -postZ, false],
      [-postX, postZ, true],
      [postX, postZ, false],
    ];

    const postGeo = new THREE.CylinderGeometry(0.16, 0.19, 2.55, 10);
    const padGeo = new THREE.CylinderGeometry(0.24, 0.24, 1.65, 10);

    for (const [cx, cz, isLeft] of corners) {
      const post = new THREE.Mesh(postGeo, this.postSteelMaterial);
      post.position.set(cx, 1.15, cz);
      post.castShadow = true;
      this.group.add(post);

      const pad = new THREE.Mesh(padGeo, isLeft ? this.postMatA : this.postMatB);
      pad.position.set(cx, 1.15, cz);
      pad.castShadow = true;
      this.group.add(pad);
    }

    // 3 tensioned ropes on back, left, right (front unobstructed for 2.5D view)
    const ropeHeights = [0.68, 1.24, 1.80];
    const ropeLenX = postX * 2;
    const ropeLenZ = postZ * 2;
    const ropeHalfZ = ropeLenZ * 0.5;

    ropeHeights.forEach((ry, idx) => {
      const rMat = this.ropeMaterials[idx];
      const backRope = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, ropeLenX, 8), rMat);
      backRope.rotation.z = Math.PI / 2;
      backRope.position.set(0, ry, -postZ);
      this.group.add(backRope);

      const leftGeo = new THREE.CylinderGeometry(0.044, 0.044, ropeLenZ, 8, 20);
      const leftRope = new THREE.Mesh(leftGeo, rMat);
      leftRope.rotation.x = Math.PI / 2;
      leftRope.position.set(-postX, ry, 0);
      this.group.add(leftRope);
      this.dynamicRopes.push({
        geo: leftGeo,
        basePos: new Float32Array((leftGeo.getAttribute('position') as THREE.BufferAttribute).array as Float32Array),
        side: -1,
        heightY: ry,
        halfLen: ropeHalfZ,
        displacement: 0,
        velocity: 0,
        verticalDisp: 0,
        verticalVel: 0,
        active: false,
      });

      const rightGeo = new THREE.CylinderGeometry(0.044, 0.044, ropeLenZ, 8, 20);
      const rightRope = new THREE.Mesh(rightGeo, rMat);
      rightRope.rotation.x = Math.PI / 2;
      rightRope.position.set(postX, ry, 0);
      this.group.add(rightRope);
      this.dynamicRopes.push({
        geo: rightGeo,
        basePos: new Float32Array((rightGeo.getAttribute('position') as THREE.BufferAttribute).array as Float32Array),
        side: 1,
        heightY: ry,
        halfLen: ropeHalfZ,
        displacement: 0,
        velocity: 0,
        verticalDisp: 0,
        verticalVel: 0,
        active: false,
      });
    });

    // Subtle front floor edge bar
    const frontEdge = new THREE.Mesh(
      new THREE.BoxGeometry(w + 0.16, 0.12, 0.14),
      this.frontEdgeMaterial
    );
    frontEdge.position.set(0, -0.04, d / 2 + 0.04);
    this.group.add(frontEdge);
  }

  private buildTrussAndBackdrop(): void {
    // Overhead steel lighting truss (shown on indoor arenas)
    const trussMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.7 });
    const barGeo = new THREE.BoxGeometry(15.5, 0.28, 0.28);
    const trussBack = new THREE.Mesh(barGeo, trussMat);
    trussBack.position.set(0, 8.8, -4.2);
    this.trussGroup.add(trussBack);

    const trussFront = new THREE.Mesh(barGeo, trussMat);
    trussFront.position.set(0, 8.8, 3.2);
    this.trussGroup.add(trussFront);

    // Overhead spotlight fixtures
    const lampGeo = new THREE.BoxGeometry(0.95, 0.35, 0.55);
    const bulbGeo = new THREE.PlaneGeometry(0.8, 0.42);
    for (const lx of [-4.8, -1.8, 1.8, 4.8]) {
      const fixture = new THREE.Mesh(lampGeo, trussMat);
      fixture.position.set(lx, 8.5, -2.5);
      fixture.rotation.x = 0.25;
      this.trussGroup.add(fixture);

      const bulb = new THREE.Mesh(bulbGeo, lx < 0 ? this.floodGlowLeftMat : this.floodGlowRightMat);
      bulb.position.set(lx, 8.31, -2.44);
      bulb.rotation.x = Math.PI / 2 + 0.25;
      this.trussGroup.add(bulb);
    }
    this.group.add(this.trussGroup);

    // Curved cyclorama backdrop
    const backdropGeo = new THREE.CylinderGeometry(28, 28, 19, 36, 1, true, Math.PI * 0.56, Math.PI * 0.88);
    const backdrop = new THREE.Mesh(backdropGeo, this.backdropMat);
    backdrop.position.set(0, 5.2, 4);
    this.group.add(backdrop);
  }

  private buildCageOverlay(): void {
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.4, metalness: 0.8 });
    const postX = RING_HALF_X + 0.55;
    const postZ = RING_HALF_Z + 0.55;

    for (let x = -postX; x <= postX + 0.01; x += postX / 2) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 3.6, 6), steelMat);
      p.position.set(x, 1.8, -postZ);
      this.cageGroup.add(p);
    }
    const topRail = new THREE.Mesh(new THREE.BoxGeometry(postX * 2 + 0.2, 0.14, 0.14), steelMat);
    topRail.position.set(0, 3.6, -postZ);
    this.cageGroup.add(topRail);

    const fenceMat = new THREE.MeshBasicMaterial({
      color: 0x94a3b8,
      wireframe: true,
      transparent: true,
      opacity: 0.22,
    });
    const backFence = new THREE.Mesh(new THREE.PlaneGeometry(postX * 2, 3.4, 18, 6), fenceMat);
    backFence.position.set(0, 1.8, -postZ);
    this.cageGroup.add(backFence);

    this.cageGroup.visible = false;
    this.group.add(this.cageGroup);
  }

  private buildArenaPropGroups(): void {
    this.buildClassicProps(this.propGroups.classic);
    this.buildUndergroundProps(this.propGroups.underground);
    this.buildNeonProps(this.propGroups.neon);
    this.buildRooftopProps(this.propGroups.rooftop);
    this.buildDojoProps(this.propGroups.dojo);
    this.buildInfernoProps(this.propGroups.inferno);

    for (const id of ARENA_ORDER) {
      this.propGroups[id].visible = false;
      this.group.add(this.propGroups[id]);
    }
  }

  private buildClassicProps(g: THREE.Group): void {
    // Championship stadium barricades & shimmering camera-flash glints in the crowd
    const barrierMat = new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.5, metalness: 0.3 });
    const trimMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(20, 0.9, 0.4), barrierMat);
    backWall.position.set(0, -1.15, -8.5);
    g.add(backWall);

    const goldStrip = new THREE.Mesh(new THREE.BoxGeometry(20, 0.1, 0.44), trimMat);
    goldStrip.position.set(0, -0.75, -8.5);
    g.add(goldStrip);

    // Subtle stadium crowd flashbulbs placed along background stands
    const flashGeo = new THREE.OctahedronGeometry(0.18, 0);
    for (let i = 0; i < 12; i++) {
      const fMat = new THREE.MeshBasicMaterial({
        color: i % 3 === 0 ? 0xfef08a : 0xffffff,
        transparent: true,
        opacity: 0.0,
      });
      const bulb = new THREE.Mesh(flashGeo, fMat);
      const angle = ((i / 11) - 0.5) * 1.15;
      bulb.position.set(Math.sin(angle) * 18, 2.2 + (i % 4) * 1.4, -12 - Math.cos(angle) * 4);
      g.add(bulb);
      this.classicFlashBulbs.push(bulb);
    }
  }

  private buildUndergroundProps(g: THREE.Group): void {
    // Raw concrete pillars along back
    const concreteMat = new THREE.MeshStandardMaterial({ color: 0x3b3532, roughness: 0.92, metalness: 0.06 });
    const rustMat = new THREE.MeshStandardMaterial({ color: 0x451a17, roughness: 0.72, metalness: 0.48 });
    const crateMat = new THREE.MeshStandardMaterial({ color: 0x5c3c24, roughness: 0.85, metalness: 0.05 });

    for (const px of [-9.2, -4.6, 4.6, 9.2]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.95, 11, 0.95), concreteMat);
      pillar.position.set(px, 3.8, -8.6);
      g.add(pillar);
    }

    // Industrial oil drums & crates in the shadows
    const drumGeo = new THREE.CylinderGeometry(0.42, 0.42, 1.15, 10);
    for (const [dx, dz] of [[-8.0, -6.5], [-7.1, -6.9], [7.8, -6.4]]) {
      const drum = new THREE.Mesh(drumGeo, rustMat);
      drum.position.set(dx, -1.04, dz);
      g.add(drum);
    }
    const crate = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.0, 1.1), crateMat);
    crate.position.set(8.8, -1.12, -5.8);
    crate.rotation.y = 0.35;
    g.add(crate);

    // 3 hanging industrial pendant cage lamps swaying gently
    const shadeGeo = new THREE.ConeGeometry(0.68, 0.5, 10, 1, true);
    const cordGeo = new THREE.CylinderGeometry(0.025, 0.025, 2.6, 6);
    const bulbGeo = new THREE.SphereGeometry(0.22, 8, 8);
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffb347 });

    for (const lx of [-3.6, 0, 3.6]) {
      const lampPivot = new THREE.Group();
      lampPivot.position.set(lx, 8.6, -2.2);

      const cord = new THREE.Mesh(cordGeo, rustMat);
      cord.position.y = -1.3;
      lampPivot.add(cord);

      const shade = new THREE.Mesh(shadeGeo, rustMat);
      shade.position.y = -2.5;
      lampPivot.add(shade);

      const bulb = new THREE.Mesh(bulbGeo, bulbMat);
      bulb.position.y = -2.72;
      lampPivot.add(bulb);

      g.add(lampPivot);
      this.undergroundLamps.push(lampPivot);
    }
  }

  private buildNeonProps(g: THREE.Group): void {
    // 4 futuristic cyber holo-pylons flanking the ring
    const darkMetal = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.3, metalness: 0.85 });
    const cyanGlow = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
    const magGlow = new THREE.MeshBasicMaterial({ color: 0xe879f9 });

    const pylonPositions: Array<[number, number, boolean]> = [
      [-8.8, -6.4, true],
      [-5.6, -8.2, false],
      [5.6, -8.2, true],
      [8.8, -6.4, false],
    ];

    for (const [px, pz, isCyan] of pylonPositions) {
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.7, 7.6, 0.7), darkMetal);
      body.position.set(px, 2.2, pz);
      g.add(body);

      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.14, 7.0, 0.76), isCyan ? cyanGlow : magGlow);
      strip.position.set(px, 2.2, pz);
      g.add(strip);
    }

    // Glowing holographic arch behind the ring
    const arch = new THREE.Mesh(
      new THREE.TorusGeometry(6.8, 0.11, 8, 28, Math.PI),
      cyanGlow
    );
    arch.position.set(0, 1.4, -7.8);
    g.add(arch);

    const innerArch = new THREE.Mesh(
      new THREE.TorusGeometry(6.2, 0.06, 8, 28, Math.PI),
      magGlow
    );
    innerArch.position.set(0, 1.4, -7.8);
    g.add(innerArch);

    // Animated neon equalizer bars along back floor
    const eqGeo = new THREE.BoxGeometry(0.45, 1.0, 0.2);
    for (let i = 0; i < 10; i++) {
      const bar = new THREE.Mesh(eqGeo, i % 2 === 0 ? cyanGlow : magGlow);
      bar.position.set(-4.5 + i * 1.0, -0.6, -7.4);
      g.add(bar);
      this.neonEqBars.push(bar);
    }
  }

  private buildRooftopProps(g: THREE.Group): void {
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.65, metalness: 0.4 });
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x573b28, roughness: 0.85, metalness: 0.05 });

    // Silhouetted rooftop water tower on back-left
    const towerGroup = new THREE.Group();
    towerGroup.position.set(-9.8, -1.6, -8.8);
    for (const [lx, lz] of [[-0.8, -0.8], [0.8, -0.8], [-0.8, 0.8], [0.8, 0.8]]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 3.6, 6), steelMat);
      leg.position.set(lx, 1.8, lz);
      towerGroup.add(leg);
    }
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(1.35, 1.35, 2.4, 12), woodMat);
    tank.position.y = 4.6;
    towerGroup.add(tank);
    const roof = new THREE.Mesh(new THREE.ConeGeometry(1.5, 1.1, 12), steelMat);
    roof.position.y = 6.3;
    towerGroup.add(roof);
    g.add(towerGroup);

    // HVAC units & radio antenna with blinking red beacon on back-right
    const hvac = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.35, 1.6), steelMat);
    hvac.position.set(8.8, -0.95, -7.8);
    g.add(hvac);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.14, 7.8, 6), steelMat);
    mast.position.set(9.8, 2.3, -9.2);
    g.add(mast);

    this.rooftopBeaconMat = new THREE.MeshBasicMaterial({ color: 0xff2222 });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 8), this.rooftopBeaconMat);
    beacon.position.set(9.8, 6.25, -9.2);
    g.add(beacon);

    // Perimeter rooftop parapet wall
    const parapet = new THREE.Mesh(new THREE.BoxGeometry(26, 0.9, 0.55), steelMat);
    parapet.position.set(0, -1.18, -9.5);
    g.add(parapet);
  }

  private buildDojoProps(g: THREE.Group): void {
    const crimsonWood = new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.72, metalness: 0.08 });
    const darkTimber = new THREE.MeshStandardMaterial({ color: 0x2c1810, roughness: 0.8, metalness: 0.05 });
    const bambooMat = new THREE.MeshStandardMaterial({ color: 0x3f6212, roughness: 0.65, metalness: 0.04 });
    const lanternGlow = new THREE.MeshBasicMaterial({ color: 0xffb347 });
    const lanternRed = new THREE.MeshBasicMaterial({ color: 0xef4444 });

    // Traditional Torii / Dojo portico framing the back
    const leftPillar = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 7.6, 10), crimsonWood);
    leftPillar.position.set(-5.8, 2.2, -7.8);
    g.add(leftPillar);

    const rightPillar = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 7.6, 10), crimsonWood);
    rightPillar.position.set(5.8, 2.2, -7.8);
    g.add(rightPillar);

    const topBeam = new THREE.Mesh(new THREE.BoxGeometry(14.8, 0.48, 0.65), darkTimber);
    topBeam.position.set(0, 6.0, -7.8);
    g.add(topBeam);

    const subBeam = new THREE.Mesh(new THREE.BoxGeometry(13.2, 0.32, 0.46), crimsonWood);
    subBeam.position.set(0, 4.9, -7.8);
    g.add(subBeam);

    // Stylized bamboo clusters flanking both sides
    const stalkGeo = new THREE.CylinderGeometry(0.11, 0.13, 8.5, 7);
    const bambooPositions: Array<[number, number, number]> = [
      [-9.4, -7.2, 0.06],
      [-8.7, -7.8, -0.04],
      [-10.0, -6.4, 0.09],
      [9.4, -7.2, -0.06],
      [8.7, -7.8, 0.05],
      [10.0, -6.4, -0.08],
    ];
    for (const [bx, bz, tilt] of bambooPositions) {
      const stalk = new THREE.Mesh(stalkGeo, bambooMat);
      stalk.position.set(bx, 2.6, bz);
      stalk.rotation.z = tilt;
      g.add(stalk);
    }

    // 5 glowing paper lanterns hanging from the temple beam
    const lanternGeo = new THREE.SphereGeometry(0.36, 10, 8);
    const capGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.12, 8);
    for (const lx of [-4.4, -2.2, 0, 2.2, 4.4]) {
      const pivot = new THREE.Group();
      pivot.position.set(lx, 4.85, -7.6);

      const stringMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.65, 5), darkTimber);
      stringMesh.position.y = -0.32;
      pivot.add(stringMesh);

      const body = new THREE.Mesh(lanternGeo, Math.abs(lx) === 2.2 ? lanternGlow : lanternRed);
      body.scale.set(0.88, 1.25, 0.88);
      body.position.y = -0.92;
      pivot.add(body);

      const topCap = new THREE.Mesh(capGeo, darkTimber);
      topCap.position.y = -0.5;
      pivot.add(topCap);

      const botCap = new THREE.Mesh(capGeo, darkTimber);
      botCap.position.y = -1.34;
      pivot.add(botCap);

      g.add(pivot);
      this.dojoLanterns.push(pivot);
    }
  }

  private buildInfernoProps(g: THREE.Group): void {
    const obsidianMat = new THREE.MeshStandardMaterial({ color: 0x1c1719, roughness: 0.78, metalness: 0.22 });
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x27272a, roughness: 0.55, metalness: 0.65 });

    // Jagged obsidian rock spires framing the caldera
    const spireConfigs: Array<[number, number, number, number, number]> = [
      [-10.2, -7.8, 1.4, 7.2, 0.16],
      [-7.4, -9.2, 1.6, 8.8, -0.1],
      [-3.5, -10.5, 1.3, 6.2, 0.08],
      [3.8, -10.4, 1.4, 6.6, -0.09],
      [7.6, -9.0, 1.7, 9.0, 0.12],
      [10.4, -7.6, 1.35, 7.0, -0.15],
    ];
    for (const [sx, sz, rad, h, tilt] of spireConfigs) {
      const spire = new THREE.Mesh(new THREE.ConeGeometry(rad, h, 5), obsidianMat);
      spire.position.set(sx, h * 0.5 - 1.65, sz);
      spire.rotation.z = tilt;
      g.add(spire);
    }

    // Glowing molten lava fissure strips on the floor around the ring
    const lavaGeo = new THREE.PlaneGeometry(18, 1.6);
    const lavaMat = new THREE.MeshBasicMaterial({ color: 0xff5500 });
    this.infernoLavaMats.push(lavaMat);
    const backLava = new THREE.Mesh(lavaGeo, lavaMat);
    backLava.rotation.x = -Math.PI / 2;
    backLava.position.set(0, -1.56, -7.2);
    g.add(backLava);

    // 4 fiery iron braziers with flickering flame cones
    const bowlGeo = new THREE.CylinderGeometry(0.55, 0.3, 0.65, 8);
    const standGeo = new THREE.CylinderGeometry(0.22, 0.32, 1.35, 8);
    const flameGeo = new THREE.ConeGeometry(0.42, 1.25, 6);
    const flameMat = new THREE.MeshBasicMaterial({ color: 0xff8c1a });

    for (const [bx, bz] of [[-7.2, -5.6], [-4.2, -7.6], [4.2, -7.6], [7.2, -5.6]]) {
      const stand = new THREE.Mesh(standGeo, ironMat);
      stand.position.set(bx, -0.95, bz);
      g.add(stand);

      const bowl = new THREE.Mesh(bowlGeo, ironMat);
      bowl.position.set(bx, -0.05, bz);
      g.add(bowl);

      const flame = new THREE.Mesh(flameGeo, flameMat);
      flame.position.set(bx, 0.72, bz);
      g.add(flame);
      this.infernoFlames.push(flame);
    }
  }

  public applyTheme(arenaId: ArenaId): void {
    this.currentArena = arenaId;
    const def = ARENAS[arenaId];

    this.scene.background = new THREE.Color(def.bgColor);
    if (!this.scene.fog || !(this.scene.fog instanceof THREE.Fog)) {
      this.scene.fog = new THREE.Fog(def.fogColor, def.fogNear, def.fogFar);
    } else {
      this.scene.fog.color.setHex(def.fogColor);
      this.scene.fog.near = def.fogNear;
      this.scene.fog.far = def.fogFar;
    }

    this.hemiLight.color.setHex(def.hemiSky);
    this.hemiLight.groundColor.setHex(def.hemiGround);
    this.hemiLight.intensity = def.hemiIntensity;

    this.keyLight.color.setHex(def.keyColor);
    this.keyLight.intensity = def.keyIntensity;
    this.keyLight.position.set(def.keyPos[0], def.keyPos[1], def.keyPos[2]);

    this.rimLight.color.setHex(def.rimColor);
    this.rimLight.intensity = def.rimIntensity;
    this.baseRimIntensity = def.rimIntensity;

    this.spotLeft.color.setHex(def.spotLeftColor);
    this.spotLeft.intensity = def.spotIntensity;
    this.spotRight.color.setHex(def.spotRightColor);
    this.spotRight.intensity = def.spotIntensity;
    this.baseSpotIntensity = def.spotIntensity;

    this.matMaterial.map = this.matTextures[arenaId];
    this.matMaterial.color.setHex(def.matTint);
    this.apronMaterial.color.setHex(def.apronColor);
    this.floorMaterial.color.setHex(def.floorColor);
    this.frontEdgeMaterial.color.setHex(def.frontEdgeColor);
    this.frontEdgeMaterial.emissive.setHex(def.frontEdgeEmissive);

    this.postSteelMaterial.color.setHex(def.postMetalColor);
    this.postSteelMaterial.roughness = def.postRoughness;
    this.postSteelMaterial.metalness = def.postMetalness;

    this.baseRopeEmissive = def.ropeEmissive;
    def.ropeColors.forEach((hex, idx) => {
      this.ropeMaterials[idx].color.setHex(hex);
      this.ropeMaterials[idx].emissive.setHex(def.ropeEmissive > 0 ? hex : 0x000000);
      this.ropeMaterials[idx].emissiveIntensity = def.ropeEmissive;
    });

    this.postMatA.color.setHex(def.postColors[0]);
    this.postMatB.color.setHex(def.postColors[1]);

    this.backdropMat.map = this.backdropTextures[arenaId];
    this.baseBackdropColor.setHex(def.backdropTint);
    this.backdropMat.color.copy(this.baseBackdropColor);
    this.floodGlowLeftMat.color.setHex(def.spotLeftColor);
    this.floodGlowRightMat.color.setHex(def.spotRightColor);

    this.trussGroup.visible = def.showTruss;
    this.cageGroup.visible = def.hasCage;

    for (const id of ARENA_ORDER) {
      this.propGroups[id].visible = id === arenaId;
    }

    // Recolor pooled ambient particles for this arena
    this.pColorA.setHex(def.particleColors[0]);
    this.pColorB.setHex(def.particleColors[1]);
    for (let i = 0; i < this.particleCount; i++) {
      this.particleMesh.setColorAt(i, this.particles[i].colorIdx === 0 ? this.pColorA : this.pColorB);
    }
    if (this.particleMesh.instanceColor) {
      this.particleMesh.instanceColor.needsUpdate = true;
    }
  }

  /** Sets the normalized crowd surge energy [0..1] for subtle arena lighting and backdrop pulses. */
  public setCrowdHype(energy: number): void {
    this.crowdHypeTarget = THREE.MathUtils.clamp(energy, 0, 1);
  }

  public update(dt: number, elapsed: number): void {
    const id = this.currentArena;
    this.updateDynamicRopes(dt);

    // Smoothly track crowd surge energy for subtle, non-intrusive arena hype feedback
    const hypeRate = this.crowdHypeTarget > this.crowdHype ? 6.0 : 2.2;
    this.crowdHype += (this.crowdHypeTarget - this.crowdHype) * Math.min(1, dt * hypeRate);
    if (this.crowdHype < 0.004) this.crowdHype = 0;

    // 136 BPM beat pulse (2.267 Hz -> 7.12 rad/s half-wave rectified)
    const hypeBeat = Math.pow(Math.max(0, Math.sin(elapsed * 7.12)), 2);
    const hypeBoost = this.crowdHype * (0.09 + hypeBeat * 0.14);

    // Subtle crowd backdrop energy brightness pulse
    this.tempColor.copy(this.baseBackdropColor).multiplyScalar(1 + hypeBoost * 0.85);
    this.backdropMat.color.copy(this.tempColor);

    // Subtle overhead rim & spotlight pulse (per-arena animations below build on top of this)
    const spotMult = 1 + hypeBoost;
    this.rimLight.intensity = this.baseRimIntensity * (1 + hypeBoost * 0.9);
    if (id !== 'underground' && id !== 'inferno') {
      this.spotLeft.intensity = this.baseSpotIntensity * spotMult;
      this.spotRight.intensity = this.baseSpotIntensity * spotMult;
    }

    // 1. Update pooled ambient particles
    const isFalling = id === 'dojo';
    const isRisingFast = id === 'inferno' || id === 'neon';
    const particleHypeScale = 1 + this.crowdHype * (0.22 + hypeBeat * 0.25);
    for (let i = 0; i < this.particleCount; i++) {
      const p = this.particles[i];
      if (isFalling) {
        p.y -= dt * (0.45 + p.vy * 0.35);
        p.x += Math.sin(elapsed * 1.4 + p.phase) * dt * 0.6;
        if (p.y < -0.4) {
          p.y = 8.4;
          p.x = (Math.sin(elapsed * 7 + i * 3.1) * 0.5) * 18;
        }
      } else if (isRisingFast) {
        p.y += dt * (0.85 + p.vy * 0.9) * (1 + this.crowdHype * 0.4);
        p.x += Math.sin(elapsed * 2.2 + p.phase) * dt * 0.45;
        if (p.y > 8.6) {
          p.y = -0.8;
          p.x = (Math.cos(elapsed * 5 + i * 2.7) * 0.5) * 18;
        }
      } else {
        p.y += Math.sin(elapsed * 0.9 + p.phase) * dt * 0.25;
        p.x += p.vx * dt * 0.4;
        if (p.x > 10.5) p.x = -10.5;
        if (p.x < -10.5) p.x = 10.5;
      }

      const twinkle = id === 'classic'
        ? Math.max(0.05, Math.pow(Math.sin(elapsed * (3.2 + this.crowdHype * 2.4) + p.phase) * 0.5 + 0.5, 5)) * 1.4
        : 0.65 + Math.sin(elapsed * 2.5 + p.phase) * 0.35;

      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(elapsed * 0.7 + p.phase, elapsed * 1.1 + p.phase, 0);
      this.dummy.scale.setScalar(p.scale * twinkle * particleHypeScale);
      this.dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;

    // 2. Arena-specific subtle animations
    if (id === 'classic') {
      const flashSpeed = 4.5 + this.crowdHype * 4.2;
      const flashExp = 14 - this.crowdHype * 6;
      for (let i = 0; i < this.classicFlashBulbs.length; i++) {
        const mesh = this.classicFlashBulbs[i];
        const mat = mesh.material as THREE.MeshBasicMaterial;
        const pulse = Math.pow(Math.max(0, Math.sin(elapsed * flashSpeed + i * 2.37)), flashExp);
        mat.opacity = Math.min(1, pulse * (0.95 + this.crowdHype * 0.25));
        mesh.scale.setScalar(0.6 + pulse * (1.4 + this.crowdHype * 0.45));
      }
    } else if (id === 'underground') {
      for (let i = 0; i < this.undergroundLamps.length; i++) {
        this.undergroundLamps[i].rotation.z = Math.sin(elapsed * 1.35 + i * 1.7) * (0.065 + this.crowdHype * 0.04);
      }
      const flicker = 1 + Math.sin(elapsed * 11.0) * 0.03 + Math.sin(elapsed * 23.0) * 0.02;
      this.spotLeft.intensity = this.baseSpotIntensity * spotMult * flicker;
      this.spotRight.intensity = this.baseSpotIntensity * spotMult * (2 - flicker);
    } else if (id === 'neon') {
      for (let i = 0; i < this.neonEqBars.length; i++) {
        const h = 0.5 + Math.abs(Math.sin(elapsed * 4.2 + i * 0.72)) * (2.4 + this.crowdHype * (1.1 + hypeBeat * 0.9));
        this.neonEqBars[i].scale.y = h;
        this.neonEqBars[i].position.y = -1.1 + h * 0.5;
      }
      const ropePulse = this.baseRopeEmissive * (0.85 + Math.sin(elapsed * 3.5) * 0.25 + hypeBoost * 1.6);
      for (const rMat of this.ropeMaterials) {
        rMat.emissiveIntensity = ropePulse;
      }
    } else if (id === 'rooftop') {
      if (this.rooftopBeaconMat) {
        const blink = Math.sin(elapsed * (4.0 + this.crowdHype * 3.0)) > 0.25;
        this.rooftopBeaconMat.color.setHex(blink ? 0xff2a2a : 0x450a0a);
      }
    } else if (id === 'dojo') {
      for (let i = 0; i < this.dojoLanterns.length; i++) {
        this.dojoLanterns[i].rotation.z = Math.sin(elapsed * 1.5 + i * 0.95) * (0.08 + this.crowdHype * 0.05);
      }
    } else if (id === 'inferno') {
      for (let i = 0; i < this.infernoFlames.length; i++) {
        const flame = this.infernoFlames[i];
        const sy = 0.85 + Math.sin(elapsed * 10.5 + i * 1.9) * 0.28 + this.crowdHype * (0.25 + hypeBeat * 0.2);
        flame.scale.set(0.9 + Math.cos(elapsed * 8.2 + i) * 0.12, sy, 0.9);
      }
      const heatPulse = 0.9 + Math.sin(elapsed * 3.2) * 0.14;
      this.spotLeft.intensity = this.baseSpotIntensity * spotMult * heatPulse;
      this.spotRight.intensity = this.baseSpotIntensity * spotMult * (1.85 - heatPulse * 0.85);
      for (const lMat of this.infernoLavaMats) {
        this.tempColor.setHSL(0.045 + Math.sin(elapsed * 2.4) * 0.015, 1.0, 0.52 + Math.sin(elapsed * 3.1) * 0.06 + this.crowdHype * 0.06);
        lMat.color.copy(this.tempColor);
      }
    }
  }
}
