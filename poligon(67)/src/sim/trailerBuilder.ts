import * as THREE from 'three';
import { createRoundedBoxGeo, createTireLatheGeo, sculptRoundedBox } from './modelGeometry';
import { SoftBodyLattice, VertexSkinBinding } from './softBody';
import { ProceduralTextureSet } from './textures';
import { PaintFinish, VehicleSpec } from './types';

export const TRAILER_LENGTH = 7.4;
export const TRAILER_WIDTH = 2.38;
export const TRAILER_BOX_HEIGHT = 2.34;
export const TRAILER_BOX_BOTTOM_Y = -0.32; // relative to trailer frame center
export const TRAILER_WHEEL_RADIUS = 0.49;
export const TRAILER_WHEEL_WIDTH = 0.27;
export const TRAILER_TRACK_HALF = 0.88;
export const TRAILER_KINGPIN_LOCAL = new THREE.Vector3(0, -0.38, 2.94);
export const TRACTOR_HITCH_LOCAL = new THREE.Vector3(0, 0.66, -1.96);
export const TRAILER_BOGIE_Z = [-2.02, -3.08] as const;

export const TRAILER_SPEC: VehicleSpec = {
  id: 'truck',
  name: 'Полуприцеп 7.4 м',
  subtitle: 'Изотермический полуприцеп',
  mass: 5600,
  maxSpeedKmh: 124,
  length: TRAILER_LENGTH,
  width: TRAILER_WIDTH,
  height: TRAILER_BOX_HEIGHT,
  wheelRadius: TRAILER_WHEEL_RADIUS,
  wheelWidth: TRAILER_WHEEL_WIDTH,
  wheelBaseHalf: 2.55,
  trackHalf: TRAILER_TRACK_HALF,
  restLength: 0.26,
  springStiffness: 145000,
  dampingCompression: 14500,
  dampingRebound: 17500,
  antiRollStiffness: 38000,
  engineTorque: 0,
  maxRpm: 0,
  redlineRpm: 0,
  idleRpm: 0,
  gearRatios: [1, 1],
  finalDrive: 1,
  driveType: 'RWD',
  maxSteerAngle: 0,
  brakeForce: 24000,
  handbrakeForce: 24000,
  lateralGrip: 1.12,
  dragCoeff: 0.78,
  downforce: 0.2,
  bodyClearance: 0.16,
  cabinStartZ: -TRAILER_LENGTH * 0.5,
  cabinEndZ: TRAILER_LENGTH * 0.5,
  roofStartZ: -TRAILER_LENGTH * 0.5,
  roofEndZ: TRAILER_LENGTH * 0.5,
  cabinHeight: TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT,
  beltHeight: 0.85,
  hoodHeight: TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT,
  trunkHeight: TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT,
  softness: 0.82,
  defaultPaint: 'crimson',
  isTrailer: true,
};

interface TrailerDeformableRecord {
  mesh: THREE.Mesh;
  basePositions: Float32Array;
  binding: VertexSkinBinding;
  hasVertexColors: boolean;
}

export interface SemiTrailerMesh {
  root: THREE.Group;
  wheelSpinGroups: THREE.Group[];
  wheelPivots: THREE.Group[];
  contactShadow: THREE.Mesh;
  syncDeformation: (lattice: SoftBodyLattice, recomputeNormals?: boolean) => void;
  setPaint: (paint: PaintFinish) => void;
  dispose: () => void;
}

function ensureWhiteColors(geo: THREE.BufferGeometry): void {
  if (geo.attributes.color) return;
  const count = geo.attributes.position.count;
  const colors = new Float32Array(count * 3);
  colors.fill(1);
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

export function buildSemiTrailerMesh(
  textures: ProceduralTextureSet,
  lattice: SoftBodyLattice,
  tractorPaint?: PaintFinish,
): SemiTrailerMesh {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const wheelSpinGroups: THREE.Group[] = [];
  const wheelPivots: THREE.Group[] = [];
  const deformables: TrailerDeformableRecord[] = [];
  const disposables: Array<{ dispose: () => void }> = [];

  const bodyWhiteMat = new THREE.MeshPhysicalMaterial({
    color: 0xe6ebf2,
    vertexColors: true,
    metalness: 0.26,
    roughness: 0.34,
    clearcoat: 0.48,
    clearcoatRoughness: 0.16,
  });
  const roofAluMat = new THREE.MeshStandardMaterial({
    color: 0xd4dbe4,
    vertexColors: true,
    metalness: 0.72,
    roughness: 0.3,
  });
  const stripeMat = new THREE.MeshPhysicalMaterial({
    color: tractorPaint ? tractorPaint.hex : 0xb91c1c,
    vertexColors: true,
    metalness: tractorPaint ? tractorPaint.metalness : 0.45,
    roughness: tractorPaint ? tractorPaint.roughness : 0.3,
    clearcoat: tractorPaint ? tractorPaint.clearcoat : 0.7,
  });
  const chassisMat = new THREE.MeshStandardMaterial({ color: 0x16191f, roughness: 0.78, metalness: 0.65 });
  const darkTrimMat = new THREE.MeshStandardMaterial({ color: 0x1d2229, roughness: 0.74, metalness: 0.24 });
  const aluMat = new THREE.MeshStandardMaterial({
    color: 0xbac3cf,
    vertexColors: true,
    roughness: 0.28,
    metalness: 0.88,
  });
  const chromeMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.14, metalness: 0.94 });
  const amberMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0xd97706,
    emissiveIntensity: 0.95,
    roughness: 0.25,
  });
  const redLightMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0xdc2626,
    emissiveIntensity: 1.0,
    roughness: 0.22,
  });
  const dotRedMat = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    emissive: 0x7f1d1d,
    emissiveIntensity: 0.25,
    roughness: 0.28,
    metalness: 0.2,
  });
  const dotWhiteMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    emissive: 0x94a3b8,
    emissiveIntensity: 0.2,
    roughness: 0.28,
    metalness: 0.2,
  });
  const reeferGreenMat = new THREE.MeshStandardMaterial({
    color: 0x22c55e,
    emissive: 0x16a34a,
    emissiveIntensity: 1.2,
    roughness: 0.2,
  });
  const rubberMat = new THREE.MeshStandardMaterial({
    map: textures.tireTreadMap,
    roughness: 0.9,
    metalness: 0.04,
  });
  const plateMat = new THREE.MeshStandardMaterial({
    map: textures.plateMap,
    roughness: 0.5,
    metalness: 0.08,
  });

  disposables.push(
    bodyWhiteMat,
    roofAluMat,
    stripeMat,
    chassisMat,
    darkTrimMat,
    aluMat,
    chromeMat,
    amberMat,
    redLightMat,
    dotRedMat,
    dotWhiteMat,
    reeferGreenMat,
    rubberMat,
    plateMat,
  );

  const registerDeformable = (mesh: THREE.Mesh, hasVertexColors = false) => {
    if (hasVertexColors) {
      ensureWhiteColors(mesh.geometry);
    }
    const posAttr = mesh.geometry.attributes.position as THREE.BufferAttribute;
    const basePositions = new Float32Array(posAttr.array as Float32Array);
    const binding = lattice.bindVertices(basePositions, 6);
    deformables.push({ mesh, basePositions, binding, hasVertexColors });
  };

  const boxCenterY = TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT * 0.5;
  const hw = TRAILER_WIDTH * 0.5;
  const hl = TRAILER_LENGTH * 0.5;

  const addBox = (
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
    castShadow = false,
    segX = 1,
    segY = 1,
    segZ = 1,
    useVertColor = false,
  ) => {
    const g = new THREE.BoxGeometry(w, h, d, segX, segY, segZ);
    g.translate(x, y, z);
    const m = new THREE.Mesh(g, mat);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    bodyGroup.add(m);
    disposables.push(g);
    registerDeformable(m, useVertColor);
    return m;
  };

  // Main subdivided insulated reefer cargo van box with subtly beveled aerodynamic corners + aluminum roof sheet
  const vanBoxGeo = sculptRoundedBox(
    new THREE.BoxGeometry(TRAILER_WIDTH, TRAILER_BOX_HEIGHT, TRAILER_LENGTH, 12, 8, 24),
    TRAILER_WIDTH, TRAILER_BOX_HEIGHT, TRAILER_LENGTH,
    { rx: 0.065, ry: 0.065, rz: 0.055 },
  );
  vanBoxGeo.translate(0, boxCenterY, 0);
  const vanBoxMesh = new THREE.Mesh(vanBoxGeo, bodyWhiteMat);
  vanBoxMesh.castShadow = true;
  vanBoxMesh.receiveShadow = true;
  bodyGroup.add(vanBoxMesh);
  disposables.push(vanBoxGeo);
  registerDeformable(vanBoxMesh, true);
  addBox(
    TRAILER_WIDTH - 0.14,
    0.025,
    TRAILER_LENGTH - 0.14,
    0,
    TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT + 0.008,
    0,
    roofAluMat,
    false,
    8,
    1,
    24,
    true,
  );

  // Polished aluminum upper/lower corner rails, nose corner posts & stainless side ribs
  addBox(TRAILER_WIDTH + 0.045, 0.095, TRAILER_LENGTH + 0.03, 0, TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT - 0.04, 0, aluMat, false, 2, 1, 24, true);
  addBox(TRAILER_WIDTH + 0.045, 0.12, TRAILER_LENGTH + 0.03, 0, TRAILER_BOX_BOTTOM_Y + 0.06, 0, aluMat, false, 2, 1, 24, true);
  addBox(TRAILER_WIDTH + 0.04, 0.09, 0.12, 0, TRAILER_BOX_BOTTOM_Y + 0.055, hl - 0.04, aluMat, false, 6, 1, 1, true);

  for (const sx of [-1, 1]) {
    // Beveled extruded aluminum corner posts (front & rear)
    addBox(0.09, TRAILER_BOX_HEIGHT + 0.02, 0.09, sx * (hw - 0.02), boxCenterY, hl - 0.02, aluMat, false, 1, 6, 1, true);
    addBox(0.09, TRAILER_BOX_HEIGHT + 0.02, 0.09, sx * (hw - 0.02), boxCenterY, -hl + 0.02, aluMat, false, 1, 6, 1, true);

    // Dual fleet livery stripe along trailer flanks (subdivided along Z so stripes bend flush with side walls!)
    addBox(0.022, 0.24, TRAILER_LENGTH - 0.22, sx * (hw + 0.008), boxCenterY - 0.14, 0, stripeMat, false, 1, 1, 24, true);
    addBox(0.022, 0.06, TRAILER_LENGTH - 0.22, sx * (hw + 0.008), boxCenterY - 0.32, 0, darkTrimMat, false, 1, 1, 24);
    addBox(0.022, 0.045, TRAILER_LENGTH - 0.22, sx * (hw + 0.008), boxCenterY + 0.03, 0, stripeMat, false, 1, 1, 24, true);

    // Vertical corrugated structural wall ribs
    for (let rz = -hl + 0.44; rz <= hl - 0.44; rz += 0.56) {
      addBox(0.018, TRAILER_BOX_HEIGHT - 0.24, 0.042, sx * (hw + 0.004), boxCenterY, rz, bodyWhiteMat, false, 1, 4, 1, true);
    }

    // Alternating red/white DOT reflective conspicuity tape segments along bottom rub rail
    let segIdx = 0;
    for (let tz = -hl + 0.38; tz <= hl - 0.38; tz += 0.46) {
      addBox(
        0.02,
        0.048,
        0.38,
        sx * (hw + 0.022),
        TRAILER_BOX_BOTTOM_Y + 0.06,
        tz,
        segIdx % 2 === 0 ? dotRedMat : dotWhiteMat,
      );
      segIdx++;
    }

    // Top & bottom amber/red side marker lights
    for (const mz of [-hl + 0.48, -0.35, hl - 0.48]) {
      addBox(0.03, 0.045, 0.11, sx * (hw + 0.022), TRAILER_BOX_BOTTOM_Y + 0.14, mz, amberMat);
    }
    addBox(0.032, 0.045, 0.1, sx * (hw + 0.022), TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT - 0.04, hl - 0.22, amberMat);
    addBox(0.032, 0.045, 0.1, sx * (hw + 0.022), TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT - 0.04, -hl + 0.22, redLightMat);

    // Aerodynamic lower side fairing skirts with mounting struts
    addBox(0.045, 0.46, 2.72, sx * (hw - 0.05), TRAILER_BOX_BOTTOM_Y - 0.25, -0.18, bodyWhiteMat, true, 1, 2, 10, true);
    addBox(0.05, 0.06, 2.72, sx * (hw - 0.05), TRAILER_BOX_BOTTOM_Y - 0.48, -0.18, darkTrimMat, false, 1, 1, 10);
  }

  // Detailed rounded front Thermo-King refrigeration unit & gladhand air/electrical receptacle box
  const reeferGeo = sculptRoundedBox(
    new THREE.BoxGeometry(1.24, 1.04, 0.38, 6, 6, 4),
    1.24, 1.04, 0.38,
    { rx: 0.075, ry: 0.07, rz: 0.06, frontTaperX: 0.08, frontTaperY: 0.08 },
  );
  reeferGeo.translate(0, TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT - 0.6, hl + 0.17);
  const reeferMesh = new THREE.Mesh(reeferGeo, bodyWhiteMat);
  reeferMesh.castShadow = true;
  bodyGroup.add(reeferMesh);
  disposables.push(reeferGeo);
  registerDeformable(reeferMesh, true);
  const reeferCapGeo = createRoundedBoxGeo(1.22, 0.22, 0.36, 0.055, 6, 3, 3);
  reeferCapGeo.translate(0, TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT - 0.18, hl + 0.16);
  const reeferCap = new THREE.Mesh(reeferCapGeo, aluMat);
  bodyGroup.add(reeferCap);
  disposables.push(reeferCapGeo);
  registerDeformable(reeferCap, true);
  addBox(1.0, 0.54, 0.05, 0, TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT - 0.64, hl + 0.355, darkTrimMat, false, 3, 2, 1);
  for (let gx = -0.38; gx <= 0.38; gx += 0.19) {
    addBox(0.025, 0.54, 0.075, gx, TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT - 0.64, hl + 0.365, aluMat, false, 1, 2, 1, true);
  }
  addBox(0.06, 0.06, 0.04, -0.52, TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT - 0.96, hl + 0.37, reeferGreenMat);
  // Front gladhand air connectors & 7-way electrical socket at nose lower wall
  addBox(0.46, 0.18, 0.1, 0, TRAILER_BOX_BOTTOM_Y + 0.34, hl + 0.04, darkTrimMat);
  addBox(0.06, 0.06, 0.08, 0.12, TRAILER_BOX_BOTTOM_Y + 0.34, hl + 0.09, dotRedMat);
  addBox(0.06, 0.06, 0.08, -0.12, TRAILER_BOX_BOTTOM_Y + 0.34, hl + 0.09, amberMat);

  // Underbody twin steel I-beam rails + transverse floor crossmembers
  for (const sx of [-0.52, 0.52]) {
    addBox(0.12, 0.18, TRAILER_LENGTH - 0.36, sx, TRAILER_BOX_BOTTOM_Y - 0.09, -0.08, chassisMat, false, 1, 1, 20);
    // Landing gear legs, diagonal cross-braces & wide sand shoes
    addBox(0.12, 0.56, 0.12, sx * 1.18, TRAILER_BOX_BOTTOM_Y - 0.36, 1.56, chassisMat, true, 1, 3, 1);
    addBox(0.24, 0.06, 0.26, sx * 1.18, TRAILER_BOX_BOTTOM_Y - 0.64, 1.56, chassisMat);
    addBox(0.05, 0.42, 0.05, sx * 1.18, TRAILER_BOX_BOTTOM_Y - 0.34, 1.24, darkTrimMat, false, 1, 2, 1);
  }
  addBox(1.18, 0.05, 0.05, 0, TRAILER_BOX_BOTTOM_Y - 0.4, 1.56, chassisMat, false, 4, 1, 1);
  // Landing gear hand crank on driver side (+X)
  addBox(0.08, 0.04, 0.24, 0.74, TRAILER_BOX_BOTTOM_Y - 0.34, 1.56, chromeMat);
  for (let cz = -hl + 0.55; cz <= hl - 0.55; cz += 0.68) {
    addBox(TRAILER_WIDTH - 0.28, 0.075, 0.065, 0, TRAILER_BOX_BOTTOM_Y - 0.04, cz, chassisMat, false, 6, 1, 1);
  }
  // Sliding tandem subframe rails & air suspension bellows
  for (const sx of [-0.52, 0.52]) {
    addBox(0.14, 0.14, 2.35, sx, TRAILER_BOX_BOTTOM_Y - 0.24, -2.55, darkTrimMat, false, 1, 1, 8);
  }

  // Kingpin apron plate & hardened steel kingpin engaging the fifth wheel
  addBox(1.82, 0.065, 1.18, 0, TRAILER_BOX_BOTTOM_Y - 0.04, TRAILER_KINGPIN_LOCAL.z, chassisMat, false, 6, 1, 4);
  const pinGeo = new THREE.CylinderGeometry(0.07, 0.07, 0.18, 12);
  pinGeo.translate(TRAILER_KINGPIN_LOCAL.x, TRAILER_KINGPIN_LOCAL.y - 0.02, TRAILER_KINGPIN_LOCAL.z);
  const pinMesh = new THREE.Mesh(pinGeo, chromeMat);
  bodyGroup.add(pinMesh);
  disposables.push(pinGeo);
  registerDeformable(pinMesh, false);

  // Rear stainless door frame, twin cam lock bars, 3-lamp ICC bar, tail/brake pods & DOT underride bumper
  addBox(0.032, TRAILER_BOX_HEIGHT - 0.18, 0.04, 0, boxCenterY, -hl - 0.01, darkTrimMat, false, 1, 6, 1);
  addBox(TRAILER_WIDTH - 0.16, 0.05, 0.05, 0, TRAILER_BOX_BOTTOM_Y + 0.06, -hl - 0.015, aluMat, false, 6, 1, 1, true);
  for (const sx of [-1, 1]) {
    addBox(0.038, TRAILER_BOX_HEIGHT - 0.26, 0.042, sx * 0.34, boxCenterY, -hl - 0.022, chromeMat, false, 1, 6, 1);
    addBox(0.038, TRAILER_BOX_HEIGHT - 0.26, 0.042, sx * 0.78, boxCenterY, -hl - 0.022, chromeMat, false, 1, 6, 1);
    // Door cam latches & hinges
    addBox(0.08, 0.045, 0.05, sx * 0.44, TRAILER_BOX_BOTTOM_Y + 0.28, -hl - 0.03, chromeMat);
    addBox(0.08, 0.045, 0.05, sx * 0.88, TRAILER_BOX_BOTTOM_Y + 0.28, -hl - 0.03, chromeMat);
    // Rear tail/brake clusters & upper red corner marker lights
    addBox(0.36, 0.11, 0.045, sx * 0.78, TRAILER_BOX_BOTTOM_Y - 0.11, -hl + 0.04, redLightMat);
    addBox(0.14, 0.065, 0.045, sx * (hw - 0.14), TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT - 0.05, -hl - 0.01, redLightMat);
    // Heavy mudflaps behind rear tandem axle with chrome bottom weights
    addBox(0.64, 0.56, 0.032, sx * TRAILER_TRACK_HALF, TRAILER_BOX_BOTTOM_Y - 0.54, -hl + 0.14, darkTrimMat, false, 2, 2, 1);
    addBox(0.64, 0.06, 0.036, sx * TRAILER_TRACK_HALF, TRAILER_BOX_BOTTOM_Y - 0.80, -hl + 0.14, chromeMat, false, 2, 1, 1);
  }
  // 3 center red ICC top header lights
  for (const icx of [-0.18, 0, 0.18]) {
    addBox(0.09, 0.045, 0.04, icx, TRAILER_BOX_BOTTOM_Y + TRAILER_BOX_HEIGHT - 0.04, -hl - 0.012, redLightMat);
  }
  addBox(0.36, 0.16, 0.03, 0, TRAILER_BOX_BOTTOM_Y - 0.11, -hl + 0.04, plateMat);
  // DOT underride bumper guard with red/white reflective tape
  addBox(TRAILER_WIDTH * 0.96, 0.13, 0.12, 0, TRAILER_BOX_BOTTOM_Y - 0.58, -hl + 0.04, aluMat, true, 6, 1, 1, true);
  let rearTapeIdx = 0;
  for (let rx = -1.0; rx <= 1.0; rx += 0.25) {
    addBox(
      0.22,
      0.06,
      0.02,
      rx,
      TRAILER_BOX_BOTTOM_Y - 0.58,
      -hl - 0.022,
      rearTapeIdx % 2 === 0 ? dotRedMat : dotWhiteMat,
    );
    rearTapeIdx++;
  }
  for (const sx of [-0.62, 0.62]) {
    addBox(0.11, 0.46, 0.11, sx, TRAILER_BOX_BOTTOM_Y - 0.34, -hl + 0.04, chassisMat, false, 1, 2, 1);
  }

  // 4 Dual-Wheel Tandem Bogie Hubs (2 axles × left/right × inner+outer dual tires = 8 tires!)
  const rimR = TRAILER_WHEEL_RADIUS * 0.54;
  const tireGeo = createTireLatheGeo(TRAILER_WHEEL_RADIUS, rimR * 0.96, TRAILER_WHEEL_WIDTH, 24);
  const rimGeo = new THREE.CylinderGeometry(rimR, rimR, TRAILER_WHEEL_WIDTH * 0.96, 18);
  rimGeo.rotateZ(Math.PI / 2);
  const drumGeo = new THREE.CylinderGeometry(rimR * 0.78, rimR * 0.78, TRAILER_WHEEL_WIDTH * 0.6, 16);
  drumGeo.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(rimR * 0.4, rimR * 0.46, TRAILER_WHEEL_WIDTH * 1.1, 14);
  hubGeo.rotateZ(Math.PI / 2);
  const lugGeo = new THREE.CylinderGeometry(0.015, 0.015, 0.04, 6);
  lugGeo.rotateZ(Math.PI / 2);
  const axleTubeGeo = new THREE.CylinderGeometry(0.072, 0.072, TRAILER_TRACK_HALF * 2, 10);
  axleTubeGeo.rotateZ(Math.PI / 2);
  disposables.push(tireGeo, rimGeo, drumGeo, hubGeo, lugGeo, axleTubeGeo);

  const dualSpacing = TRAILER_WHEEL_WIDTH * 1.08;
  for (let a = 0; a < TRAILER_BOGIE_Z.length; a++) {
    const az = TRAILER_BOGIE_Z[a];
    const axleGeo = axleTubeGeo.clone();
    axleGeo.translate(0, -0.94, az);
    const axleMesh = new THREE.Mesh(axleGeo, chassisMat);
    bodyGroup.add(axleMesh);
    disposables.push(axleGeo);
    registerDeformable(axleMesh, false);

    for (let s = 0; s < 2; s++) {
      const outSign = s === 0 ? 1 : -1;
      const pivot = new THREE.Group();
      pivot.position.set(outSign * TRAILER_TRACK_HALF, -0.94, az);

      const spinGroup = new THREE.Group();

      // Outer & inner dual tires on one bogie hub
      for (let d = 0; d < 2; d++) {
        const dx = d === 0 ? outSign * (dualSpacing * 0.52) : -outSign * (dualSpacing * 0.52);
        const tire = new THREE.Mesh(tireGeo, rubberMat);
        tire.castShadow = true;
        tire.receiveShadow = true;
        tire.position.x = dx;
        const rim = new THREE.Mesh(rimGeo, aluMat);
        rim.position.x = dx;
        spinGroup.add(tire, rim);
      }

      const drum = new THREE.Mesh(drumGeo, chassisMat);
      drum.position.x = -outSign * (dualSpacing * 0.8);
      const hub = new THREE.Mesh(hubGeo, chromeMat);
      hub.position.x = outSign * (dualSpacing * 0.52);
      spinGroup.add(drum, hub);

      for (let ln = 0; ln < 8; ln++) {
        const la = (ln / 8) * Math.PI * 2;
        const lug = new THREE.Mesh(lugGeo, chromeMat);
        lug.position.set(
          outSign * (dualSpacing * 0.52 + TRAILER_WHEEL_WIDTH * 0.49),
          Math.cos(la) * rimR * 0.62,
          Math.sin(la) * rimR * 0.62,
        );
        spinGroup.add(lug);
      }

      pivot.add(spinGroup);
      root.add(pivot);
      wheelPivots.push(pivot);
      wheelSpinGroups.push(spinGroup);
    }
  }

  // Soft contact shadow directly underneath the trailer body
  const shadowGeo = new THREE.PlaneGeometry(TRAILER_WIDTH * 1.4, TRAILER_LENGTH * 1.12);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadowMap,
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5,
  });
  const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
  disposables.push(shadowGeo, shadowMat);

  bodyGroup.traverse((obj) => {
    if (obj === bodyGroup) return;
    obj.updateMatrix();
    obj.matrixAutoUpdate = false;
  });

  const syncDeformation = (lat: SoftBodyLattice, recomputeNormals = true) => {
    const nodes = lat.nodes;
    for (let r = 0; r < deformables.length; r++) {
      const rec = deformables[r];
      const posAttr = rec.mesh.geometry.attributes.position as THREE.BufferAttribute;
      const colAttr = rec.hasVertexColors
        ? (rec.mesh.geometry.attributes.color as THREE.BufferAttribute)
        : null;
      const arr = posAttr.array as Float32Array;
      const base = rec.basePositions;
      const { k, indices, weights } = rec.binding;
      const vCount = arr.length / 3;

      for (let v = 0; v < vCount; v++) {
        let dx = 0;
        let dy = 0;
        let dz = 0;
        let strain = 0;
        const bk = v * k;
        for (let j = 0; j < k; j++) {
          const w = weights[bk + j];
          if (w < 0.001) continue;
          const n = nodes[indices[bk + j]];
          dx += (n.pos.x - n.rest.x) * w;
          dy += (n.pos.y - n.rest.y) * w;
          dz += (n.pos.z - n.rest.z) * w;
          if (n.strain * w > strain) strain = n.strain * w;
        }
        strain = Math.min(1, strain * 2.2);

        const o = v * 3;
        const bx = base[o];
        const by = base[o + 1];
        const bz = base[o + 2];
        let extra = 0;
        if (strain > 0.22 && rec.hasVertexColors) {
          extra = Math.sin(bz * 15 + by * 11 + bx * 9) * strain * 0.018;
        }

        arr[o] = bx + dx + (Math.abs(bx) > 1.05 ? extra : 0);
        arr[o + 1] = by + dy + (by > 1.85 ? extra : 0);
        arr[o + 2] = bz + dz;

        if (colAttr) {
          const shade = 1.0 - strain * 0.24;
          colAttr.setXYZ(v, shade, shade * (1 - strain * 0.04), shade * (1 - strain * 0.06));
        }
      }

      posAttr.needsUpdate = true;
      if (colAttr) colAttr.needsUpdate = true;
      if (recomputeNormals) {
        rec.mesh.geometry.computeVertexNormals();
      }
    }
  };

  return {
    root,
    wheelSpinGroups,
    wheelPivots,
    contactShadow,
    syncDeformation,
    setPaint: (paint: PaintFinish) => {
      stripeMat.color.setHex(paint.hex);
      stripeMat.metalness = paint.metalness;
      stripeMat.roughness = paint.roughness;
      stripeMat.clearcoat = paint.clearcoat;
    },
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
