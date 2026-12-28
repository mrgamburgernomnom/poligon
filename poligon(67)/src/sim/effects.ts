import * as THREE from 'three';
import { ProceduralTextureSet } from './textures';
import { ParticleQuality, SkidQuality } from './types';

interface Particle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  age: number;
  life: number;
  gravity: number;
  grow: number;
  baseOpacity: number;
  active: boolean;
  kind: 'smoke' | 'spark' | 'debris' | 'glass' | 'flame';
}

interface SkidTrackState {
  active: boolean;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  rx: number;
  ry: number;
  rz: number;
  vCoord: number;
  alpha: number;
  lastSegIdx: number;
}

const MAX_SKID_SEGMENTS = 2000;
const SKID_MAX_COUNTS: Record<SkidQuality, number> = {
  off: 0,
  short: 300,
  medium: 900,
  long: MAX_SKID_SEGMENTS,
};

export class CrashEffects {
  public readonly group = new THREE.Group();
  private readonly particles: Particle[] = [];

  // Single-draw-call continuous ground-normal-aligned tire skid ribbon ring buffer
  private readonly skidGeo: THREE.BufferGeometry;
  private readonly skidMat: THREE.MeshBasicMaterial;
  private readonly skidMesh: THREE.Mesh;
  private readonly skidPos: Float32Array;
  private readonly skidUv: Float32Array;
  private readonly skidColor: Float32Array;
  private readonly skidIdx: Uint32Array;
  private skidCursor = 0;
  private skidActiveCap = SKID_MAX_COUNTS.medium;
  private skidQuality: SkidQuality = 'medium';
  private skidOpacityScale = 0.55;
  private particleQuality: ParticleQuality = 'high';
  private readonly skidTracks = new Map<string, SkidTrackState>();

  private readonly disposables: Array<{ dispose: () => void }> = [];

  constructor(textures: ProceduralTextureSet) {
    // 1. Softer multi-lobe procedural smoke puff texture (looks like billowing cloud, not a dark dot!)
    const sCanvas = document.createElement('canvas');
    sCanvas.width = 128;
    sCanvas.height = 128;
    const sCtx = sCanvas.getContext('2d')!;
    const lobes = [
      { x: 64, y: 64, r: 48, a: 0.42 },
      { x: 48, y: 56, r: 34, a: 0.28 },
      { x: 82, y: 58, r: 32, a: 0.26 },
      { x: 58, y: 78, r: 34, a: 0.24 },
      { x: 76, y: 76, r: 30, a: 0.22 },
    ];
    for (const lb of lobes) {
      const g = sCtx.createRadialGradient(lb.x, lb.y, 2, lb.x, lb.y, lb.r);
      g.addColorStop(0, `rgba(242, 245, 248, ${lb.a})`);
      g.addColorStop(0.55, `rgba(222, 228, 235, ${lb.a * 0.45})`);
      g.addColorStop(1, 'rgba(200, 206, 214, 0)');
      sCtx.fillStyle = g;
      sCtx.fillRect(0, 0, 128, 128);
    }
    const smokeTex = new THREE.CanvasTexture(sCanvas);
    smokeTex.colorSpace = THREE.SRGBColorSpace;
    this.disposables.push(smokeTex);

    // 2. Pooled particle system (smoke, sparks, debris shards)
    const smokeGeo = new THREE.PlaneGeometry(1.15, 1.15);
    const sparkGeo = new THREE.BoxGeometry(0.04, 0.04, 0.28);
    const debrisGeo = new THREE.BoxGeometry(0.18, 0.08, 0.22);
    this.disposables.push(smokeGeo, sparkGeo, debrisGeo);

    for (let i = 0; i < 42; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: smokeTex,
        color: 0xe6eaee,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(smokeGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.particles.push({
        mesh,
        vel: new THREE.Vector3(),
        rotVel: new THREE.Vector3(),
        age: 0,
        life: 1.5,
        gravity: -0.65,
        grow: 1.85,
        baseOpacity: 0.36,
        active: false,
        kind: 'smoke',
      });
      this.disposables.push(mat);
    }

    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xffc857 });
    this.disposables.push(sparkMat);
    for (let i = 0; i < 48; i++) {
      const mesh = new THREE.Mesh(sparkGeo, sparkMat);
      mesh.visible = false;
      this.group.add(mesh);
      this.particles.push({
        mesh,
        vel: new THREE.Vector3(),
        rotVel: new THREE.Vector3(),
        age: 0,
        life: 0.45,
        gravity: 18,
        grow: 0,
        baseOpacity: 1,
        active: false,
        kind: 'spark',
      });
    }

    const debrisColors = [0x262b33, 0x4b5563, 0xc22b2b, 0xd98a2b, 0x9ca3af];
    for (let i = 0; i < 36; i++) {
      const mat = new THREE.MeshLambertMaterial({
        color: debrisColors[i % debrisColors.length],
      });
      const mesh = new THREE.Mesh(debrisGeo, mat);
      mesh.visible = false;
      mesh.castShadow = false;
      this.group.add(mesh);
      this.particles.push({
        mesh,
        vel: new THREE.Vector3(),
        rotVel: new THREE.Vector3(),
        age: 0,
        life: 3.5,
        gravity: 19,
        grow: 0,
        baseOpacity: 1,
        active: false,
        kind: 'debris',
      });
      this.disposables.push(mat);
    }

    // 2b. Glittering shattered windshield glass shards pool
    const glassGeo = new THREE.OctahedronGeometry(0.06, 0);
    glassGeo.scale(1.2, 0.22, 0.9);
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xdff4ff,
      metalness: 0.1,
      roughness: 0.08,
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
    });
    this.disposables.push(glassGeo, glassMat);
    for (let i = 0; i < 32; i++) {
      const mesh = new THREE.Mesh(glassGeo, glassMat);
      mesh.visible = false;
      this.group.add(mesh);
      this.particles.push({
        mesh,
        vel: new THREE.Vector3(),
        rotVel: new THREE.Vector3(),
        age: 0,
        life: 2.2,
        gravity: 19,
        grow: 0,
        baseOpacity: 0.85,
        active: false,
        kind: 'glass',
      });
    }

    // 2c. Additive exhaust backfire / Nitro jet flame pool
    const flameGeo = new THREE.ConeGeometry(0.11, 0.58, 7);
    flameGeo.rotateX(Math.PI / 2);
    this.disposables.push(flameGeo);
    for (let i = 0; i < 20; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xff8c24,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(flameGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.particles.push({
        mesh,
        vel: new THREE.Vector3(),
        rotVel: new THREE.Vector3(),
        age: 0,
        life: 0.16,
        gravity: -1.5,
        grow: 0,
        baseOpacity: 0.92,
        active: false,
        kind: 'flame',
      });
      this.disposables.push(mat);
    }

    // 3. Single continuous quad-ribbon BufferGeometry for seamless slope-hugging tire skid marks
    const vertCount = MAX_SKID_SEGMENTS * 4;
    this.skidPos = new Float32Array(vertCount * 3);
    this.skidUv = new Float32Array(vertCount * 2);
    this.skidColor = new Float32Array(vertCount * 4);
    this.skidIdx = new Uint32Array(MAX_SKID_SEGMENTS * 6);

    for (let s = 0; s < MAX_SKID_SEGMENTS; s++) {
      const v0 = s * 4;
      const i0 = s * 6;
      this.skidIdx[i0] = v0;
      this.skidIdx[i0 + 1] = v0 + 1;
      this.skidIdx[i0 + 2] = v0 + 2;
      this.skidIdx[i0 + 3] = v0 + 2;
      this.skidIdx[i0 + 4] = v0 + 1;
      this.skidIdx[i0 + 5] = v0 + 3;
    }

    this.skidGeo = new THREE.BufferGeometry();
    this.skidGeo.setAttribute('position', new THREE.BufferAttribute(this.skidPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.skidGeo.setAttribute('uv', new THREE.BufferAttribute(this.skidUv, 2).setUsage(THREE.DynamicDrawUsage));
    this.skidGeo.setAttribute('color', new THREE.BufferAttribute(this.skidColor, 4).setUsage(THREE.DynamicDrawUsage));
    this.skidGeo.setIndex(new THREE.BufferAttribute(this.skidIdx, 1));

    this.skidMat = new THREE.MeshBasicMaterial({
      map: textures.skidMarkMap,
      vertexColors: true,
      transparent: true,
      opacity: this.skidOpacityScale,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      side: THREE.DoubleSide,
      fog: true,
    });

    this.skidMesh = new THREE.Mesh(this.skidGeo, this.skidMat);
    this.skidMesh.frustumCulled = false;
    this.skidMesh.renderOrder = 1;
    this.group.add(this.skidMesh);
    this.disposables.push(this.skidGeo, this.skidMat);
  }

  public setSkidSettings(quality: SkidQuality, opacity: number): void {
    this.skidOpacityScale = THREE.MathUtils.clamp(opacity, 0.05, 1.0);
    this.skidMat.opacity = this.skidOpacityScale;
    const prevQuality = this.skidQuality;
    this.skidQuality = quality;
    const nextCap = SKID_MAX_COUNTS[quality];
    this.skidMesh.visible = nextCap > 0;
    if (nextCap !== this.skidActiveCap) {
      // Zero out segments beyond the new active cap so they disappear immediately when lowered
      if (nextCap < this.skidActiveCap) {
        for (let s = nextCap; s < this.skidActiveCap; s++) {
          this.clearSkidSegment(s);
        }
        const posAttr = this.skidGeo.attributes.position as THREE.BufferAttribute;
        const colAttr = this.skidGeo.attributes.color as THREE.BufferAttribute;
        posAttr.clearUpdateRanges();
        posAttr.needsUpdate = true;
        colAttr.clearUpdateRanges();
        colAttr.needsUpdate = true;
        this.skidCursor = this.skidCursor % Math.max(1, nextCap);
      }
      this.skidActiveCap = nextCap;
      if (prevQuality === 'off' && nextCap > 0) {
        this.skidTracks.clear();
      }
    }
    if (quality === 'off') {
      this.skidTracks.clear();
    }
  }

  public setParticleQuality(quality: ParticleQuality): void {
    this.particleQuality = quality;
    if (quality === 'off') {
      for (const p of this.particles) {
        p.active = false;
        p.mesh.visible = false;
      }
    }
  }

  private clearSkidSegment(segIdx: number): void {
    const v0 = segIdx * 4;
    for (let k = 0; k < 4; k++) {
      this.skidPos[(v0 + k) * 3] = 0;
      this.skidPos[(v0 + k) * 3 + 1] = -9999;
      this.skidPos[(v0 + k) * 3 + 2] = 0;
      this.skidColor[(v0 + k) * 4 + 3] = 0;
    }
  }

  private getInactive(kind: Particle['kind']): Particle | null {
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (!p.active && p.kind === kind) return p;
    }
    return null;
  }

  public spawnSmoke(x: number, y: number, z: number, dark = false): void {
    if (this.particleQuality === 'off') return;
    if (this.particleQuality === 'low' && Math.random() < 0.55) return;
    const p = this.getInactive('smoke');
    if (!p) return;
    p.active = true;
    p.age = 0;
    p.life = 1.6 + Math.random() * 1.1;
    p.mesh.visible = true;
    p.mesh.position.set(x, y, z);
    p.mesh.scale.setScalar(0.55 + Math.random() * 0.4);
    const mat = p.mesh.material as THREE.MeshBasicMaterial;
    mat.color.setHex(dark ? 0x5c626a : 0xe4e8ec);
    p.baseOpacity = dark ? 0.46 : 0.34;
    mat.opacity = p.baseOpacity;
    p.vel.set((Math.random() - 0.5) * 1.1, 1.85 + Math.random() * 1.25, (Math.random() - 0.5) * 1.1);
  }

  public spawnImpactBurst(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    intensity: number,
    paintHex: number,
  ): void {
    if (this.particleQuality === 'off') return;
    const mult = this.particleQuality === 'low' ? 0.45 : 1.0;

    const sparkCount = Math.min(18, Math.floor((6 + intensity * 14) * mult));
    for (let i = 0; i < sparkCount; i++) {
      const p = this.getInactive('spark');
      if (!p) break;
      p.active = true;
      p.age = 0;
      p.life = 0.25 + Math.random() * 0.35;
      p.mesh.visible = true;
      p.mesh.position.set(x, y, z);
      const spd = 4 + Math.random() * (9 + intensity * 12);
      p.vel.set(
        nx * spd * 0.65 + (Math.random() - 0.5) * spd,
        Math.abs(ny) * spd * 0.4 + 2 + Math.random() * 6,
        nz * spd * 0.65 + (Math.random() - 0.5) * spd,
      );
      p.mesh.lookAt(x + p.vel.x, y + p.vel.y, z + p.vel.z);
    }

    const debrisCount = Math.min(10, Math.floor(intensity * 9 * mult));
    for (let i = 0; i < debrisCount; i++) {
      const p = this.getInactive('debris');
      if (!p) break;
      p.active = true;
      p.age = 0;
      p.life = 2.5 + Math.random() * 1.6;
      p.mesh.visible = true;
      p.mesh.position.set(x, y + 0.15, z);
      p.mesh.scale.set(0.6 + Math.random() * 0.9, 0.4 + Math.random() * 0.6, 0.6 + Math.random() * 1.1);
      const mat = p.mesh.material as THREE.MeshLambertMaterial;
      mat.color.setHex(i % 2 === 0 ? paintHex : 0x2a2f38);
      const spd = 3 + Math.random() * (6 + intensity * 10);
      p.vel.set(
        nx * spd * 0.5 + (Math.random() - 0.5) * spd,
        2.5 + Math.random() * (5 + intensity * 5),
        nz * spd * 0.5 + (Math.random() - 0.5) * spd,
      );
      p.rotVel.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
    }
  }

  /**
   * Continuous directional orange-white spark trail for scraping roofs, bare rims, or underside steel.
   */
  public spawnScrapeSpark(
    x: number,
    y: number,
    z: number,
    velX: number,
    velY: number,
    velZ: number,
  ): void {
    if (this.particleQuality === 'off') return;
    if (this.particleQuality === 'low' && Math.random() < 0.55) return;
    const p = this.getInactive('spark');
    if (!p) return;
    p.active = true;
    p.age = 0;
    p.life = 0.18 + Math.random() * 0.22;
    p.mesh.visible = true;
    p.mesh.position.set(x, y, z);
    p.vel.set(
      velX * -0.35 + (Math.random() - 0.5) * 3.8,
      1.2 + Math.random() * 3.2 + Math.max(0, velY * 0.15),
      velZ * -0.35 + (Math.random() - 0.5) * 3.8,
    );
    p.mesh.lookAt(x + p.vel.x, y + p.vel.y, z + p.vel.z);
  }

  /**
   * Burst of glittering translucent glass shards when the windshield cracks or shatters.
   */
  public spawnGlassBurst(
    x: number,
    y: number,
    z: number,
    velX: number,
    velY: number,
    velZ: number,
    intensity: number,
  ): void {
    if (this.particleQuality === 'off') return;
    const mult = this.particleQuality === 'low' ? 0.5 : 1.0;
    const count = Math.min(22, Math.floor((8 + intensity * 14) * mult));
    for (let i = 0; i < count; i++) {
      const p = this.getInactive('glass');
      if (!p) break;
      p.active = true;
      p.age = 0;
      p.life = 1.6 + Math.random() * 1.4;
      p.mesh.visible = true;
      p.mesh.position.set(
        x + (Math.random() - 0.5) * 0.7,
        y + (Math.random() - 0.5) * 0.25,
        z + (Math.random() - 0.5) * 0.35,
      );
      p.mesh.scale.setScalar(0.65 + Math.random() * 0.9);
      p.vel.set(
        velX * 0.45 + (Math.random() - 0.5) * 6.5,
        velY * 0.35 + 1.8 + Math.random() * 4.5,
        velZ * 0.45 + (Math.random() - 0.5) * 6.5,
      );
      p.rotVel.set((Math.random() - 0.5) * 20, (Math.random() - 0.5) * 20, (Math.random() - 0.5) * 20);
    }
  }

  /**
   * Bright additive exhaust backfire pop (orange) or Nitro boost jet flame (cyan-blue).
   */
  public spawnExhaustFlame(
    x: number,
    y: number,
    z: number,
    dirX: number,
    dirY: number,
    dirZ: number,
    isNitro: boolean,
  ): void {
    if (this.particleQuality === 'off') return;
    const p = this.getInactive('flame');
    if (!p) return;
    p.active = true;
    p.age = 0;
    p.life = isNitro ? 0.11 + Math.random() * 0.05 : 0.14 + Math.random() * 0.08;
    p.mesh.visible = true;
    p.mesh.position.set(x, y, z);
    const scale = isNitro ? 0.95 + Math.random() * 0.55 : 0.65 + Math.random() * 0.55;
    p.mesh.scale.set(scale * 0.85, scale * 0.85, scale * (isNitro ? 1.45 : 1.0));
    const mat = p.mesh.material as THREE.MeshBasicMaterial;
    mat.color.setHex(isNitro ? (Math.random() < 0.5 ? 0x38bdf8 : 0x7dd3fc) : Math.random() < 0.45 ? 0xffd166 : 0xff6b1a);
    p.baseOpacity = isNitro ? 0.88 : 0.92;
    mat.opacity = p.baseOpacity;
    const spd = isNitro ? 6 + Math.random() * 4 : 3.5 + Math.random() * 2.5;
    p.vel.set(dirX * spd, dirY * spd, dirZ * spd);
    p.mesh.lookAt(x + dirX, y + dirY, z + dirZ);
  }

  /**
   * Append a connected, ground-normal-aligned tire skid mark ribbon point for a given wheel track.
   * Connects smoothly to the wheel's previous ground contact so marks hug slopes and curves with zero gaps or stairs.
   */
  public recordSkidPoint(
    trackKey: string,
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    tireWidth: number,
    slipIntensity: number,
  ): void {
    if (this.skidActiveCap <= 0) return;

    const lift = 0.032;
    const px = x + nx * lift;
    const py = y + ny * lift;
    const pz = z + nz * lift;
    const targetAlpha = THREE.MathUtils.clamp((slipIntensity - 0.25) * 0.95, 0.15, 0.95);

    let st = this.skidTracks.get(trackKey);
    if (!st) {
      st = {
        active: false,
        x: px,
        y: py,
        z: pz,
        nx,
        ny,
        nz,
        rx: 1,
        ry: 0,
        rz: 0,
        vCoord: 0,
        alpha: 0,
        lastSegIdx: -1,
      };
      this.skidTracks.set(trackKey, st);
    }

    if (!st.active) {
      st.active = true;
      st.x = px;
      st.y = py;
      st.z = pz;
      st.nx = nx;
      st.ny = ny;
      st.nz = nz;
      st.alpha = 0; // feather start smoothly from transparent!
      st.vCoord = 0;
      st.lastSegIdx = -1;
      return;
    }

    const dx = px - st.x;
    const dy = py - st.y;
    const dz = pz - st.z;
    const dist = Math.hypot(dx, dy, dz);

    // Ignore micro-jitter until wheel actually rolls forward
    if (dist < 0.18) return;

    // Teleport or big jump gap — start a fresh stroke cleanly
    if (dist > 4.5) {
      st.x = px;
      st.y = py;
      st.z = pz;
      st.nx = nx;
      st.ny = ny;
      st.nz = nz;
      st.alpha = 0;
      st.vCoord = 0;
      st.lastSegIdx = -1;
      return;
    }

    // Tangent direction & perpendicular right vector lying flush on the sloped asphalt surface
    const dirX = dx / dist;
    const dirY = dy / dist;
    const dirZ = dz / dist;

    const avgNx = (st.nx + nx) * 0.5;
    const avgNy = (st.ny + ny) * 0.5;
    const avgNz = (st.nz + nz) * 0.5;

    // right = dir × normal
    let rX = dirY * avgNz - dirZ * avgNy;
    let rY = dirZ * avgNx - dirX * avgNz;
    let rZ = dirX * avgNy - dirY * avgNx;
    const rLen = Math.hypot(rX, rY, rZ);
    if (rLen < 0.0001) return;

    const halfW = THREE.MathUtils.clamp(tireWidth * 0.52, 0.1, 0.24);
    rX = (rX / rLen) * halfW;
    rY = (rY / rLen) * halfW;
    rZ = (rZ / rLen) * halfW;

    // On first segment of a stroke, match start perpendicular vector to current direction
    const pRx = st.lastSegIdx >= 0 ? st.rx : rX;
    const pRy = st.lastSegIdx >= 0 ? st.ry : rY;
    const pRz = st.lastSegIdx >= 0 ? st.rz : rZ;

    const segIdx = this.skidCursor;
    this.skidCursor = (this.skidCursor + 1) % this.skidActiveCap;
    const v0 = segIdx * 4;

    const nextV = st.vCoord + dist * 0.9;

    // Vertex 0: prev-left, 1: prev-right, 2: cur-left, 3: cur-right
    this.skidPos[v0 * 3] = st.x - pRx;
    this.skidPos[v0 * 3 + 1] = st.y - pRy;
    this.skidPos[v0 * 3 + 2] = st.z - pRz;

    this.skidPos[(v0 + 1) * 3] = st.x + pRx;
    this.skidPos[(v0 + 1) * 3 + 1] = st.y + pRy;
    this.skidPos[(v0 + 1) * 3 + 2] = st.z + pRz;

    this.skidPos[(v0 + 2) * 3] = px - rX;
    this.skidPos[(v0 + 2) * 3 + 1] = py - rY;
    this.skidPos[(v0 + 2) * 3 + 2] = pz - rZ;

    this.skidPos[(v0 + 3) * 3] = px + rX;
    this.skidPos[(v0 + 3) * 3 + 1] = py + rY;
    this.skidPos[(v0 + 3) * 3 + 2] = pz + rZ;

    this.skidUv[v0 * 2] = 0;
    this.skidUv[v0 * 2 + 1] = st.vCoord;
    this.skidUv[(v0 + 1) * 2] = 1;
    this.skidUv[(v0 + 1) * 2 + 1] = st.vCoord;
    this.skidUv[(v0 + 2) * 2] = 0;
    this.skidUv[(v0 + 2) * 2 + 1] = nextV;
    this.skidUv[(v0 + 3) * 2] = 1;
    this.skidUv[(v0 + 3) * 2 + 1] = nextV;

    // Dark burnt rubber color with smooth per-vertex alpha fade-in
    const r = 0.08;
    const g = 0.08;
    const b = 0.09;
    this.skidColor[v0 * 4] = r;
    this.skidColor[v0 * 4 + 1] = g;
    this.skidColor[v0 * 4 + 2] = b;
    this.skidColor[v0 * 4 + 3] = st.alpha;

    this.skidColor[(v0 + 1) * 4] = r;
    this.skidColor[(v0 + 1) * 4 + 1] = g;
    this.skidColor[(v0 + 1) * 4 + 2] = b;
    this.skidColor[(v0 + 1) * 4 + 3] = st.alpha;

    this.skidColor[(v0 + 2) * 4] = r;
    this.skidColor[(v0 + 2) * 4 + 1] = g;
    this.skidColor[(v0 + 2) * 4 + 2] = b;
    this.skidColor[(v0 + 2) * 4 + 3] = targetAlpha;

    this.skidColor[(v0 + 3) * 4] = r;
    this.skidColor[(v0 + 3) * 4 + 1] = g;
    this.skidColor[(v0 + 3) * 4 + 2] = b;
    this.skidColor[(v0 + 3) * 4 + 3] = targetAlpha;

    const posAttr = this.skidGeo.attributes.position as THREE.BufferAttribute;
    if (posAttr.updateRanges.length > 64) posAttr.clearUpdateRanges();
    else posAttr.addUpdateRange(v0 * 3, 12);
    posAttr.needsUpdate = true;

    const uvAttr = this.skidGeo.attributes.uv as THREE.BufferAttribute;
    if (uvAttr.updateRanges.length > 64) uvAttr.clearUpdateRanges();
    else uvAttr.addUpdateRange(v0 * 2, 8);
    uvAttr.needsUpdate = true;

    const colAttr = this.skidGeo.attributes.color as THREE.BufferAttribute;
    if (colAttr.updateRanges.length > 64) colAttr.clearUpdateRanges();
    else colAttr.addUpdateRange(v0 * 4, 16);
    colAttr.needsUpdate = true;

    st.x = px;
    st.y = py;
    st.z = pz;
    st.nx = nx;
    st.ny = ny;
    st.nz = nz;
    st.rx = rX;
    st.ry = rY;
    st.rz = rZ;
    st.vCoord = nextV;
    st.alpha = targetAlpha;
    st.lastSegIdx = segIdx;
  }

  /** Feather out the trailing end of a skid track when a wheel lifts off or regains grip. */
  public endSkidTrack(trackKey: string): void {
    const st = this.skidTracks.get(trackKey);
    if (!st || !st.active) return;
    if (st.lastSegIdx >= 0 && st.lastSegIdx < MAX_SKID_SEGMENTS) {
      const v0 = st.lastSegIdx * 4;
      this.skidColor[(v0 + 2) * 4 + 3] = 0;
      this.skidColor[(v0 + 3) * 4 + 3] = 0;
      const colAttr = this.skidGeo.attributes.color as THREE.BufferAttribute;
      if (colAttr.updateRanges.length > 64) colAttr.clearUpdateRanges();
      else colAttr.addUpdateRange((v0 + 2) * 4, 8);
      colAttr.needsUpdate = true;
    }
    st.active = false;
    st.lastSegIdx = -1;
  }

  public clearSkidMarks(): void {
    for (let s = 0; s < MAX_SKID_SEGMENTS; s++) {
      this.clearSkidSegment(s);
    }
    const posAttr = this.skidGeo.attributes.position as THREE.BufferAttribute;
    const colAttr = this.skidGeo.attributes.color as THREE.BufferAttribute;
    posAttr.clearUpdateRanges();
    posAttr.needsUpdate = true;
    colAttr.clearUpdateRanges();
    colAttr.needsUpdate = true;
    this.skidCursor = 0;
    this.skidTracks.clear();
  }

  public clear(): void {
    for (const p of this.particles) {
      p.active = false;
      p.mesh.visible = false;
    }
    this.clearSkidMarks();
  }

  public update(dt: number, groundHeightAt: (x: number, z: number) => number, cameraQuat?: THREE.Quaternion): void {
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }

      p.vel.y -= p.gravity * dt;
      p.mesh.position.addScaledVector(p.vel, dt);

      if (p.kind === 'smoke') {
        const t = p.age / p.life;
        if (cameraQuat) p.mesh.quaternion.copy(cameraQuat);
        p.mesh.scale.addScalar(p.grow * dt);
        p.vel.multiplyScalar(Math.pow(0.45, dt));
        (p.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * (1 - t) * p.baseOpacity;
      } else if (p.kind === 'spark') {
        const gy = groundHeightAt(p.mesh.position.x, p.mesh.position.z);
        if (p.mesh.position.y < gy + 0.04) {
          p.mesh.position.y = gy + 0.04;
          p.vel.y = Math.abs(p.vel.y) * 0.35;
          p.vel.x *= 0.65;
          p.vel.z *= 0.65;
        }
      } else if (p.kind === 'flame') {
        const t = p.age / p.life;
        p.mesh.scale.multiplyScalar(1 - t * 0.12);
        (p.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * p.baseOpacity;
      } else {
        p.mesh.rotation.x += p.rotVel.x * dt;
        p.mesh.rotation.y += p.rotVel.y * dt;
        p.mesh.rotation.z += p.rotVel.z * dt;
        const gy = groundHeightAt(p.mesh.position.x, p.mesh.position.z);
        const rMin = p.kind === 'glass' ? 0.03 : 0.08;
        if (p.mesh.position.y < gy + rMin) {
          p.mesh.position.y = gy + rMin;
          p.vel.y = -p.vel.y * (p.kind === 'glass' ? 0.46 : 0.32);
          p.vel.x *= p.kind === 'glass' ? 0.68 : 0.72;
          p.vel.z *= p.kind === 'glass' ? 0.68 : 0.72;
          p.rotVel.multiplyScalar(0.66);
        }
      }
    }
  }

  public dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}
