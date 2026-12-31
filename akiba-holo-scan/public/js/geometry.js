import * as THREE from 'three';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Create a fast bilinear terrain height sampler `terrainHeightAt(x, z)`.
 */
export function createTerrainSampler(terrainData) {
  const { nx, nz, min_x, min_z, step_m, elevations } = terrainData.grid;
  return function terrainHeightAt(x, z) {
    const fx = Math.max(0.0, Math.min(nx - 1.0001, (x - min_x) / step_m));
    const fz = Math.max(0.0, Math.min(nz - 1.0001, (z - min_z) / step_m));
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const wx = fx - ix;
    const wz = fz - iz;
    const e00 = elevations[iz * nx + ix];
    const e10 = elevations[iz * nx + ix + 1];
    const e01 = elevations[(iz + 1) * nx + ix];
    const e11 = elevations[(iz + 1) * nx + ix + 1];
    return (e00 * (1 - wx) + e10 * wx) * (1 - wz) + (e01 * (1 - wx) + e11 * wx) * wz;
  };
}

/**
 * Build terrain surface mesh + 2m intermediate contours + 10m index contours + slope edges.
 */
export function buildTerrainGroup(terrainData, terrainMaterial) {
  const { nx, nz, min_x, min_z, step_m, elevations } = terrainData.grid;
  const vertCount = nx * nz;
  const positions = new Float32Array(vertCount * 3);

  for (let iz = 0; iz < nz; iz++) {
    const z = min_z + iz * step_m;
    for (let ix = 0; ix < nx; ix++) {
      const x = min_x + ix * step_m;
      const idx = iz * nx + ix;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = elevations[idx];
      positions[idx * 3 + 2] = z;
    }
  }

  const indices = [];
  for (let iz = 0; iz < nz - 1; iz++) {
    for (let ix = 0; ix < nx - 1; ix++) {
      const a = iz * nx + ix;
      const b = a + 1;
      const c = a + nx;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const terrainGeo = new THREE.BufferGeometry();
  terrainGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  terrainGeo.setIndex(indices);
  terrainGeo.computeVertexNormals();

  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMaterial);
  terrainMesh.name = 'TERRAIN_SURFACE';

  // Perimeter skirt down to -40m to eliminate floating paper-edge artifact
  const skirtBottom = -40.0;
  const skirtPos = [];
  const addSkirtSeg = (ax, ay, az, bx, by, bz) => {
    skirtPos.push(ax, ay, az, bx, by, bz, bx, skirtBottom, bz);
    skirtPos.push(ax, ay, az, bx, skirtBottom, bz, ax, skirtBottom, az);
  };
  for (let ix = 0; ix < nx - 1; ix++) {
    const x0 = min_x + ix * step_m;
    const x1 = x0 + step_m;
    // North edge (iz = 0) & South edge (iz = nz - 1)
    addSkirtSeg(x1, elevations[ix + 1], min_z, x0, elevations[ix], min_z);
    const sOff = (nz - 1) * nx;
    const maxZ = min_z + (nz - 1) * step_m;
    addSkirtSeg(x0, elevations[sOff + ix], maxZ, x1, elevations[sOff + ix + 1], maxZ);
  }
  for (let iz = 0; iz < nz - 1; iz++) {
    const z0 = min_z + iz * step_m;
    const z1 = z0 + step_m;
    // West edge (ix = 0) & East edge (ix = nx - 1)
    addSkirtSeg(min_x, elevations[iz * nx], z0, min_x, elevations[(iz + 1) * nx], z1);
    const maxX = min_x + (nx - 1) * step_m;
    addSkirtSeg(maxX, elevations[(iz + 1) * nx + (nx - 1)], z1, maxX, elevations[iz * nx + (nx - 1)], z0);
  }
  const skirtGeo = new THREE.BufferGeometry();
  skirtGeo.setAttribute('position', new THREE.Float32BufferAttribute(skirtPos, 3));
  const skirtMesh = new THREE.Mesh(
    skirtGeo,
    new THREE.MeshBasicMaterial({ color: 0x040b14, transparent: true, opacity: 0.72, side: THREE.DoubleSide })
  );
  terrainMesh.add(skirtMesh);

  // Marching-squares 2m intermediate & 10m index contours
  const minorContourPos = [];
  const majorContourPos = [];
  const interval = 2.0;

  for (let iz = 0; iz < nz - 1; iz++) {
    const z0 = min_z + iz * step_m;
    const z1 = z0 + step_m;
    for (let ix = 0; ix < nx - 1; ix++) {
      const x0 = min_x + ix * step_m;
      const x1 = x0 + step_m;
      const e00 = elevations[iz * nx + ix];
      const e10 = elevations[iz * nx + ix + 1];
      const e01 = elevations[(iz + 1) * nx + ix];
      const e11 = elevations[(iz + 1) * nx + ix + 1];

      const minE = Math.min(e00, e10, e01, e11);
      const maxE = Math.max(e00, e10, e01, e11);
      const startLevel = Math.ceil(minE / interval) * interval;

      for (let level = startLevel; level <= maxE; level += interval) {
        const pts = [];
        const edges = [
          [x0, z0, e00, x1, z0, e10],
          [x1, z0, e10, x1, z1, e11],
          [x1, z1, e11, x0, z1, e01],
          [x0, z1, e01, x0, z0, e00],
        ];
        for (const [ax, az, ae, bx, bz, be] of edges) {
          if ((ae < level && be >= level) || (be < level && ae >= level)) {
            const t = (level - ae) / (be - ae);
            pts.push(ax + (bx - ax) * t, level + 0.18, az + (bz - az) * t);
          }
        }
        if (pts.length >= 6) {
          const isMajor = Math.abs(Math.round(level) % 10) === 0;
          const targetArr = isMajor ? majorContourPos : minorContourPos;
          targetArr.push(pts[0], pts[1], pts[2], pts[3], pts[4], pts[5]);
        }
      }
    }
  }

  const contourGroup = new THREE.Group();
  contourGroup.name = 'CONTOUR_LINES';

  const minorGeo = new THREE.BufferGeometry();
  minorGeo.setAttribute('position', new THREE.Float32BufferAttribute(minorContourPos, 3));
  contourGroup.add(
    new THREE.LineSegments(
      minorGeo,
      new THREE.LineBasicMaterial({ color: 0x0e7490, transparent: true, opacity: 0.28, depthWrite: false })
    )
  );

  const majorGeo = new THREE.BufferGeometry();
  majorGeo.setAttribute('position', new THREE.Float32BufferAttribute(majorContourPos, 3));
  contourGroup.add(
    new THREE.LineSegments(
      majorGeo,
      new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.56, depthWrite: false })
    )
  );

  return { terrainMesh, contourLines: contourGroup };
}

/**
 * Build explicit Arterial Road Grid, Bridge Decks & Intersection Nodes (3 draw calls).
 */
export function buildRoadsGroup(roadsData, terrainHeightAt) {
  const group = new THREE.Group();
  group.name = 'ROAD_GRID';

  const linePos = [];
  for (const rd of roadsData.roads) {
    const pts = rd.points;
    const hw = (rd.width || 24) * 0.5;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0, z0] = pts[i];
      const [x1, y1, z1] = pts[i + 1];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz) || 1;
      const nx = (-dz / len) * hw;
      const nz = (dx / len) * hw;

      // Centerline & dual curb edges
      linePos.push(x0, y0, z0, x1, y1, z1);
      linePos.push(x0 + nx, y0, z0 + nz, x1 + nx, y1, z1 + nz);
      linePos.push(x0 - nx, y0, z0 - nz, x1 - nx, y1, z1 - nz);
    }
  }

  // Intersection node rings
  for (const it of roadsData.intersections) {
    const y = terrainHeightAt(it.x, it.z) + 0.4;
    const r = 16.0;
    const segs = 16;
    for (let s = 0; s < segs; s++) {
      const a0 = (s / segs) * Math.PI * 2;
      const a1 = ((s + 1) / segs) * Math.PI * 2;
      linePos.push(
        it.x + Math.cos(a0) * r, y, it.z + Math.sin(a0) * r,
        it.x + Math.cos(a1) * r, y, it.z + Math.sin(a1) * r
      );
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
  const roadLines = new THREE.LineSegments(
    roadGeo,
    new THREE.LineBasicMaterial({ color: 0x0891b2, transparent: true, opacity: 0.62, depthWrite: false })
  );
  group.add(roadLines);

  // Bridge decks over Kanda River
  const bridgePos = [];
  for (const b of roadsData.bridges) {
    const y = terrainHeightAt(b.x, b.z) + 2.2;
    const hw = b.w * 0.5;
    const hd = b.d * 0.5;
    const corners = [
      [b.x - hw, y, b.z - hd],
      [b.x + hw, y, b.z - hd],
      [b.x + hw, y, b.z + hd],
      [b.x - hw, y, b.z + hd],
    ];
    for (let i = 0; i < 4; i++) {
      const c0 = corners[i];
      const c1 = corners[(i + 1) % 4];
      bridgePos.push(c0[0], c0[1], c0[2], c1[0], c1[1], c1[2]);
    }
  }
  const brgGeo = new THREE.BufferGeometry();
  brgGeo.setAttribute('position', new THREE.Float32BufferAttribute(bridgePos, 3));
  group.add(
    new THREE.LineSegments(
      brgGeo,
      new THREE.LineBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.75 })
    )
  );

  group.userData.vertexCount = linePos.length / 3 + bridgePos.length / 3;
  return group;
}

/**
 * Merge all compound building parts & CAD edges into 2 draw calls.
 */
export function buildBuildingsGroup(buildingsData, faceMaterial, edgeMaterial) {
  const buildings = buildingsData.buildings;
  const maxH = Math.max(buildingsData.metadata.max_height_m || 165.0, 1.0);

  const posArr = [];
  const normArr = [];
  const hNormArr = [];
  const roofFlagArr = [];

  const edgePosArr = [];
  const edgeHNormArr = [];

  for (let bIdx = 0; bIdx < buildings.length; bIdx++) {
    const b = buildings[bIdx];
    const parts = b.parts && b.parts.length > 0
      ? b.parts
      : [{ footprint: b.footprint, base_y: b.base_elevation || 0, height: b.height || 15 }];

    const bBase = Number(b.base_elevation || 0);

    for (const part of parts) {
      const fp = part.footprint;
      if (!fp || fp.length < 3) continue;

      const baseY = Number(part.base_y ?? bBase);
      const height = Number(part.height || 10);
      const topY = baseY + height;
      const hBaseNorm = Math.min(1.0, Math.max(0.0, (baseY - bBase) / maxH));
      const hTopNorm = Math.min(1.0, Math.max(0.0, (topY - bBase) / maxH));

      let cx = 0;
      let cz = 0;
      for (let i = 0; i < fp.length; i++) {
        cx += fp[i][0];
        cz += fp[i][1];
      }
      cx /= fp.length;
      cz /= fp.length;

      for (let i = 0; i < fp.length; i++) {
        const [x0, z0] = fp[i];
        const [x1, z1] = fp[(i + 1) % fp.length];

        edgePosArr.push(x0, topY, z0, x1, topY, z1);
        edgeHNormArr.push(hTopNorm, hTopNorm);

        edgePosArr.push(x0, baseY, z0, x1, baseY, z1);
        edgeHNormArr.push(hBaseNorm, hBaseNorm);

        edgePosArr.push(x0, baseY, z0, x0, topY, z0);
        edgeHNormArr.push(hBaseNorm, hTopNorm);

        const dx = x1 - x0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dz) || 1.0;
        let nx = -dz / len;
        let nz = dx / len;
        const midX = (x0 + x1) * 0.5 - cx;
        const midZ = (z0 + z1) * 0.5 - cz;
        const outward = nx * midX + nz * midZ >= 0;
        if (!outward) {
          nx = -nx;
          nz = -nz;
        }

        if (outward) {
          posArr.push(x0, baseY, z0, x1, baseY, z1, x1, topY, z1);
          posArr.push(x0, baseY, z0, x1, topY, z1, x0, topY, z0);
        } else {
          posArr.push(x0, baseY, z0, x1, topY, z1, x1, baseY, z1);
          posArr.push(x0, baseY, z0, x0, topY, z0, x1, topY, z1);
        }
        for (let k = 0; k < 6; k++) {
          normArr.push(nx, 0.0, nz);
          roofFlagArr.push(0.0);
        }
        hNormArr.push(hBaseNorm, hBaseNorm, hTopNorm, hBaseNorm, hTopNorm, hTopNorm);
      }

      const contour2D = fp.map(([px, pz]) => new THREE.Vector2(px, pz));
      const tris = THREE.ShapeUtils.triangulateShape(contour2D, []);
      for (const [ia, ib, ic] of tris) {
        const [ax, az] = fp[ia];
        const [bx, bz] = fp[ib];
        const [cxp, czp] = fp[ic];

        const crossY = (bx - ax) * (czp - az) - (bz - az) * (cxp - ax);
        if (crossY <= 0) {
          posArr.push(ax, topY, az, bx, topY, bz, cxp, topY, czp);
        } else {
          posArr.push(ax, topY, az, cxp, topY, czp, bx, topY, bz);
        }
        for (let k = 0; k < 3; k++) {
          normArr.push(0.0, 1.0, 0.0);
          hNormArr.push(hTopNorm);
          roofFlagArr.push(1.0);
        }
      }
    }
  }

  const faceGeo = new THREE.BufferGeometry();
  faceGeo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
  faceGeo.setAttribute('normal', new THREE.Float32BufferAttribute(normArr, 3));
  faceGeo.setAttribute('aHeightNorm', new THREE.Float32BufferAttribute(hNormArr, 1));
  faceGeo.setAttribute('aRoofFlag', new THREE.Float32BufferAttribute(roofFlagArr, 1));

  const faceMesh = new THREE.Mesh(faceGeo, faceMaterial);
  faceMesh.name = 'BUILDINGS_SOLID';

  const edgeGeo = new THREE.BufferGeometry();
  edgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(edgePosArr, 3));
  edgeGeo.setAttribute('aHeightNorm', new THREE.Float32BufferAttribute(edgeHNormArr, 1));

  const edgeLines = new THREE.LineSegments(edgeGeo, edgeMaterial);
  edgeLines.name = 'BUILDINGS_WIRE';

  const group = new THREE.Group();
  group.add(faceMesh);
  group.add(edgeLines);
  group.userData.vertexCount = posArr.length / 3 + edgePosArr.length / 3;
  return group;
}

export function buildRailGroup(railData) {
  const railGroup = new THREE.Group();
  railGroup.name = 'RAIL_SURFACE_ELEVATED';

  const subNetGroup = new THREE.Group();
  subNetGroup.name = 'SUB_NET_UNDERGROUND';

  const pulses = [];

  for (const line of railData.lines) {
    const pts = line.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    if (pts.length < 2) continue;

    const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.2);
    const sampled = curve.getPoints(80);
    const geo = new THREE.BufferGeometry().setFromPoints(sampled);

    const isUnderground = line.type === 'underground';
    const col = new THREE.Color(line.color || (isUnderground ? '#38bdf8' : '#22d3ee'));

    const mat = new THREE.LineBasicMaterial({
      color: col,
      transparent: true,
      opacity: isUnderground ? 0.85 : 0.72,
    });
    const lineObj = new THREE.Line(geo, mat);

    if (isUnderground) {
      subNetGroup.add(lineObj);

      const pinPositions = [];
      for (let i = 0; i < sampled.length; i += 8) {
        const p = sampled[i];
        pinPositions.push(p.x, 0.0, p.z, p.x, p.y, p.z);
      }
      const pinGeo = new THREE.BufferGeometry();
      pinGeo.setAttribute('position', new THREE.Float32BufferAttribute(pinPositions, 3));
      const pinMat = new THREE.LineBasicMaterial({
        color: col,
        transparent: true,
        opacity: 0.18,
      });
      subNetGroup.add(new THREE.LineSegments(pinGeo, pinMat));

      const pulseMesh = new THREE.Mesh(
        new THREE.SphereGeometry(5.0, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0xffffff })
      );
      const haloMesh = new THREE.Mesh(
        new THREE.RingGeometry(7.5, 11.5, 24),
        new THREE.MeshBasicMaterial({
          color: col,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.8,
        })
      );
      haloMesh.rotation.x = -Math.PI / 2;
      pulseMesh.add(haloMesh);
      subNetGroup.add(pulseMesh);

      pulses.push({
        id: line.id,
        name: line.name,
        color: line.color,
        depth_m: line.depth_m,
        curve,
        mesh: pulseMesh,
        t: (pulses.length * 0.27) % 1.0,
        speed: 0.045 + pulses.length * 0.008,
        position: new THREE.Vector3(),
      });
    } else {
      railGroup.add(lineObj);
    }
  }

  return { railGroup, subNetGroup, pulses };
}

/**
 * OD-based Pedestrian Flow System with Station Boarding/Alighting & Shop Entering/Dwell.
 * Pre-allocated fixed pool (zero per-frame heap allocations).
 */
export function buildPedestrianSystem(agentsData, stationData, pedMaterial, terrainHeightAt) {
  const { nodes, od_routes } = agentsData.pedestrian_graph;
  const shops = agentsData.shop_entrances || [];
  const platforms = stationData.platform_nodes || [];
  const gates = stationData.gate_nodes || [];
  const count = agentsData.metadata.pedestrian_count || 1500;
  const rng = mulberry32(agentsData.metadata.seed || 20261230);

  const nodeMap = new Map();
  for (const n of nodes) nodeMap.set(n.id, n);

  // Build cumulative weight table for city-wide weighted OD distribution
  const routeWeights = [];
  let totalRouteWeight = 0;
  for (const r of od_routes) {
    totalRouteWeight += r.weight || 1.0;
    routeWeights.push(totalRouteWeight);
  }
  const pickWeightedRoute = () => {
    const target = rng() * totalRouteWeight;
    for (let i = 0; i < routeWeights.length; i++) {
      if (target <= routeWeights[i]) return od_routes[i];
    }
    return od_routes[0];
  };

  const positions = new Float32Array(count * 3);
  const intensities = new Float32Array(count);
  const tiers = new Float32Array(count);
  tiers.fill(0.40);
  const flowPos = new Float32Array(count * 6);
  const agents = new Array(count);

  for (let i = 0; i < count; i++) {
    const route = pickWeightedRoute();
    const stepIdx = Math.floor(rng() * Math.max(1, route.path.length - 1));
    agents[i] = {
      id: `PED_${String(i).padStart(4, '0')}`,
      route,
      stepIdx,
      t: rng(),
      speed: 1.25 + rng() * 0.9,
      currSpeed: 1.4,
      lateral: (rng() - 0.5) * 8.0,
      dwellTimer: 0.0,
      phaseJitter: rng() * Math.PI * 2,
      state: 'TRANSIT', // 'TRANSIT' | 'ALIGHTING' | 'BOARDING' | 'ENTERING_SHOP' | 'DWELL'
      subTarget: null,  // { x, y, z, nextState, gateNode }
      pos: new THREE.Vector3(),
      lastKnownPos: new THREE.Vector3(),
      isHidden: false,
      vx: 0,
      vz: 0,
      totalDwellSec: 0,
      lastKnownRecoveries: 0,
      visitedNodes: [route.path[stepIdx] || 'AKB'],
      recentStates: ['TRANSIT'],
    };
  }

  const ptsGeo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const intAttr = new THREE.BufferAttribute(intensities, 1);
  intAttr.setUsage(THREE.DynamicDrawUsage);
  const tierAttr = new THREE.BufferAttribute(tiers, 1);
  tierAttr.setUsage(THREE.DynamicDrawUsage);
  ptsGeo.setAttribute('position', posAttr);
  ptsGeo.setAttribute('aIntensity', intAttr);
  ptsGeo.setAttribute('aTier', tierAttr);

  const points = new THREE.Points(ptsGeo, pedMaterial);
  points.name = 'PED_DOTS';
  points.frustumCulled = false;

  const flowGeo = new THREE.BufferGeometry();
  const flowAttr = new THREE.BufferAttribute(flowPos, 3);
  flowAttr.setUsage(THREE.DynamicDrawUsage);
  flowGeo.setAttribute('position', flowAttr);
  const flowMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.78,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const flowLines = new THREE.LineSegments(flowGeo, flowMat);
  flowLines.name = 'PED_FLOW';
  flowLines.frustumCulled = false;

  const group = new THREE.Group();
  group.name = 'PED_GROUP';
  group.add(points);
  group.add(flowLines);

  let recentEventMsg = '';
  let lastEventLogTime = -10.0;
  let activeDwellCount = 0;
  const MAX_DWELL_CAP = 120;

  function triggerTrainArrival(lineId) {
    const plt = platforms.find((p) => p.line === lineId) || platforms[0];
    const gate = gates[Math.floor(rng() * Math.max(1, gates.length))];
    if (!plt || !gate) return;

    let spawned = 0;
    for (let i = 0; i < count && spawned < 16; i++) {
      const ag = agents[i];
      if (ag.state === 'DWELL' && ag.isHidden) {
        ag.state = 'ALIGHTING';
        ag.isHidden = false;
        ag.pos.set(plt.x + (rng() - 0.5) * 8, plt.y, plt.z + (rng() - 0.5) * 14);
        ag.subTarget = { x: gate.x, y: gate.y, z: gate.z, groundNode: gate.ground_node };
        spawned++;
      }
    }
    if (spawned > 0) {
      recentEventMsg = `ALIGHT ${spawned} PAX @ ${plt.id}`;
    }
  }

  let frameCounter = 0;
  const R_NEAR = 160.0;
  const R_NEAR_SQ = R_NEAR * R_NEAR;

  function update(dt, timeSec, focusPos = null) {
    frameCounter = (frameCounter + 1) & 3;
    const fx = focusPos ? focusPos.x : 0;
    const fz = focusPos ? focusPos.z : 0;

    for (let i = 0; i < count; i++) {
      const ag = agents[i];
      const dxF = ag.pos.x - fx;
      const dzF = ag.pos.z - fz;
      const isNear = !focusPos || (dxF * dxF + dzF * dzF) <= R_NEAR_SQ;
      if (!isNear && (i & 3) !== frameCounter) {
        continue;
      }
      const stepDt = isNear ? dt : dt * 4.0;

      if (ag.state === 'DWELL') {
        ag.dwellTimer -= stepDt;
        ag.totalDwellSec += stepDt;
        ag.currSpeed = 0;
        ag.vx = 0;
        ag.vz = 0;
        if (ag.isHidden) {
          positions[i * 3] = 0;
          positions[i * 3 + 1] = -999;
          positions[i * 3 + 2] = 0;
          flowPos[i * 6 + 1] = -999;
          flowPos[i * 6 + 4] = -999;
        }
        if (ag.dwellTimer <= 0) {
          if (ag.isHidden) ag.lastKnownRecoveries += 1;
          ag.isHidden = false;
          ag.state = 'TRANSIT';
          ag.route = pickWeightedRoute();
          ag.stepIdx = 0;
          ag.t = 0;
          activeDwellCount = Math.max(0, activeDwellCount - 1);
        }
        continue;
      }

      if (ag.state === 'ALIGHTING' || ag.state === 'BOARDING' || ag.state === 'ENTERING_SHOP') {
        const tgt = ag.subTarget;
        if (!tgt) {
          ag.state = 'TRANSIT';
          continue;
        }
        const dx = tgt.x - ag.pos.x;
        const dy = tgt.y - ag.pos.y;
        const dz = tgt.z - ag.pos.z;
        const dist = Math.hypot(dx, dz);
        const spd = ag.speed * 1.15;
        ag.currSpeed = spd;

        if (dist < 2.5) {
          if (ag.state === 'ALIGHTING') {
            ag.state = 'TRANSIT';
            const gn = tgt.groundNode;
            const matching = od_routes.filter((r) => r.path[0] === gn);
            ag.route = matching.length > 0 ? matching[Math.floor(rng() * matching.length)] : od_routes[0];
            ag.stepIdx = 0;
            ag.t = 0;
          } else {
            // Arrived at train platform (BOARDING) or shop door (ENTERING_SHOP) -> indoor/train dwell buffer
            ag.state = 'DWELL';
            ag.isHidden = true;
            ag.dwellTimer = 4.0 + rng() * 6.0;
          }
        } else {
          const dirX = dx / dist;
          const dirZ = dz / dist;
          ag.vx = dirX * spd;
          ag.vz = dirZ * spd;
          ag.pos.x += ag.vx * stepDt;
          ag.pos.z += ag.vz * stepDt;
          ag.pos.y += (dy / Math.max(dist, 1.0)) * spd * stepDt;
          ag.lastKnownPos.copy(ag.pos);

          positions[i * 3] = ag.pos.x;
          positions[i * 3 + 1] = ag.pos.y;
          positions[i * 3 + 2] = ag.pos.z;
          intensities[i] = 1.0;

          flowPos[i * 6] = ag.pos.x;
          flowPos[i * 6 + 1] = ag.pos.y;
          flowPos[i * 6 + 2] = ag.pos.z;
          flowPos[i * 6 + 3] = ag.pos.x - dirX * 3.5;
          flowPos[i * 6 + 4] = ag.pos.y;
          flowPos[i * 6 + 5] = ag.pos.z - dirZ * 3.5;
        }
        continue;
      }

      // TRANSIT state along OD route
      const path = ag.route.path;
      const fromId = path[ag.stepIdx];
      const toId = path[Math.min(ag.stepIdx + 1, path.length - 1)];
      const a = nodeMap.get(fromId);
      const b = nodeMap.get(toId);
      if (!a || !b) continue;

      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segLen = Math.hypot(dx, dz) || 1.0;
      const dirX = dx / segLen;
      const dirZ = dz / segLen;

      if (ag.dwellTimer > 0) {
        ag.dwellTimer -= stepDt;
        ag.currSpeed = 0;
        ag.vx = 0;
        ag.vz = 0;
        intensities[i] = 1.0;
      } else {
        const jitter = 1.0 + 0.16 * Math.sin(timeSec * 1.8 + ag.phaseJitter);
        const spd = ag.speed * jitter;
        ag.currSpeed = spd;
        ag.vx = dirX * spd;
        ag.vz = dirZ * spd;
        ag.t += (spd / segLen) * stepDt;
        const baseInt = b.hub ? 0.85 : 0.45;
        intensities[i] = isNear ? Math.min(1.0, baseInt + 0.35) : baseInt * 0.72;

        if (ag.t >= 1.0) {
          ag.t = 0.0;
          if (rng() < (b.dwell || 0.5)) {
            ag.dwellTimer = 0.7 + rng() * 2.0;
          }
          if (ag.stepIdx + 1 < path.length - 1) {
            ag.stepIdx += 1;
          } else {
            // Chance to board train if at station hub, or start new OD route
            if ((b.id === 'N_STATION_C' || b.id === 'N_DENKIGAI_E') && platforms.length > 0 && rng() < 0.35) {
              const plt = platforms[Math.floor(rng() * platforms.length)];
              ag.state = 'BOARDING';
              ag.subTarget = { x: plt.x, y: plt.y, z: plt.z };
            } else {
              ag.route = pickWeightedRoute();
              ag.stepIdx = 0;
            }
          }
        }
      }

      const na = nodeMap.get(ag.route.path[ag.stepIdx]);
      const nb = nodeMap.get(ag.route.path[Math.min(ag.stepIdx + 1, ag.route.path.length - 1)]);
      const sdx = nb.x - na.x;
      const sdz = nb.z - na.z;
      const slen = Math.hypot(sdx, sdz) || 1.0;
      const nx = -sdz / slen;
      const nz = sdx / slen;

      const px = na.x + sdx * ag.t + nx * ag.lateral;
      const pz = na.z + sdz * ag.t + nz * ag.lateral;
      const py = terrainHeightAt(px, pz) + 0.65;

      ag.pos.set(px, py, pz);
      ag.lastKnownPos.copy(ag.pos);

      // Capped shop entrance diversion & rate-limited event log
      if (shops.length > 0 && activeDwellCount < MAX_DWELL_CAP && ag.dwellTimer <= 0 && rng() < 0.00035) {
        const sh = shops[Math.floor(rng() * shops.length)];
        if (Math.hypot(px - sh.x, pz - sh.z) < 42.0) {
          ag.state = 'ENTERING_SHOP';
          ag.subTarget = { x: sh.x, y: sh.y, z: sh.z };
          activeDwellCount++;
          if (timeSec - lastEventLogTime > 4.5) {
            lastEventLogTime = timeSec;
            recentEventMsg = `SHOP_IN ${ag.id} -> ${sh.id}`;
          }
        }
      }

      positions[i * 3] = px;
      positions[i * 3 + 1] = py;
      positions[i * 3 + 2] = pz;

      const tailLen = ag.dwellTimer > 0 ? 0.9 : 5.8;
      flowPos[i * 6] = px;
      flowPos[i * 6 + 1] = py;
      flowPos[i * 6 + 2] = pz;
      flowPos[i * 6 + 3] = px - (sdx / slen) * tailLen;
      flowPos[i * 6 + 4] = py;
      flowPos[i * 6 + 5] = pz - (sdz / slen) * tailLen;
    }
    posAttr.needsUpdate = true;
    intAttr.needsUpdate = true;
    flowAttr.needsUpdate = true;
  }

  function getAgentInfo(idx) {
    const ag = agents[((idx % count) + count) % count];
    const mag = Math.hypot(ag.vx, ag.vz);
    const p = ag.isHidden ? ag.lastKnownPos : ag.pos;
    const gY = terrainHeightAt(p.x, p.z);
    return {
      id: ag.id,
      position: p,
      speed: ag.currSpeed,
      state: ag.isHidden ? 'LAST_KNOWN' : ag.state,
      isHidden: ag.isHidden,
      heading: mag > 0.05 ? { x: ag.vx / mag, z: ag.vz / mag } : { x: 0, z: -1 },
      groundGap: p.y - gY,
      odLabel: `${ag.route?.origin || 'AKB'}→${ag.route?.dest || 'AKB'}`,
      totalDwellSec: ag.totalDwellSec,
      lastKnownRecoveries: ag.lastKnownRecoveries,
      visitedNodes: ag.visitedNodes.slice(-4),
    };
  }

  function getNearbyEnv(pos, signals = []) {
    if (!pos) return null;
    let c50 = 0;
    let c150 = 0;
    for (let i = 0; i < count; i++) {
      if (agents[i].isHidden) continue;
      const d = Math.hypot(positions[i * 3] - pos.x, positions[i * 3 + 2] - pos.z);
      if (d <= 50) c50++;
      if (d <= 150) c150++;
    }
    let nearSig = null;
    let minSigD = Infinity;
    for (const s of signals) {
      const d = Math.hypot(s.x - pos.x, s.z - pos.z);
      if (d < minSigD) { minSigD = d; nearSig = { id: s.id, phase: s.nsPhase, dist: d }; }
    }
    let nearPoi = null;
    let minPoiD = Infinity;
    const pois = [...shops, ...gates, ...platforms];
    for (const p of pois) {
      const d = Math.hypot(p.x - pos.x, p.z - pos.z);
      if (d < minPoiD) { minPoiD = d; nearPoi = { id: p.id, dist: d, x: p.x, y: p.y, z: p.z }; }
    }
    return { c50, c150, nearSig, nearPoi, pois };
  }

  function popEvent() {
    const msg = recentEventMsg;
    recentEventMsg = '';
    return msg;
  }

  function getSectorFlowStats(centerX, centerZ, radius = 350) {
    let inSector = 0;
    let sumVx = 0;
    let sumVz = 0;
    for (let i = 0; i < count; i++) {
      if (agents[i].isHidden) continue;
      const px = positions[i * 3];
      const pz = positions[i * 3 + 2];
      if (Math.hypot(px - centerX, pz - centerZ) <= radius) {
        inSector += 1;
        sumVx += agents[i].vx;
        sumVz += agents[i].vz;
      }
    }
    return {
      count: inSector,
      meanVx: inSector > 0 ? sumVx / inSector : 0,
      meanVz: inSector > 0 ? sumVz / inSector : 0,
    };
  }

  function setTargetTiers(lockedIdx, watchIndices = []) {
    tiers.fill(0.40);
    for (let i = 0; i < watchIndices.length; i++) {
      const wi = watchIndices[i];
      if (wi >= 0 && wi < count) tiers[wi] = 0.70;
    }
    if (lockedIdx >= 0 && lockedIdx < count) tiers[lockedIdx] = 1.00;
    tierAttr.needsUpdate = true;
  }

  function setGain(gain) {
    pedMaterial.uniforms.uPedGain.value = gain;
    flowMat.opacity = gain >= 1.0 ? 0.78 : 0.24;
  }

  update(0.016, 0.0);

  return { group, points, update, setGain, setTargetTiers, getSectorFlowStats, getAgentInfo, getNearbyEnv, triggerTrainArrival, popEvent, positions, count, nodes, shops };
}

/**
 * Build Signalized Vehicle Traffic (`VEH_TRAFFIC`) with 3D signal indicators,
 * stop-line braking, inter-vehicle headway clamping, and red-light queueing.
 */
export function buildVehicleSystem(agentsData, terrainHeightAt) {
  const { lanes, signals } = agentsData.vehicle_network;
  const count = agentsData.metadata.vehicle_count || 220;
  const rng = mulberry32((agentsData.metadata.seed || 20261230) + 77);

  const laneCurves = lanes.map((l) => {
    const pts = l.points_3d.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    const curve = new THREE.CatmullRomCurve3(pts, false, 'linear');
    const isNS = Math.abs(pts[pts.length - 1].z - pts[0].z) > Math.abs(pts[pts.length - 1].x - pts[0].x);
    return {
      id: l.id,
      speed: l.speed || 14.0,
      isNS,
      curve,
      length: curve.getLength() || 100.0,
    };
  });

  const vehGeo = new THREE.BoxGeometry(2.4, 1.6, 4.8);
  const vehMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.96 });
  const instancedMesh = new THREE.InstancedMesh(vehGeo, vehMat, count);
  instancedMesh.name = 'VEH_INSTANCES';
  instancedMesh.frustumCulled = false;

  // Altitude-invariant headlight/beacon points (`sizeAttenuation: false`) to prevent sub-pixel collapse at ALT 400..2258m
  const markerPositions = new Float32Array(count * 3);
  const markerGeo = new THREE.BufferGeometry();
  const markerAttr = new THREE.BufferAttribute(markerPositions, 3);
  markerAttr.setUsage(THREE.DynamicDrawUsage);
  markerGeo.setAttribute('position', markerAttr);
  const markerMat = new THREE.PointsMaterial({
    color: 0xfde047,
    size: 4.5,
    sizeAttenuation: false,
    transparent: true,
    opacity: 0.95,
    depthTest: true,
  });
  const markerPoints = new THREE.Points(markerGeo, markerMat);
  markerPoints.name = 'VEH_MARKERS';
  markerPoints.frustumCulled = false;

  const trailPositions = new Float32Array(count * 6);
  const trailGeo = new THREE.BufferGeometry();
  const trailAttr = new THREE.BufferAttribute(trailPositions, 3);
  trailAttr.setUsage(THREE.DynamicDrawUsage);
  trailGeo.setAttribute('position', trailAttr);
  const trailMat = new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.85 });
  const trailLines = new THREE.LineSegments(trailGeo, trailMat);
  trailLines.name = 'VEH_TRAILS';
  trailLines.frustumCulled = false;

  // 3D Signal Phase Indicators (`THREE.Points` with vertexColors)
  const sigCount = signals.length;
  const sigPos = new Float32Array(sigCount * 3);
  const sigCol = new Float32Array(sigCount * 3);
  for (let i = 0; i < sigCount; i++) {
    sigPos[i * 3] = signals[i].x;
    sigPos[i * 3 + 1] = signals[i].y ?? terrainHeightAt(signals[i].x, signals[i].z) + 5.0;
    sigPos[i * 3 + 2] = signals[i].z;
  }
  const sigGeo = new THREE.BufferGeometry();
  sigGeo.setAttribute('position', new THREE.BufferAttribute(sigPos, 3));
  const sigColAttr = new THREE.BufferAttribute(sigCol, 3);
  sigColAttr.setUsage(THREE.DynamicDrawUsage);
  sigGeo.setAttribute('color', sigColAttr);
  const sigPoints = new THREE.Points(
    sigGeo,
    new THREE.PointsMaterial({ size: 8.5, vertexColors: true, sizeAttenuation: true })
  );
  sigPoints.name = 'SIGNAL_INDICATORS';

  const group = new THREE.Group();
  group.name = 'VEH_TRAFFIC';
  group.add(instancedMesh);
  group.add(markerPoints);
  group.add(trailLines);
  group.add(sigPoints);

  const signalStates = signals.map((s) => ({
    id: s.id,
    x: s.x,
    z: s.z,
    offset: s.phase_offset || 0,
    nsPhase: 'GREEN', // 'GREEN' | 'YELLOW' | 'RED'
    ewPhase: 'RED',
  }));

  const vehicles = new Array(count);
  for (let i = 0; i < count; i++) {
    const laneIdx = i % laneCurves.length;
    vehicles[i] = {
      id: `VEH_${String(i).padStart(4, '0')}`,
      laneIdx,
      t: rng(),
      currSpeed: 12.0,
      speedFactor: 0.85 + rng() * 0.35,
      position: new THREE.Vector3(),
      state: 'MOVING',
    };
  }

  // Pre-group vehicle indices per lane for zero-allocation headway clamping
  const laneBuckets = laneCurves.map(() => []);
  for (let i = 0; i < count; i++) laneBuckets[vehicles[i].laneIdx].push(i);

  const dummy = new THREE.Object3D();
  const pCurr = new THREE.Vector3();
  const pPrev = new THREE.Vector3();
  const pAhead = new THREE.Vector3();

  function updateSignals(timeSec) {
    const cycle = 16.0;
    for (let i = 0; i < sigCount; i++) {
      const st = signalStates[i];
      const ph = (timeSec + st.offset) % cycle;
      if (ph < 7.0) {
        st.nsPhase = 'GREEN';
        st.ewPhase = 'RED';
        sigCol[i * 3] = 0.2; sigCol[i * 3 + 1] = 0.95; sigCol[i * 3 + 2] = 0.5;
      } else if (ph < 8.5) {
        st.nsPhase = 'YELLOW';
        st.ewPhase = 'RED';
        sigCol[i * 3] = 0.98; sigCol[i * 3 + 1] = 0.78; sigCol[i * 3 + 2] = 0.1;
      } else if (ph < 14.5) {
        st.nsPhase = 'RED';
        st.ewPhase = 'GREEN';
        sigCol[i * 3] = 0.96; sigCol[i * 3 + 1] = 0.25; sigCol[i * 3 + 2] = 0.25;
      } else {
        st.nsPhase = 'RED';
        st.ewPhase = 'YELLOW';
        sigCol[i * 3] = 0.98; sigCol[i * 3 + 1] = 0.78; sigCol[i * 3 + 2] = 0.1;
      }
    }
    sigColAttr.needsUpdate = true;
  }

  function update(dt, timeSec, camAlt = 220.0) {
    updateSignals(timeSec);
    const vehScale = Math.max(1.0, Math.min(4.2, camAlt / 220.0));
    let movingCount = 0;
    let stoppedCount = 0;

    // Sort each lane bucket by `t` so headway clamping is O(N) with small per-lane count
    for (let lIdx = 0; lIdx < laneBuckets.length; lIdx++) {
      const bucket = laneBuckets[lIdx];
      bucket.sort((a, b) => vehicles[a].t - vehicles[b].t);
      const lc = laneCurves[lIdx];

      for (let bi = 0; bi < bucket.length; bi++) {
        const idx = bucket[bi];
        const v = vehicles[idx];
        const aheadIdx = bucket[(bi + 1) % bucket.length];
        const vAhead = vehicles[aheadIdx];

        lc.curve.getPointAt(v.t, pCurr);
        lc.curve.getPointAt(Math.min(1.0, v.t + 0.005), pAhead);
        const dirX = pAhead.x - pCurr.x;
        const dirZ = pAhead.z - pCurr.z;

        // 1. Check signal stop-line ahead
        let targetSpeed = lc.speed * v.speedFactor;
        let stoppedBySignal = false;
        for (const st of signalStates) {
          const activePhase = lc.isNS ? st.nsPhase : st.ewPhase;
          if (activePhase === 'GREEN') continue;
          const dx = st.x - pCurr.x;
          const dz = st.z - pCurr.z;
          const dist = Math.hypot(dx, dz);
          const aheadDot = dx * dirX + dz * dirZ;
          if (aheadDot > 0 && dist > 14.0 && dist < 44.0) {
            targetSpeed = 0.0;
            stoppedBySignal = true;
            break;
          }
        }

        // 2. Headway clamping behind ahead vehicle on same lane
        let dtAhead = vAhead.t - v.t;
        if (dtAhead <= 0) dtAhead += 1.0;
        const gapMeters = dtAhead * lc.length;
        if (bucket.length > 1 && gapMeters < 11.5) {
          targetSpeed = 0.0;
        }

        // Smooth acceleration/deceleration
        const accel = targetSpeed < v.currSpeed ? 14.0 : 7.0;
        v.currSpeed += (targetSpeed - v.currSpeed) * Math.min(1.0, accel * dt);
        v.state = v.currSpeed < 0.8 ? (stoppedBySignal ? 'RED_WAIT' : 'QUEUED') : 'MOVING';
        if (v.state === 'MOVING') movingCount++;
        else stoppedCount++;

        const ds = (v.currSpeed * dt) / lc.length;
        v.t = (v.t + ds) % 1.0;

        lc.curve.getPointAt(v.t, pCurr);
        const onBridge = Math.abs(pCurr.z - (260.0 + 0.12 * pCurr.x)) < 36.0;
        const yOffset = onBridge ? 2.6 : 1.25;
        pCurr.y = terrainHeightAt(pCurr.x, pCurr.z) + yOffset;
        const tBack = Math.max(0.0, v.t - 0.012);
        lc.curve.getPointAt(tBack, pPrev);
        pPrev.y = terrainHeightAt(pPrev.x, pPrev.z) + yOffset;

        v.position.copy(pCurr);

        dummy.position.copy(pCurr);
        dummy.scale.set(vehScale, vehScale, vehScale);
        dummy.lookAt(pCurr.x + (pCurr.x - pPrev.x), pCurr.y, pCurr.z + (pCurr.z - pPrev.z));
        dummy.updateMatrix();
        instancedMesh.setMatrixAt(idx, dummy.matrix);

        markerPositions[idx * 3] = pCurr.x;
        markerPositions[idx * 3 + 1] = pCurr.y + 1.2 * vehScale;
        markerPositions[idx * 3 + 2] = pCurr.z;

        trailPositions[idx * 6] = pCurr.x;
        trailPositions[idx * 6 + 1] = pCurr.y + 0.4;
        trailPositions[idx * 6 + 2] = pCurr.z;
        trailPositions[idx * 6 + 3] = pPrev.x;
        trailPositions[idx * 6 + 4] = pPrev.y + 0.4;
        trailPositions[idx * 6 + 5] = pPrev.z;
      }
    }

    instancedMesh.instanceMatrix.needsUpdate = true;
    markerAttr.needsUpdate = true;
    trailAttr.needsUpdate = true;
    lastStats.moving = movingCount;
    lastStats.stopped = stoppedCount;
  }

  const lastStats = { moving: count, stopped: 0, total: count };

  function setGain(gain) {
    vehMat.opacity = gain >= 1.0 ? 0.96 : 0.35;
    markerMat.opacity = gain >= 1.0 ? 0.95 : 0.30;
    trailMat.opacity = gain >= 1.0 ? 0.85 : 0.25;
  }

  function getVehicleInfo(idx) {
    const v = vehicles[((idx % count) + count) % count];
    return { id: v.id, position: v.position, speed: v.currSpeed, state: v.state };
  }

  update(0.016, 0.0, 220.0);

  return { group, update, setGain, getVehicleInfo, getTrafficStats: () => lastStats, getSignalStates: () => signalStates, vehicles, signals: signalStates, count };
}

/**
 * Build Akihabara Station Architectural Approximation (`STATION_AKIBA`) in 2 draw calls.
 */
export function buildStationGroup(stationData) {
  const group = new THREE.Group();
  group.name = 'STATION_AKIBA';

  const facePos = [];
  const edgePos = [];

  for (const s of stationData.structures) {
    const hw = s.w * 0.5;
    const hd = s.d * 0.5;
    const y0 = s.y;
    const y1 = s.y + s.h;
    const corners = [
      [s.x - hw, s.z - hd],
      [s.x + hw, s.z - hd],
      [s.x + hw, s.z + hd],
      [s.x - hw, s.z + hd],
    ];
    for (let i = 0; i < 4; i++) {
      const [x0, z0] = corners[i];
      const [x1, z1] = corners[(i + 1) % 4];
      edgePos.push(x0, y0, z0, x1, y0, z1);
      edgePos.push(x0, y1, z0, x1, y1, z1);
      edgePos.push(x0, y0, z0, x0, y1, z0);

      facePos.push(x0, y0, z0, x1, y0, z1, x1, y1, z1);
      facePos.push(x0, y0, z0, x1, y1, z1, x0, y1, z0);
    }
    // Top roof slab
    facePos.push(
      corners[0][0], y1, corners[0][1],
      corners[2][0], y1, corners[2][1],
      corners[1][0], y1, corners[1][1],
      corners[0][0], y1, corners[0][1],
      corners[3][0], y1, corners[3][1],
      corners[2][0], y1, corners[2][1]
    );
  }

  const faceGeo = new THREE.BufferGeometry();
  faceGeo.setAttribute('position', new THREE.Float32BufferAttribute(facePos, 3));
  group.add(
    new THREE.Mesh(
      faceGeo,
      new THREE.MeshBasicMaterial({ color: 0x082f49, transparent: true, opacity: 0.34, side: THREE.DoubleSide })
    )
  );

  const edgeGeo = new THREE.BufferGeometry();
  edgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(edgePos, 3));
  group.add(
    new THREE.LineSegments(
      edgeGeo,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.78 })
    )
  );

  return group;
}

/**
 * Build Kanda River (`RIVER_KANDA`, 3 draw calls) and Street/Park Trees (`TREES_CANOPY`, 2 draw calls).
 */
export function buildEnvironmentGroup(envData) {
  const riverGroup = new THREE.Group();
  riverGroup.name = 'RIVER_KANDA';

  const { left_bank, right_bank, piers } = envData.river;
  const waterPos = [];
  const bankPos = [];

  for (let i = 0; i < left_bank.length - 1; i++) {
    const l0 = left_bank[i];
    const l1 = left_bank[i + 1];
    const r0 = right_bank[i];
    const r1 = right_bank[i + 1];
    waterPos.push(l0[0], l0[1], l0[2], r0[0], r0[1], r0[2], r1[0], r1[1], r1[2]);
    waterPos.push(l0[0], l0[1], l0[2], r1[0], r1[1], r1[2], l1[0], l1[1], l1[2]);

    bankPos.push(l0[0], l0[1] + 0.35, l0[2], l1[0], l1[1] + 0.35, l1[2]);
    bankPos.push(r0[0], r0[1] + 0.35, r0[2], r1[0], r1[1] + 0.35, r1[2]);
  }

  const waterGeo = new THREE.BufferGeometry();
  waterGeo.setAttribute('position', new THREE.Float32BufferAttribute(waterPos, 3));
  riverGroup.add(
    new THREE.Mesh(
      waterGeo,
      new THREE.MeshBasicMaterial({ color: 0x064e6b, transparent: true, opacity: 0.55, side: THREE.DoubleSide })
    )
  );

  const bankGeo = new THREE.BufferGeometry();
  bankGeo.setAttribute('position', new THREE.Float32BufferAttribute(bankPos, 3));
  riverGroup.add(
    new THREE.LineSegments(
      bankGeo,
      new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.65 })
    )
  );

  // Bridge piers
  const pierPos = [];
  for (const p of piers) {
    const hw = p.w * 0.5;
    const hd = p.d * 0.5;
    const y0 = p.y - 2.0;
    const y1 = p.y + 3.0;
    const c = [[p.x - hw, p.z - hd], [p.x + hw, p.z - hd], [p.x + hw, p.z + hd], [p.x - hw, p.z + hd]];
    for (let i = 0; i < 4; i++) {
      const a = c[i];
      const b = c[(i + 1) % 4];
      pierPos.push(a[0], y0, a[1], b[0], y0, b[1]);
      pierPos.push(a[0], y1, a[1], b[0], y1, b[1]);
      pierPos.push(a[0], y0, a[1], a[0], y1, a[1]);
    }
  }
  const pierGeo = new THREE.BufferGeometry();
  pierGeo.setAttribute('position', new THREE.Float32BufferAttribute(pierPos, 3));
  riverGroup.add(
    new THREE.LineSegments(
      pierGeo,
      new THREE.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.65 })
    )
  );

  // Trees (`TREES_CANOPY`: 2 InstancedMeshes = canopy + trunk)
  const treesGroup = new THREE.Group();
  treesGroup.name = 'TREES_CANOPY';
  const trees = envData.trees || [];

  const canopyGeo = new THREE.OctahedronGeometry(3.2, 0);
  const canopyMat = new THREE.MeshBasicMaterial({ color: 0x14b8a6, wireframe: true, transparent: true, opacity: 0.62 });
  const canopyInst = new THREE.InstancedMesh(canopyGeo, canopyMat, trees.length);

  const trunkGeo = new THREE.CylinderGeometry(0.35, 0.45, 3.2, 5);
  const trunkMat = new THREE.MeshBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.7 });
  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);

  const dummy = new THREE.Object3D();
  for (let i = 0; i < trees.length; i++) {
    const tr = trees[i];
    const s = tr.s || 1.0;
    dummy.position.set(tr.x, tr.y + 4.4 * s, tr.z);
    dummy.scale.set(s, s * 1.15, s);
    dummy.updateMatrix();
    canopyInst.setMatrixAt(i, dummy.matrix);

    dummy.position.set(tr.x, tr.y + 1.6 * s, tr.z);
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);
  }
  canopyInst.instanceMatrix.needsUpdate = true;
  trunkInst.instanceMatrix.needsUpdate = true;
  treesGroup.add(canopyInst);
  treesGroup.add(trunkInst);

  return { riverGroup, treesGroup };
}

/**
 * Build Multi-Car Train Formations with Station Stop/Depart Events (`onStationStop`).
 */
export function buildTrainSystem(railData, onStationStop = null) {
  const tracks = [];
  for (const line of railData.lines) {
    const pts = line.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    if (pts.length < 2) continue;
    const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.2);
    const len = curve.getLength() || 1000;
    tracks.push({ id: line.id, curve, len, color: line.color });
  }

  const trainsPerTrack = 2;
  const carsPerTrain = 4;
  const leadCount = tracks.length * trainsPerTrack * 2;
  const midCount = tracks.length * trainsPerTrack * (carsPerTrain - 2);

  const carGeo = new THREE.BoxGeometry(2.9, 3.2, 16.0);
  const leadMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.92 });
  const midMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 });

  const leadInst = new THREE.InstancedMesh(carGeo, leadMat, leadCount);
  const midInst = new THREE.InstancedMesh(carGeo, midMat, midCount);
  leadInst.frustumCulled = false;
  midInst.frustumCulled = false;

  const group = new THREE.Group();
  group.name = 'TRAIN_FORMATIONS';
  group.add(leadInst);
  group.add(midInst);

  const trains = [];
  for (let ti = 0; ti < tracks.length; ti++) {
    for (let k = 0; k < trainsPerTrack; k++) {
      trains.push({
        trackIdx: ti,
        t: (k * 0.5 + ti * 0.13) % 1.0,
        speed: 19.0 + (ti % 3) * 3.0,
        stopTimer: 0.0,
        stopCooldown: 0.0,
      });
    }
  }

  const dummy = new THREE.Object3D();
  const p = new THREE.Vector3();
  const pAhead = new THREE.Vector3();
  const tan0 = new THREE.Vector3();
  const tan1 = new THREE.Vector3();

  function update(dt) {
    let lIdx = 0;
    let mIdx = 0;

    for (const tr of trains) {
      const tk = tracks[tr.trackIdx];
      if (tr.stopCooldown > 0) tr.stopCooldown -= dt;

      if (tr.stopTimer > 0) {
        tr.stopTimer -= dt;
      } else {
        tr.t = (tr.t + (tr.speed * dt) / tk.len) % 1.0;
        tk.curve.getPointAt(tr.t, p);
        if (tr.stopCooldown <= 0 && Math.abs(p.x) < 62 && Math.abs(p.z) < 42) {
          tr.stopTimer = 3.2;
          tr.stopCooldown = 16.0;
          if (onStationStop) onStationStop(tk.id);
        }
      }

      const carSpacingT = 18.0 / tk.len;
      for (let c = 0; c < carsPerTrain; c++) {
        const ct = (tr.t - c * carSpacingT + 1.0) % 1.0;
        const ctAhead = Math.min(1.0, ct + 0.005);
        tk.curve.getPointAt(ct, p);
        tk.curve.getPointAt(ctAhead, pAhead);

        tk.curve.getTangentAt(ct, tan0);
        tk.curve.getTangentAt(Math.max(0.0, ct - 0.01), tan1);
        const crossY = tan1.x * tan0.z - tan1.z * tan0.x;
        const cantRoll = Math.max(-0.14, Math.min(0.14, crossY * 3.5));

        dummy.position.set(p.x, p.y + 1.6, p.z);
        dummy.lookAt(pAhead.x, pAhead.y + 1.6, pAhead.z);
        dummy.rotateZ(cantRoll);
        dummy.updateMatrix();

        if (c === 0 || c === carsPerTrain - 1) {
          leadInst.setMatrixAt(lIdx++, dummy.matrix);
        } else {
          midInst.setMatrixAt(mIdx++, dummy.matrix);
        }
      }
    }
    leadInst.instanceMatrix.needsUpdate = true;
    midInst.instanceMatrix.needsUpdate = true;
  }

  update(0.016);
  return { group, update, carCount: leadCount + midCount };
}

/**
 * 3D Lock-On Target Marker: circumscribed ring + vertical beacon + 28-pt ring-buffer trail.
 */
export function buildLockOnMarker() {
  const group = new THREE.Group();
  group.name = 'LOCKON_MARKER';

  const coreSphere = new THREE.Mesh(
    new THREE.SphereGeometry(1.3, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.98, depthTest: false })
  );
  coreSphere.renderOrder = 1000;

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(4.2, 6.0, 24),
    new THREE.MeshBasicMaterial({ color: 0xef4444, side: THREE.DoubleSide, transparent: true, opacity: 0.92, depthTest: false })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.renderOrder = 999;

  const beaconGeo = new THREE.BufferGeometry();
  beaconGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 90, 0], 3));
  const beacon = new THREE.Line(
    beaconGeo,
    new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.9, depthTest: false })
  );
  beacon.renderOrder = 999;

  const distRing15 = new THREE.Mesh(
    new THREE.RingGeometry(14.6, 15.2, 36),
    new THREE.MeshBasicMaterial({ color: 0x22d3ee, side: THREE.DoubleSide, transparent: true, opacity: 0.35, depthTest: false })
  );
  distRing15.rotation.x = -Math.PI / 2;
  distRing15.renderOrder = 997;

  const distRing35 = new THREE.Mesh(
    new THREE.RingGeometry(34.5, 35.1, 48),
    new THREE.MeshBasicMaterial({ color: 0x0891b2, side: THREE.DoubleSide, transparent: true, opacity: 0.24, depthTest: false })
  );
  distRing35.rotation.x = -Math.PI / 2;
  distRing35.renderOrder = 997;

  const vecGeo = new THREE.BufferGeometry();
  const vecPts = new Float32Array(6);
  const vecAttr = new THREE.BufferAttribute(vecPts, 3);
  vecAttr.setUsage(THREE.DynamicDrawUsage);
  vecGeo.setAttribute('position', vecAttr);
  const vecLine = new THREE.Line(
    vecGeo,
    new THREE.LineBasicMaterial({ color: 0xfde047, transparent: true, opacity: 0.9, depthTest: false })
  );
  vecLine.renderOrder = 999;

  const markerPivot = new THREE.Group();
  markerPivot.add(coreSphere);
  markerPivot.add(ring);
  markerPivot.add(distRing15);
  markerPivot.add(distRing35);
  markerPivot.add(beacon);
  markerPivot.add(vecLine);
  group.add(markerPivot);

  // Thin correlation lines to up to 4 nearest shop/gate/platform nodes
  const corrMax = 4;
  const corrPts = new Float32Array(corrMax * 6);
  const corrGeo = new THREE.BufferGeometry();
  const corrAttr = new THREE.BufferAttribute(corrPts, 3);
  corrAttr.setUsage(THREE.DynamicDrawUsage);
  corrGeo.setAttribute('position', corrAttr);
  const corrLines = new THREE.LineSegments(
    corrGeo,
    new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.32, depthTest: false })
  );
  corrLines.frustumCulled = false;
  corrLines.renderOrder = 996;
  group.add(corrLines);

  const trailLen = 32;
  const trailPts = new Float32Array(trailLen * 3);
  const trailCols = new Float32Array(trailLen * 3);
  for (let i = 0; i < trailLen; i++) {
    const k = 1.0 - i / (trailLen - 1);
    trailCols[i * 3] = 0.98 * k + 0.08 * (1 - k);
    trailCols[i * 3 + 1] = 0.65 * k + 0.72 * (1 - k);
    trailCols[i * 3 + 2] = 0.08 * k + 0.92 * (1 - k);
  }
  const trailGeo = new THREE.BufferGeometry();
  const trailAttr = new THREE.BufferAttribute(trailPts, 3);
  trailAttr.setUsage(THREE.DynamicDrawUsage);
  trailGeo.setAttribute('position', trailAttr);
  trailGeo.setAttribute('color', new THREE.BufferAttribute(trailCols, 3));
  const trailLine = new THREE.Line(
    trailGeo,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.88, depthTest: false })
  );
  trailLine.renderOrder = 998;
  trailLine.frustumCulled = false;
  group.add(trailLine);

  let lastSampleTime = -1;
  let initialized = false;

  function resetTrail(pos) {
    for (let i = 0; i < trailLen; i++) {
      trailPts[i * 3] = pos.x;
      trailPts[i * 3 + 1] = pos.y + 0.5;
      trailPts[i * 3 + 2] = pos.z;
    }
    trailAttr.needsUpdate = true;
    initialized = true;
  }

  function update(pos, timeSec, visible, heading = null, pois = null) {
    group.visible = visible;
    if (!visible || !pos) return;
    markerPivot.position.copy(pos);
    ring.rotation.z = timeSec * 1.8;

    // Heading vector arrow
    const hx = heading?.x ?? 0;
    const hz = heading?.z ?? -1;
    vecPts[0] = 0; vecPts[1] = 1.2; vecPts[2] = 0;
    vecPts[3] = hx * 14.0; vecPts[4] = 1.2; vecPts[5] = hz * 14.0;
    vecAttr.needsUpdate = true;

    // Update correlation lines to up to 4 nearby POIs within 180m
    if (pois && pois.length > 0) {
      let cIdx = 0;
      for (let i = 0; i < pois.length && cIdx < corrMax; i++) {
        const p = pois[i];
        const d = Math.hypot(p.x - pos.x, p.z - pos.z);
        if (d <= 180) {
          corrPts[cIdx * 6] = pos.x;
          corrPts[cIdx * 6 + 1] = pos.y + 1.0;
          corrPts[cIdx * 6 + 2] = pos.z;
          corrPts[cIdx * 6 + 3] = p.x;
          corrPts[cIdx * 6 + 4] = (p.y ?? pos.y) + 1.0;
          corrPts[cIdx * 6 + 5] = p.z;
          cIdx++;
        }
      }
      for (; cIdx < corrMax; cIdx++) {
        corrPts[cIdx * 6 + 1] = -999;
        corrPts[cIdx * 6 + 4] = -999;
      }
      corrAttr.needsUpdate = true;
    }

    if (!initialized) {
      resetTrail(pos);
      lastSampleTime = timeSec;
      return;
    }
    if (timeSec - lastSampleTime >= 0.18) {
      lastSampleTime = timeSec;
      for (let i = trailLen - 1; i > 0; i--) {
        trailPts[i * 3] = trailPts[(i - 1) * 3];
        trailPts[i * 3 + 1] = trailPts[(i - 1) * 3 + 1];
        trailPts[i * 3 + 2] = trailPts[(i - 1) * 3 + 2];
      }
      trailPts[0] = pos.x;
      trailPts[1] = pos.y + 0.5;
      trailPts[2] = pos.z;
      trailAttr.needsUpdate = true;
    }
  }

  return { group, update, resetTrail };
}

/**
 * 3D Target-Originated Sonar Ring (`TARGET_SONAR`).
 * Expands concentrically from locked target position (or LAST_KNOWN at lower intensity).
 */
export function buildTargetSonar(sharedUniforms) {
  const group = new THREE.Group();
  group.name = 'TARGET_SONAR';

  const ringGeo = new THREE.RingGeometry(0.92, 1.0, 48);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xe2e8f0,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.rotation.x = -Math.PI / 2;
  group.add(ringMesh);

  let radius = 0.0;
  let active = false;
  let alpha = 0.0;
  let maxRadius = 210.0;
  let cooldown = 3.2;
  let isDimmed = false;

  function ping(originPos, dimmed = false) {
    if (!originPos) return;
    radius = 2.0;
    active = true;
    isDimmed = dimmed;
    alpha = dimmed ? 0.42 : 0.95;
    maxRadius = dimmed ? 120.0 : 210.0;
    group.position.set(originPos.x, originPos.y + 0.8, originPos.z);
    sharedUniforms.uTargetSonarOrigin.value.copy(originPos);
    sharedUniforms.uTargetSonarRadius.value = radius;
    sharedUniforms.uTargetSonarAlpha.value = alpha;
    cooldown = dimmed ? 5.5 : 4.8;
  }

  function update(dt, originPos, isLastKnown, visible = true) {
    group.visible = visible;
    if (!visible || !originPos) {
      sharedUniforms.uTargetSonarAlpha.value = 0.0;
      return { radius: 0, alpha: 0, active: false, dimmed: false, justFired: false };
    }

    let justFired = false;
    cooldown -= dt;
    if (cooldown <= 0 && !active) {
      ping(originPos, isLastKnown);
      justFired = true;
    }

    if (active) {
      const speed = isDimmed ? 48.0 : 92.0;
      radius += speed * dt;
      const norm = radius / maxRadius;
      alpha = Math.max(0.0, (1.0 - norm) * (isDimmed ? 0.42 : 0.95));

      group.position.set(originPos.x, originPos.y + 0.8, originPos.z);
      ringMesh.scale.set(radius, radius, 1.0);
      ringMat.opacity = alpha * 0.65;
      ringMat.color.setHex(isDimmed ? 0xf59e0b : 0x67e8f9);

      sharedUniforms.uTargetSonarOrigin.value.copy(originPos);
      sharedUniforms.uTargetSonarRadius.value = radius;
      sharedUniforms.uTargetSonarAlpha.value = alpha;

      if (radius >= maxRadius) {
        active = false;
        alpha = 0.0;
        ringMat.opacity = 0.0;
        sharedUniforms.uTargetSonarAlpha.value = 0.0;
      }
    }

    return { radius, maxRadius, alpha, active, dimmed: isDimmed, justFired };
  }

  return { group, ping, update };
}

