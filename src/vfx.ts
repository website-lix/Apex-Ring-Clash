import * as THREE from 'three';

interface SparkParticle {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  baseScale: number;
  streak: boolean;
}

interface ShockRing {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface ImpactFlash {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface AuraTrail {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  startScale: number;
}

export class CombatVFX {
  public readonly group = new THREE.Group();
  private sparks: SparkParticle[] = [];
  private rings: ShockRing[] = [];
  private flashes: ImpactFlash[] = [];
  private trails: AuraTrail[] = [];

  private sparkGeo: THREE.OctahedronGeometry;
  private ringGeo: THREE.RingGeometry;
  private flashGeo: THREE.SphereGeometry;
  private trailGeo: THREE.IcosahedronGeometry;

  constructor(scene: THREE.Scene) {
    this.group.name = 'CombatVFX';
    this.sparkGeo = new THREE.OctahedronGeometry(0.11, 0);
    this.ringGeo = new THREE.RingGeometry(0.22, 0.38, 24);
    this.flashGeo = new THREE.SphereGeometry(0.28, 12, 10);
    this.trailGeo = new THREE.IcosahedronGeometry(0.22, 0);

    // Pre-allocate pooled sparks (zero runtime allocations during combat)
    for (let i = 0; i < 72; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
      const mesh = new THREE.Mesh(this.sparkGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.sparks.push({
        mesh,
        mat,
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 0.3,
        baseScale: 1,
        streak: false,
      });
    }

    // Pre-allocate pooled shockwave rings
    for (let i = 0; i < 12; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.ringGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.rings.push({
        mesh,
        mat,
        life: 0,
        maxLife: 0.35,
        maxScale: 4.5,
      });
    }

    // Pre-allocate bright core impact flashes
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.flashGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.flashes.push({
        mesh,
        mat,
        life: 0,
        maxLife: 0.12,
        maxScale: 2.2,
      });
    }

    // Pre-allocate special aura/afterimage trail puffs
    for (let i = 0; i < 28; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x22e6df,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.trailGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.trails.push({
        mesh,
        mat,
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 0.25,
        startScale: 1.0,
      });
    }

    scene.add(this.group);
  }

  public spawnHitSparks(
    x: number,
    y: number,
    colorHex: number,
    count: number,
    speed = 7.5,
    dirX = 0
  ): void {
    let spawned = 0;
    for (const s of this.sparks) {
      if (s.life > 0) continue;
      s.life = 0.20 + Math.random() * 0.22;
      s.maxLife = s.life;
      s.baseScale = 0.75 + Math.random() * 0.95;
      s.streak = dirX !== 0 && spawned < Math.ceil(count * 0.65);
      s.mesh.visible = true;
      s.mesh.position.set(x, y, 0.28 + (Math.random() - 0.5) * 0.32);
      s.mat.color.setHex(spawned % 4 === 0 ? 0xffffff : colorHex);

      if (s.streak) {
        // Directional punch burst cone flying away from the attacker's fist
        const coneAng = (Math.random() - 0.5) * 1.15;
        const spd = speed * (0.75 + Math.random() * 0.85);
        s.vel.set(
          Math.cos(coneAng) * spd * dirX,
          Math.sin(coneAng) * spd + 1.4,
          (Math.random() - 0.5) * 2.8
        );
      } else {
        const ang = Math.random() * Math.PI * 2;
        const spd = speed * (0.45 + Math.random() * 0.75);
        s.vel.set(
          Math.cos(ang) * spd + dirX * speed * 0.35,
          Math.sin(ang) * spd + 2.0,
          (Math.random() - 0.5) * 3.0
        );
      }

      spawned++;
      if (spawned >= count) break;
    }
  }

  public spawnImpactFlash(x: number, y: number, colorHex: number, maxScale = 2.2, duration = 0.11): void {
    for (const f of this.flashes) {
      if (f.life > 0) continue;
      f.life = duration;
      f.maxLife = duration;
      f.maxScale = maxScale;
      f.mesh.visible = true;
      f.mesh.position.set(x, y, 0.35);
      f.mesh.scale.setScalar(0.5);
      f.mat.color.setHex(colorHex);
      f.mat.opacity = 0.95;
      break;
    }
  }

  public spawnAuraTrail(x: number, y: number, colorHex: number, scale = 1.0, vx = 0, vy = 0.8): void {
    for (const tr of this.trails) {
      if (tr.life > 0) continue;
      tr.life = 0.24 + Math.random() * 0.12;
      tr.maxLife = tr.life;
      tr.startScale = scale;
      tr.mesh.visible = true;
      tr.mesh.position.set(x, y, (Math.random() - 0.5) * 0.35);
      tr.mesh.scale.setScalar(scale);
      tr.vel.set(vx, vy, (Math.random() - 0.5) * 0.8);
      tr.mat.color.setHex(colorHex);
      tr.mat.opacity = 0.72;
      break;
    }
  }

  public spawnShockwave(x: number, y: number, colorHex: number, maxScale = 4.2, flatGround = false): void {
    for (const r of this.rings) {
      if (r.life > 0) continue;
      r.life = 0.34;
      r.maxLife = 0.34;
      r.maxScale = maxScale;
      r.mesh.visible = true;
      r.mesh.position.set(x, y, flatGround ? 0 : 0.32);
      r.mesh.rotation.set(flatGround ? -Math.PI / 2 : 0, 0, 0);
      r.mesh.scale.setScalar(0.42);
      r.mat.color.setHex(colorHex);
      r.mat.opacity = 0.92;
      break;
    }
  }

  /** Dust puffs and crisp tension sparks bursting inward when a fighter bounces off the ring ropes. */
  public spawnRopeImpact(x: number, y: number, side: -1 | 1, intensity = 0.85): void {
    const inward = -side;
    const k = Math.max(0.4, Math.min(1.4, intensity));

    // Inward-spraying chalk/dust puffs
    const dustCount = 3 + Math.round(k * 2);
    for (let i = 0; i < dustCount; i++) {
      this.spawnAuraTrail(
        x + inward * (0.05 + Math.random() * 0.18),
        y + (Math.random() - 0.5) * 0.55,
        i % 2 === 0 ? 0xf1f5f9 : 0xcbd5e1,
        0.55 + Math.random() * 0.35 * k,
        inward * (2.2 + Math.random() * 2.6 * k),
        0.7 + Math.random() * 1.4
      );
    }

    // Crisp rope-tension sparks
    const sparkCount = 6 + Math.round(k * 7);
    this.spawnHitSparks(x, y, 0xfef08a, sparkCount, 6.2 + k * 2.4, inward);

    // Subtle contact flash & vertical rebound ring
    this.spawnImpactFlash(x, y, 0xffffff, 1.15 + k * 0.55, 0.085);
    this.spawnShockwave(x, y, 0xe2e8f0, 2.1 + k * 1.1, false);
  }

  /** Celebratory fountain of golden & fighter-accent sparks around the match winner. */
  public spawnVictoryBurst(x: number, y: number, colorHex: number, count = 14): void {
    let spawned = 0;
    for (const s of this.sparks) {
      if (s.life > 0) continue;
      s.life = 0.48 + Math.random() * 0.36;
      s.maxLife = s.life;
      s.baseScale = 0.8 + Math.random() * 0.85;
      s.streak = false;
      s.mesh.visible = true;
      const spreadX = (Math.random() - 0.5) * 1.4;
      s.mesh.position.set(x + spreadX, y + Math.random() * 0.6, (Math.random() - 0.5) * 0.9);
      const palette = [0xfacc15, colorHex, 0xffffff, 0xfde047];
      s.mat.color.setHex(palette[spawned % palette.length]);
      s.vel.set(
        (Math.random() - 0.5) * 4.6,
        5.8 + Math.random() * 4.4,
        (Math.random() - 0.5) * 3.2
      );
      spawned++;
      if (spawned >= count) break;
    }
    this.spawnAuraTrail(x + (Math.random() - 0.5) * 0.8, y + 0.5, colorHex, 0.85, 0, 2.2);
  }

  public update(dt: number): void {
    for (const s of this.sparks) {
      if (s.life <= 0) continue;
      s.life -= dt;
      if (s.life <= 0) {
        s.mesh.visible = false;
        continue;
      }
      s.vel.y -= 17.5 * dt;
      s.mesh.position.addScaledVector(s.vel, dt);
      const ratio = s.life / s.maxLife;
      if (s.streak) {
        const ang = Math.atan2(s.vel.y, s.vel.x);
        s.mesh.rotation.set(0, 0, ang);
        s.mesh.scale.set(Math.max(0.15, ratio * s.baseScale * 2.4), Math.max(0.05, ratio * s.baseScale * 0.55), Math.max(0.05, ratio * s.baseScale * 0.55));
      } else {
        s.mesh.rotation.x += dt * 11;
        s.mesh.rotation.y += dt * 13;
        s.mesh.scale.setScalar(Math.max(0.05, ratio * s.baseScale));
      }
    }

    for (const r of this.rings) {
      if (r.life <= 0) continue;
      r.life -= dt;
      if (r.life <= 0) {
        r.mesh.visible = false;
        continue;
      }
      const p = 1 - r.life / r.maxLife;
      const eased = 1 - (1 - p) * (1 - p);
      r.mesh.scale.setScalar(0.45 + eased * r.maxScale);
      r.mat.opacity = (1 - p) * 0.88;
    }

    for (const f of this.flashes) {
      if (f.life <= 0) continue;
      f.life -= dt;
      if (f.life <= 0) {
        f.mesh.visible = false;
        continue;
      }
      const p = 1 - f.life / f.maxLife;
      f.mesh.scale.setScalar(0.55 + p * f.maxScale);
      f.mat.opacity = (1 - p) * 0.95;
    }

    for (const tr of this.trails) {
      if (tr.life <= 0) continue;
      tr.life -= dt;
      if (tr.life <= 0) {
        tr.mesh.visible = false;
        continue;
      }
      tr.mesh.position.addScaledVector(tr.vel, dt);
      tr.mesh.rotation.y += dt * 6;
      const ratio = tr.life / tr.maxLife;
      tr.mesh.scale.setScalar(Math.max(0.08, tr.startScale * (0.4 + ratio * 0.8)));
      tr.mat.opacity = ratio * 0.68;
    }
  }

  public clear(): void {
    for (const s of this.sparks) {
      s.life = 0;
      s.mesh.visible = false;
    }
    for (const r of this.rings) {
      r.life = 0;
      r.mesh.visible = false;
    }
    for (const f of this.flashes) {
      f.life = 0;
      f.mesh.visible = false;
    }
    for (const tr of this.trails) {
      tr.life = 0;
      tr.mesh.visible = false;
    }
  }
}
