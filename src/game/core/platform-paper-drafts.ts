import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  SRGBColorSpace,
  Vector3,
} from 'three';
import type { Object3D } from 'three';
import { DRAFT_PAPER_AXIS_DOWN, DRAFT_PAPER_COLUMNS, DRAFT_PAPER_PI, DRAFT_PAPER_ROWS, DRAFT_PAPER_TAU, DRAFT_PAPER_VERTEX_COUNT, clampDraftPaperValue, createDraftPaperRandom, draftPaperScratchA, draftPaperScratchB, draftPaperScratchC, draftPaperScratchD, draftPaperScratchE, draftPaperScratchEuler, draftPaperScratchF, draftPaperScratchG, draftPaperScratchH, draftPaperScratchRotation, seedDraftPaperSpots } from './platform-draft-paper-seed';
import { loadPackedTexture } from './packed-texture-loader-weapon-geometry';
import { DebrisPressureField } from './skeleton-rest-train-wake-kick';

/** Ray query against the station: (origin, direction, maxDistance) -> hit or nothing. */
type PaperTraceFn = (origin: any, direction: any, maxDistance: number) => any;

/** Attributes shared by every loose sheet: front faces first, back faces `n` vertices later. */
interface PaperSheetBuffers {
  p: BufferAttribute;
  normals: BufferAttribute;
  n: number;
}

/** Builds the single dynamic mesh that holds every loose ticket and leaflet (two-sided grid per sheet). */
export function buildLoosePaperMesh(parent: Object3D, sheets: any[]): PaperSheetBuffers {
  const vertexCount = sheets.length * DRAFT_PAPER_VERTEX_COUNT;
  const makeAttribute = (itemSize: number) =>
    new BufferAttribute(new Float32Array(2 * vertexCount * itemSize), itemSize);
  const positions = makeAttribute(3);
  const normals = makeAttribute(3);
  const uvs = makeAttribute(2);
  const colors = makeAttribute(3);
  const indices: number[] = [];
  const random = createDraftPaperRandom(7361);
  for (const sheet of sheets) {
    const { tile, w: width, h: height } = sheet;
    const shade = 0.41 + random() * 0.265;
    const dogEarCorner = (random() * 4) | 0;
    const skew = random() * 0.7 - 0.35;
    for (let row = 0; row < DRAFT_PAPER_ROWS; row++)
      for (let column = 0; column < DRAFT_PAPER_COLUMNS; column++) {
        const vertex = sheet.start + row * DRAFT_PAPER_COLUMNS + column;
        const u = column / (DRAFT_PAPER_COLUMNS - 1);
        const v = row / (DRAFT_PAPER_ROWS - 1);
        const across = u * 2 - 1;
        const along = v * 2 - 1;
        const dogEared = u + v * 2 === dogEarCorner && across * along !== 0 && Math.abs(along) === 1;
        const grain = 0.9 + random() * 0.1;
        const tone = shade * grain * (dogEared ? 0.68 : 1);
        colors.setXYZ(vertex, tone, tone * 0.937, tone * 0.813);
        colors.setXYZ(vertex + vertexCount, tone * 0.81, tone * 0.76, tone * 0.64);
        uvs.setXY(
          vertex,
          ((tile % 3) * 170 + 8.5 + 153 * u) / 512,
          (Math.floor(tile / 3) * 256 + 8.5 + 239 * v) / 512,
        );
        const backTile = tile === 4 ? 1 : tile;
        const backInset = tile < 4 ? 0.31 : 0;
        uvs.setXY(
          vertex + vertexCount,
          ((backTile % 3) * 170 + 8.5 + 153 * (1 - u)) / 512,
          (Math.floor(backTile / 3) * 256 + 8.5 + 239 * (backInset + v * (1 - backInset))) / 512,
        );
        sheet.nodes.push({
          x: across * width * (dogEared ? 0.435 : 0.5) + (random() - 0.5) * width * 0.023,
          z: along * height * (dogEared ? 0.428 : 0.5) + (random() - 0.5) * height * 0.015,
          curl:
            height *
            (0.008 * Math.abs(across - skew * along) +
              Math.pow(along, 4) * (dogEared ? 0.077 : 0.008 + random() * 0.027)),
          wave: (across * along + along * along * 0.6) * height * (sheet.stub ? 0.019 : 0.054),
          ground: 0,
        });
        normals.setXYZ(vertex, 0, 1, 0);
        normals.setXYZ(vertex + vertexCount, 0, -1, 0);
        if (column && row)
          indices.push(
            vertex - DRAFT_PAPER_COLUMNS - 1,
            vertex - 1,
            vertex,
            vertex,
            vertex - DRAFT_PAPER_COLUMNS,
            vertex - DRAFT_PAPER_COLUMNS - 1,
          );
      }
  }
  for (let i = 0, frontCount = indices.length; i < frontCount; i += 3)
    indices.push(indices[i] + vertexCount, indices[i + 2] + vertexCount, indices[i + 1] + vertexCount);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', positions);
  geometry.setAttribute('normal', normals);
  geometry.setAttribute('uv', uvs);
  geometry.setAttribute('color', colors);
  geometry.setIndex(indices);
  geometry.userData.dynamic = true;
  geometry.userData.sheets = sheets.length;
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.94 });
  const mesh = new Mesh(geometry, material);
  mesh.name = 'Billets et tracts';
  mesh.frustumCulled = false;
  parent.add(mesh);
  if (typeof document < 'u') {
    mesh.visible = false;
    loadPackedTexture('./materials/papers.webp').then(
      (texture: any) => {
        texture.name = 'Loose print';
        texture.flipY = false;
        texture.colorSpace = SRGBColorSpace;
        material.map = texture;
        mesh.visible = true;
      },
      () => {
        material.color.setHex(10327163);
        mesh.visible = true;
      },
    );
  }
  return { p: positions, normals: normals, n: vertexCount };
}

/** Fills the shared right / up / forward scratch axes from a sheet's pitch, yaw and bank. */
export function computePaperSheetAxes(sheet: any): void {
  draftPaperScratchRotation.setFromEuler(draftPaperScratchEuler.set(sheet.pitch, sheet.yaw, sheet.bank));
  draftPaperScratchC.set(1, 0, 0).applyQuaternion(draftPaperScratchRotation);
  draftPaperScratchE.set(0, 1, 0).applyQuaternion(draftPaperScratchRotation);
  draftPaperScratchD.set(0, 0, 1).applyQuaternion(draftPaperScratchRotation);
}

/** Writes one sheet's front and back vertices and normals into the shared buffers. */
export function writePaperSheetVertices(buffers: PaperSheetBuffers, sheet: any): void {
  const { p: positions, normals: normals, n: vertexCount } = buffers;
  if (sheet.hidden) {
    positions.array.fill(0, sheet.start * 3, (sheet.start + DRAFT_PAPER_VERTEX_COUNT) * 3);
    positions.array.fill(0, (vertexCount + sheet.start) * 3, (vertexCount + sheet.start + DRAFT_PAPER_VERTEX_COUNT) * 3);
    return;
  }
  computePaperSheetAxes(sheet);
  const curlAmount = clampDraftPaperValue(5 * draftPaperScratchE.y, -1, 1);
  for (let i = 0; i < DRAFT_PAPER_VERTEX_COUNT; i++) {
    const node = sheet.nodes[i];
    const lift = node.curl * curlAmount + node.wave * sheet.flutter;
    draftPaperScratchF
      .copy(sheet.pos)
      .addScaledVector(draftPaperScratchC, node.x)
      .addScaledVector(draftPaperScratchD, node.z)
      .addScaledVector(draftPaperScratchE, lift);
    draftPaperScratchF.y += node.ground * sheet.press;
    positions.setXYZ(sheet.start + i, draftPaperScratchF.x, draftPaperScratchF.y, draftPaperScratchF.z);
  }
  for (let i = 0; i < DRAFT_PAPER_VERTEX_COUNT; i++) {
    const vertex = sheet.start + i;
    const column = i % DRAFT_PAPER_COLUMNS;
    draftPaperScratchF
      .fromBufferAttribute(positions, i < DRAFT_PAPER_VERTEX_COUNT - DRAFT_PAPER_COLUMNS ? vertex + DRAFT_PAPER_COLUMNS : vertex)
      .sub(draftPaperScratchG.fromBufferAttribute(positions, i < DRAFT_PAPER_COLUMNS ? vertex : vertex - DRAFT_PAPER_COLUMNS));
    draftPaperScratchH
      .fromBufferAttribute(positions, column < DRAFT_PAPER_COLUMNS - 1 ? vertex + 1 : vertex)
      .sub(draftPaperScratchG.fromBufferAttribute(positions, column ? vertex - 1 : vertex));
    draftPaperScratchH.crossVectors(draftPaperScratchF, draftPaperScratchH).normalize();
    normals.setXYZ(vertex, draftPaperScratchH.x, draftPaperScratchH.y, draftPaperScratchH.z);
    draftPaperScratchF.fromBufferAttribute(positions, vertex).addScaledVector(draftPaperScratchH, -34e-5);
    positions.setXYZ(vertex + vertexCount, draftPaperScratchF.x, draftPaperScratchF.y, draftPaperScratchF.z);
    normals.setXYZ(vertex + vertexCount, -draftPaperScratchH.x, -draftPaperScratchH.y, -draftPaperScratchH.z);
  }
}

/** Casts down from just above (x, y, z); returns the height of a walkable surface below, or null. */
export function probePaperRestingSurface(
  trace: PaperTraceFn | null | undefined,
  x: number,
  y: number,
  z: number,
  above: number,
  below: number,
): number | null {
  draftPaperScratchA.set(x, y + above, z);
  const hit = trace?.(draftPaperScratchA, DRAFT_PAPER_AXIS_DOWN, above + below);
  return hit && hit.normal.y > 0.48 ? draftPaperScratchA.y - hit.distance : null;
}

/** Records, per node, how far a resting sheet must sag or rise to follow the surface under it. */
export function drapePaperSheetOnGround(sheet: any, trace: PaperTraceFn | null | undefined): void {
  sheet.draped = true;
  computePaperSheetAxes(sheet);
  for (const node of sheet.nodes) {
    const x = sheet.pos.x + node.x * draftPaperScratchC.x + node.z * draftPaperScratchD.x;
    const z = sheet.pos.z + node.x * draftPaperScratchC.z + node.z * draftPaperScratchD.z;
    const surface = probePaperRestingSurface(trace, x, sheet.pos.y, z, 0.057, 0.063);
    node.ground = surface == null ? 0 : Math.max(-0.018, surface + 0.0024 - sheet.pos.y);
  }
}

/** Puts a sheet back at its home spot, flat on the floor, or hides it when the spot is unusable. */
export function resetPaperSheetToHome(
  sheet: any,
  nav: any,
  trace: PaperTraceFn | null | undefined,
  viewPos: Vector3,
): void {
  const { x: homeX, z: homeZ, yaw: homeYaw } = sheet.home;
  const groundY = nav.ground(homeX, homeZ);
  const surfaceY: any =
    trace && Number.isFinite(groundY) ? probePaperRestingSurface(trace, homeX, groundY, homeZ, 0.75, 0.14) : groundY;
  sheet.hidden =
    !Number.isFinite(surfaceY) ||
    surfaceY > groundY + 0.09 ||
    nav.free?.(homeX, homeZ, groundY, sheet.w * 0.42, 0.31) === false;
  sheet.active = sheet.draped = false;
  sheet.frontWake = sheet.backWake = undefined;
  sheet.until = sheet.flutter = sheet.pitch = sheet.bank = 0;
  sheet.yaw = homeYaw;
  sheet.press = 1;
  if (!sheet.hidden) {
    sheet.height = 0.0024;
    sheet.pos.set(homeX, surfaceY + sheet.height, homeZ);
    for (const node of sheet.nodes) node.ground = 0;
    if (sheet.pos.distanceToSquared(viewPos) < 225) drapePaperSheetOnGround(sheet, trace);
  }
}

/** One integration step of an airborne or sliding sheet: flutter, drag, wall and floor contact, settling. */
export function stepPaperSheetFlight(
  sheet: any,
  dt: number,
  nav: any,
  trace: PaperTraceFn | null | undefined,
  pressure: any,
): void {
  const { pos: pos, vel: vel } = sheet;
  if (sheet.pressing) {
    sheet.press = Math.min(1, sheet.press + dt * 7.5);
    if (sheet.press === 1) sheet.active = false;
    return;
  }
  sheet.age += dt;
  sheet.press = Math.max(0, sheet.press - dt * 18);
  const angle = sheet.phase + sheet.age * sheet.frequency;
  const liveliness = sheet.sliding ? 0 : clampDraftPaperValue(sheet.energy * (1.3 - sheet.age * 0.58), 0.08, 1);
  const flutterTarget = Math.sin(angle) * liveliness;
  const swayTarget = Math.cos(angle * 0.72) * liveliness;
  sheet.flutter += (flutterTarget - sheet.flutter) * (1 - Math.exp(-dt * 19));
  sheet.pitch += (0.63 * flutterTarget - sheet.pitch) * (1 - Math.exp(-dt * 12));
  sheet.bank += (sheet.side + 0.79 * swayTarget - sheet.bank) * (1 - Math.exp(-dt * (sheet.sliding ? 17 : 6)));
  sheet.yaw += dt * sheet.turn;
  sheet.turn *= Math.exp(-dt * (sheet.sliding ? 6.7 : 1.23));
  computePaperSheetAxes(sheet);
  const clearance =
    0.0024 +
    Math.abs(draftPaperScratchC.y) * sheet.w * 0.5 +
    Math.abs(draftPaperScratchD.y) * sheet.h * 0.5 +
    Math.abs(sheet.flutter) * sheet.h * 0.036;
  vel.y -= 9.81 * dt;
  const verticalDrag = vel.y > 0 ? 1.04 : 1.3 + Math.abs(draftPaperScratchE.y) * (sheet.stub ? 2.67 : 4.55);
  vel.y *= Math.exp(-dt * verticalDrag);
  const horizontalKeep = Math.exp(-dt * (sheet.sliding ? 5.72 : 1.05));
  vel.x = vel.x * horizontalKeep + liveliness * (sheet.windX + draftPaperScratchE.x * 2.8) * dt;
  vel.z = vel.z * horizontalKeep + liveliness * (sheet.windZ + draftPaperScratchE.z * 2.8) * dt;
  const horizontalSpeed = Math.hypot(vel.x, vel.z);
  if (horizontalSpeed > 0.005) {
    draftPaperScratchB.set(vel.x / horizontalSpeed, 0, vel.z / horizontalSpeed);
    const reach =
      Math.abs(draftPaperScratchB.dot(draftPaperScratchC)) * sheet.w * 0.5 + Math.abs(draftPaperScratchB.dot(draftPaperScratchD)) * sheet.h * 0.5;
    draftPaperScratchA.copy(pos).y += 0.021;
    const wallHit = trace?.(draftPaperScratchA, draftPaperScratchB, horizontalSpeed * dt + reach);
    if (wallHit && wallHit.normal.y < 0.63) {
      draftPaperScratchH.copy(wallHit.normal).setY(0).normalize();
      const intoWall = vel.dot(draftPaperScratchH);
      if (intoWall < 0) vel.addScaledVector(draftPaperScratchH, -1.14 * intoWall);
    }
    const nextX = pos.x + vel.x * dt;
    const nextZ = pos.z + vel.z * dt;
    if (Number.isFinite(nav.ground(nextX, nextZ))) {
      pos.x = nextX;
      pos.z = nextZ;
    } else {
      vel.x = vel.z = 0;
    }
    pressure.hull(pos, vel, sheet.w * 0.42);
  }
  let floorY = probePaperRestingSurface(trace, pos.x, pos.y - sheet.height, pos.z, 0.026, 0.125);
  sheet.height = clearance;
  pos.y += vel.y * dt;
  if (floorY == null) {
    const groundY = nav.ground(pos.x, pos.z);
    if (!trace || pos.y - clearance < groundY) floorY = groundY;
  }
  if (floorY != null && pos.y < floorY + clearance + (sheet.sliding ? 0.016 : 0)) {
    pos.y = floorY + clearance;
    if (vel.y < -1.2 && !sheet.skipped && horizontalSpeed > 0.52) {
      sheet.skipped = true;
      vel.y = -0.22 * vel.y;
      sheet.turn += Math.sin(sheet.phase) * 1.82;
    } else if (vel.y < 0) {
      vel.y = 0;
      sheet.sliding = true;
    }
    if (sheet.sliding && horizontalSpeed < 0.048 && clearance < 0.0033) {
      sheet.pitch = sheet.flutter = 0;
      sheet.bank = sheet.side;
      sheet.height = 0.0024;
      pos.y = floorY + sheet.height;
      drapePaperSheetOnGround(sheet, trace);
      sheet.pressing = true;
    }
  } else {
    sheet.sliding = false;
  }
}

/** Creates the loose tickets and leaflets on the platform and the logic that lets shots, blasts, footsteps, trains and drafts blow them about. */
export function createPlatformPaperDrafts() {
  const pressure = new DebrisPressureField();
  const trainPush = new Vector3();
  const root = new Group();
  root.name = 'Platform drafts';
  const layoutRandom = createDraftPaperRandom(6514);
  const sheets: any[] = seedDraftPaperSpots().map(([homeX, homeZ, tile]: number[], index: number) => {
    const stub = tile === 5;
    const width = stub ? 0.036 : tile === 4 ? 0.162 : 0.134 + 0.087 * layoutRandom();
    return {
      start: index * DRAFT_PAPER_VERTEX_COUNT,
      tile: tile,
      stub: stub,
      w: width,
      h: width * (stub ? 2.14 : tile === 4 ? 1.28 : 1.322),
      home: { x: homeX, z: homeZ, yaw: layoutRandom() * DRAFT_PAPER_TAU },
      phase: layoutRandom() * DRAFT_PAPER_TAU,
      frequency: 13 + 11 * layoutRandom(),
      nodes: [],
      pos: new Vector3(),
      vel: new Vector3(),
    };
  });
  const buffers = buildLoosePaperMesh(root, sheets);
  const viewPos = new Vector3();
  const viewForward = new Vector3();
  const scratch = new Vector3();
  let lastTime: number;
  let activeCount: number;
  let nextGustAt: number;
  let nextStepAt: number;
  let nextShotAt: number;
  let seenEvents: WeakSet<object>;
  let random: () => number;
  function reset(): void {
    lastTime = -1;
    pressure.reset();
    activeCount = nextStepAt = nextShotAt = 0;
    nextGustAt = 2.93;
    random = createDraftPaperRandom(5098);
    seenEvents = new WeakSet();
    root.visible = false;
  }
  reset();
  /** Picks the best resting sheet near `origin` and throws it into the air. Returns whether one was launched. */
  function launchNearestSheet(
    time: number,
    origin: any,
    range: number,
    strength: number,
    cause: string,
    dirX: number,
    dirZ: number,
    trace?: PaperTraceFn | null,
  ): boolean {
    if (activeCount >= 4) return false;
    let bestScore = range;
    let best: any = null;
    for (const sheet of sheets) {
      if (
        sheet.hidden ||
        sheet.active ||
        (cause !== 'burst' && time < sheet.until) ||
        Math.abs(sheet.pos.y - origin.y) > 2.42
      )
        continue;
      const dx = sheet.pos.x - origin.x;
      const dz = sheet.pos.z - origin.z;
      const distance = cause === 'burst' ? sheet.pos.distanceTo(origin) : Math.hypot(dx, dz);
      if (distance >= range) continue;
      const facing = (dirX * dx + dirZ * dz) / Math.max(0.01, distance);
      if ((cause === 'wind' && (distance < 1.95 || facing < 0.48)) || (cause === 'shot' && facing < -0.15))
        continue;
      const score =
        cause === 'shot'
          ? Math.abs(distance - 2.31) + (1 - facing) * 1.37 + (sheet.stub ? 0.46 : 0)
          : distance + (cause === 'wind' && sheet.stub ? 3 : 0);
      if (score >= bestScore) continue;
      draftPaperScratchB.copy(sheet.pos).sub(origin).y += 0.062;
      const sightLength = draftPaperScratchB.length();
      if (!trace?.(origin, draftPaperScratchB.normalize(), sightLength - 0.04)) {
        best = sheet;
        bestScore = score;
      }
    }
    if (!best) return false;
    const picked = best;
    const pickedPos = picked.pos;
    const energy =
      strength * (0.92 + random() * 0.17) * (1.09 - ((cause === 'burst' ? 0.68 : 0.34) * bestScore) / range);
    const windSide = Math.sin(time * 0.34 + pickedPos.z * 0.057) > 0 ? 1 : -1;
    if (cause === 'wind') draftPaperScratchB.set(random() - 0.5, 0, windSide);
    else
      draftPaperScratchB
        .set(pickedPos.x - origin.x, 0, pickedPos.z - origin.z)
        .normalize()
        .addScaledVector(scratch.set(dirX, 0, dirZ), 0.69);
    draftPaperScratchB.normalize();
    picked.vel.copy(draftPaperScratchB).multiplyScalar((1.36 + random() * 1.03) * energy);
    picked.vel.y = (picked.stub ? 2.42 : 3.24) * energy;
    picked.turn = (random() - 0.5) * 12.2;
    picked.side = Math.round(picked.bank / DRAFT_PAPER_PI) * DRAFT_PAPER_PI;
    if (energy > 0.66 && random() < 0.52) picked.side += random() > 0.5 ? DRAFT_PAPER_PI : -DRAFT_PAPER_PI;
    picked.windX = 0.81 * Math.cos(pickedPos.z * 0.86 + time);
    picked.windZ = 1.12 * windSide;
    picked.energy = energy;
    picked.active = true;
    picked.skipped = picked.sliding = picked.pressing = false;
    picked.age = 0;
    picked.until = time + 3.08 + 4.7 * random();
    activeCount++;
    return true;
  }
  /** An explosion: shoves sheets already in flight and lifts up to two more. */
  function blast(time: number, source: any, trace?: PaperTraceFn | null): void {
    const radius = source.radius ?? 3.1;
    for (const sheet of sheets) {
      if (!sheet.active) continue;
      draftPaperScratchB.copy(sheet.pos).sub(source.pos);
      const distance = draftPaperScratchB.length();
      if (distance >= radius) continue;
      draftPaperScratchB.normalize();
      if (trace?.(source.pos, draftPaperScratchB, distance - 0.027)) continue;
      const falloff = 1 - distance / radius;
      sheet.vel.x += draftPaperScratchB.x * falloff * 2.9;
      sheet.vel.z += draftPaperScratchB.z * falloff * 2.9;
      sheet.vel.y = Math.min(4.1, Math.max(0, sheet.vel.y) + falloff * (sheet.stub ? 2.51 : 3.67));
      sheet.turn += (random() - 0.5) * 9.2 * falloff;
      sheet.skipped = sheet.sliding = sheet.pressing = false;
      sheet.energy = Math.max(sheet.energy, falloff);
      sheet.age *= 0.47;
    }
    for (const strength of [1.18, 1.01])
      if (!launchNearestSheet(time, source.pos, radius, strength, 'burst', 0, 0, trace)) break;
  }
  function update(game: any, frameDt: number, view?: any, trace?: PaperTraceFn | null): void {
    const time = game.time;
    if (time < lastTime) reset();
    if (time === lastTime) return;
    const dt = clampDraftPaperValue(lastTime < 0 ? frameDt : time - lastTime, 0, 0.25);
    const camera = game.camera;
    viewPos.copy(camera);
    viewForward.set(-Math.sin(camera.yaw), 0, -Math.cos(camera.yaw));
    if (view?.camera?.matrixWorld) viewPos.setFromMatrixPosition(view.camera.matrixWorld);
    let dirty = false;
    if (lastTime < 0) {
      for (const sheet of sheets) {
        resetPaperSheetToHome(sheet, game.nav, trace, viewPos);
        writePaperSheetVertices(buffers, sheet);
      }
      dirty = root.visible = true;
    } else
      for (const sheet of sheets)
        if (!sheet.hidden && !sheet.draped && sheet.pos.distanceToSquared(viewPos) < 225) {
          drapePaperSheetOnGround(sheet, trace);
          writePaperSheetVertices(buffers, sheet);
          dirty = true;
        }
    lastTime = time;
    for (const event of game.events) {
      if (
        (event.type !== 'shot' &&
          event.type !== 'impact' &&
          event.type !== 'detonate' &&
          event.type !== 'failure') ||
        seenEvents.has(event)
      )
        continue;
      seenEvents.add(event);
      if ((event.type === 'detonate' || event.type === 'failure') && viewPos.distanceToSquared(event.pos) < 400) {
        if (event.type === 'failure') {
          if (event.kind === 'fuel' || event.kind === 'panel')
            blast(time, { pos: event.pos, radius: event.kind === 'fuel' ? 5.7 : 3.51 }, trace);
        } else blast(time, event, trace);
      } else if (event.type === 'shot' && time >= nextShotAt) {
        if (
          launchNearestSheet(
            time,
            event.origin,
            2.94,
            event.weapon === 'shotgun' ? 1.02 : 0.75,
            'shot',
            event.dir.x,
            event.dir.z,
            trace,
          )
        )
          nextShotAt = time + 0.39;
      } else if (
        event.type === 'impact' &&
        !event.pellet &&
        time >= nextShotAt &&
        viewPos.distanceToSquared(event.pos) < 225
      ) {
        scratch.copy(event.pos).addScaledVector(event.normal, 0.04);
        if (launchNearestSheet(time, scratch, 1.05, 0.87, 'impact', 0, 0, trace)) nextShotAt = time + 0.35;
      }
    }
    if (time >= nextStepAt && activeCount < 3) {
      const kickFromRunner = (runner: any) => {
        const speed = Math.hypot(runner.vx, runner.vz);
        if (speed < 2.68 || viewPos.distanceToSquared(runner) > 135) return false;
        scratch.copy(runner).y += 0.32;
        return launchNearestSheet(
          time,
          scratch,
          0.65 + speed * 0.082,
          0.38 + speed * 0.065,
          'step',
          runner.vx / speed,
          runner.vz / speed,
          trace,
        );
      };
      let kicked = game.player.grounded && kickFromRunner(game.player);
      if (!kicked) kicked = game.enemies.some((enemy: any) => enemy.death < 0 && kickFromRunner(enemy));
      nextStepAt = time + (kicked ? 0.45 : 0.061);
    }
    pressure.sample(game, dt, trace);
    const maxTrainSheets = view?.values?.[183] < 1 ? 5 : 9;
    if (pressure.power > 0.12)
      for (const sheet of sheets) {
        if (
          sheet.hidden ||
          (!sheet.active && activeCount >= maxTrainSheets) ||
          !pressure.train(sheet, sheet.pos, trainPush)
        )
          continue;
        const energy = clampDraftPaperValue(trainPush.length() * 0.424, 0.24, 1.18);
        if (!sheet.active) {
          sheet.vel.set(0, 0, 0);
          sheet.active = true;
          activeCount++;
        }
        sheet.energy = energy;
        sheet.vel.addScaledVector(trainPush, sheet.stub ? 1.54 : 1.88);
        sheet.vel.y = clampDraftPaperValue(sheet.vel.y + energy * 2.34, 1.16, 4.76);
        sheet.side =
          Math.round(sheet.bank / DRAFT_PAPER_PI) * DRAFT_PAPER_PI + (energy > 0.6 ? Math.sign(trainPush.x) * DRAFT_PAPER_PI : 0);
        sheet.turn = trainPush.x * 4.31 + Math.sin(sheet.phase) * 3.81;
        sheet.windX = trainPush.x * 0.83;
        sheet.windZ = trainPush.z * 1.65;
        sheet.age = 0;
        sheet.until = time + 2.03;
        sheet.skipped = sheet.sliding = sheet.pressing = false;
      }
    if (time >= nextGustAt && activeCount < 2) {
      launchNearestSheet(time, viewPos, 8.66, 0.64, 'wind', viewForward.x, viewForward.z, trace);
      nextGustAt = time + 4.42 + 3.08 * random();
    }
    for (const sheet of sheets)
      if (sheet.active) {
        for (let remaining = dt; remaining > 1e-7 && sheet.active; remaining -= 1 / 120)
          stepPaperSheetFlight(sheet, Math.min(1 / 120, remaining), game.nav, trace, pressure);
        writePaperSheetVertices(buffers, sheet);
        if (!sheet.active) activeCount--;
        dirty = true;
      }
    if (dirty) buffers.p.needsUpdate = buffers.normals.needsUpdate = true;
  }
  return { root: root, update: update, reset: reset };
}
