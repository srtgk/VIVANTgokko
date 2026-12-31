import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  createSharedScanUniforms,
  createTerrainMaterial,
  createBuildingFaceMaterial,
  createBuildingEdgeMaterial,
  createPedestrianMaterial,
} from './shaders.js';
import {
  createTerrainSampler,
  buildTerrainGroup,
  buildRoadsGroup,
  buildBuildingsGroup,
  buildRailGroup,
  buildPedestrianSystem,
  buildVehicleSystem,
  buildStationGroup,
  buildEnvironmentGroup,
  buildTrainSystem,
  buildLockOnMarker,
  buildTargetSonar,
} from './geometry.js';
import { AutoDiveCamera } from './camera.js';
import { BriefingHUD } from './hud.js';
import { CommandPrompt } from './cli.js';
import { FocusMessageWindow } from './msgbox.js';

async function loadJsonWithFallbackPath(filename) {
  for (const base of ['../data', './data']) {
    try {
      const resp = await fetch(`${base}/${filename}`);
      if (resp.ok) return await resp.json();
    } catch {
      // try next path
    }
  }
  throw new Error(`Failed to load ${filename} from ../data or ./data`);
}

function showWebGLBanner(msg) {
  const banner = document.getElementById('webgl-status-banner');
  if (banner) {
    banner.textContent = msg;
    banner.classList.add('visible');
  }
}

function hideWebGLBanner() {
  const banner = document.getElementById('webgl-status-banner');
  if (banner) banner.classList.remove('visible');
}

async function init() {
  const canvas = document.getElementById('webgl-canvas');

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
  } catch (err) {
    showWebGLBanner('WEBGL INITIALIZATION FAILED // HARDWARE ACCELERATION REQUIRED');
    console.error(err);
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(0x020408, 1);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x020408, 0.00062);

  const camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.6, 5000);
  camera.position.set(420, 390, 520);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.maxDistance = 2400;
  controls.minDistance = 28;
  controls.maxPolarAngle = Math.PI * 0.49;

  const [terrainData, buildingsData, roadsData, railData, agentsData, stationData, envData] = await Promise.all([
    loadJsonWithFallbackPath('terrain.json'),
    loadJsonWithFallbackPath('buildings.json'),
    loadJsonWithFallbackPath('roads.json'),
    loadJsonWithFallbackPath('rail.json'),
    loadJsonWithFallbackPath('agents.json'),
    loadJsonWithFallbackPath('station.json'),
    loadJsonWithFallbackPath('environment.json'),
  ]);

  const terrainHeightAt = createTerrainSampler(terrainData);
  const sharedUniforms = createSharedScanUniforms();
  const terrainMat = createTerrainMaterial(sharedUniforms);
  const bldgFaceMat = createBuildingFaceMaterial(sharedUniforms);
  const bldgEdgeMat = createBuildingEdgeMaterial(sharedUniforms);
  const pedMat = createPedestrianMaterial(sharedUniforms);

  const { terrainMesh, contourLines } = buildTerrainGroup(terrainData, terrainMat);
  const roadsGroup = buildRoadsGroup(roadsData, terrainHeightAt);
  const buildingsGroup = buildBuildingsGroup(buildingsData, bldgFaceMat, bldgEdgeMat);
  const stationGroup = buildStationGroup(stationData);
  const { riverGroup, treesGroup } = buildEnvironmentGroup(envData);
  const { railGroup, subNetGroup, pulses } = buildRailGroup(railData);
  const pedSys = buildPedestrianSystem(agentsData, stationData, pedMat, terrainHeightAt);
  const trainSys = buildTrainSystem(railData, (lineId) => pedSys.triggerTrainArrival(lineId));
  const vehSys = buildVehicleSystem(agentsData, terrainHeightAt);
  const lockMarker = buildLockOnMarker();
  const targetSonar = buildTargetSonar(sharedUniforms);

  // Precompute lightweight AABBs for camera building-avoidance
  const buildingBoxes = [];
  for (const b of buildingsData.buildings) {
    const parts = b.parts || [];
    for (const p of parts) {
      const fp = p.footprint;
      if (!fp || fp.length < 3) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [px, pz] of fp) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
      const minY = Number(p.base_y ?? b.base_elevation ?? 0);
      const maxY = minY + Number(p.height ?? 10);
      buildingBoxes.push({ minX, maxX, minZ, maxZ, minY, maxY });
    }
  }

  scene.add(terrainMesh);
  scene.add(contourLines);
  scene.add(roadsGroup);
  scene.add(buildingsGroup);
  scene.add(stationGroup);
  scene.add(riverGroup);
  scene.add(treesGroup);
  scene.add(railGroup);
  scene.add(subNetGroup);
  scene.add(trainSys.group);
  scene.add(pedSys.group);
  scene.add(vehSys.group);
  scene.add(lockMarker.group);
  scene.add(targetSonar.group);

  const layerMap = {
    BLDG: buildingsGroup,
    STN: stationGroup,
    CONTOUR: contourLines,
    ROAD: roadsGroup,
    RVR: riverGroup,
    TREE: treesGroup,
    RAIL: railGroup,
    SUB_NET: subNetGroup,
    PED: pedSys.group,
    VEH: vehSys.group,
  };

  const watchList = agentsData.watch_list || [{ index: 0, id: 'PED_0000', alias: 'SUBJ-01', seed: 1000, risk: 'LOW' }];
  let watchIdx = 0;

  let scanSpeed = 1.0;
  let scanEnabled = true;
  let trackTargetMode = 'PED'; // 'PED' | 'VEH' | 'PULSE' | 'NODE' | 'CLEAR'
  let trackedPedIdx = watchList[0]?.index ?? 0;
  let trackedVehIdx = 0;
  let animFrameId = null;
  let isPaused = false;
  let lastTime = performance.now();

  const msgWin = new FocusMessageWindow();
  const watchIndices = watchList.map((w) => w.index);
  const syncTiers = () => {
    const activePed = trackTargetMode === 'PED' ? trackedPedIdx : -1;
    pedSys.setTargetTiers(activePed, watchIndices);
  };
  syncTiers();

  const handleWatchCommand = (cmd) => {
    if (cmd.action === 'LIST') {
      const summary = watchList.map((w, i) => `[${i}]${w.alias}:${w.id}`).join(' ');
      hud.pushLog('WCH', 'LIST', summary);
      return;
    }
    if (cmd.action === 'NEXT') {
      watchIdx = (watchIdx + 1) % watchList.length;
    } else if (cmd.action === 'SELECT') {
      watchIdx = ((cmd.index || 0) % watchList.length + watchList.length) % watchList.length;
    }
    const subj = watchList[watchIdx];
    trackTargetMode = 'PED';
    trackedPedIdx = subj.index % pedSys.count;
    syncTiers();
    msgWin.resetForTarget();
    lockMarker.resetTrail(pedSys.getAgentInfo(trackedPedIdx).position);
    hud.syncTrackTargetUI('PED');
    hud.pushLog('WCH', subj.alias, `LOCK -> ${subj.id} [${subj.risk}]`);
  };

  const handleTrackCommand = (cmd) => {
    if (cmd.action === 'NEXT') {
      trackTargetMode = 'PED';
      trackedPedIdx = (trackedPedIdx + 1) % pedSys.count;
      syncTiers();
      msgWin.resetForTarget();
      lockMarker.resetTrail(pedSys.getAgentInfo(trackedPedIdx).position);
      hud.syncTrackTargetUI('PED');
    } else if (cmd.action === 'CLEAR') {
      trackTargetMode = 'CLEAR';
      syncTiers();
      msgWin.clear();
      hud.syncTrackTargetUI('');
    } else if (cmd.action === 'PED') {
      trackTargetMode = 'PED';
      trackedPedIdx = (cmd.index || 0) % pedSys.count;
      syncTiers();
      msgWin.resetForTarget();
      lockMarker.resetTrail(pedSys.getAgentInfo(trackedPedIdx).position);
      hud.syncTrackTargetUI('PED');
    } else if (cmd.action === 'VEH') {
      trackTargetMode = 'VEH';
      trackedVehIdx = (cmd.index || 0) % vehSys.count;
      syncTiers();
      msgWin.resetForTarget();
      lockMarker.resetTrail(vehSys.getVehicleInfo(trackedVehIdx).position);
      hud.syncTrackTargetUI('VEH');
    } else if (cmd.action === 'PULSE' || cmd.action === 'NODE') {
      trackTargetMode = cmd.action;
      syncTiers();
      msgWin.resetForTarget();
      hud.syncTrackTargetUI(cmd.action);
    }
  };

  const nodeFocusVec = new THREE.Vector3(
    pedSys.nodes[2]?.x ?? -215,
    pedSys.nodes[2]?.y ?? 5,
    pedSys.nodes[2]?.z ?? 15
  );

  let lastTrackedPos = null;
  let lastTrackedState = 'TRANSIT';

  const autoCam = new AutoDiveCamera(camera, controls, terrainHeightAt, buildingBoxes);

  const applyLayerToggle = (layer, active) => {
    if (layer === 'SCAN_WAVE') {
      scanEnabled = active;
      sharedUniforms.uScanIntensity.value = active ? 1.0 : 0.0;
    } else if (layerMap[layer]) {
      layerMap[layer].visible = active;
    }
  };

  const applyLayerGain = (layer, gain) => {
    if (layer === 'PED') {
      pedSys.setGain(gain);
    } else if (layer === 'VEH') {
      vehSys.setGain(gain);
    }
  };

  const hud = new BriefingHUD({
    onReplay: () => autoCam.replay(),
    onResumeAuto: () => autoCam.resumeAuto(),
    onFreeMove: () => autoCam.enterFreeMove(),
    onToggleLayer: applyLayerToggle,
    onLayerGain: applyLayerGain,
    onTrackTarget: (tgt) => {
      handleTrackCommand({ action: tgt, index: tgt === 'PED' ? trackedPedIdx : trackedVehIdx });
    },
    onTrackNext: () => {
      handleTrackCommand({ action: 'NEXT' });
      hud.pushLog('TRK', 'PED', `LOCK -> PED_${String(trackedPedIdx).padStart(4, '0')}`);
    },
    onWatchNext: () => {
      handleWatchCommand({ action: 'NEXT' });
    },
    onScanSpeed: (spd) => {
      scanSpeed = spd;
      sharedUniforms.uScanSpeed.value = spd;
    },
    onViewMode: (mode) => {
      sharedUniforms.uViewMode.value = mode;
    },
  });

  new CommandPrompt(
    document.getElementById('cli-input'),
    document.getElementById('cli-status'),
    {
      onReplay: () => autoCam.replay(),
      onFreeMove: () => autoCam.enterFreeMove(),
      onViewMode: (mode) => {
        sharedUniforms.uViewMode.value = mode;
        hud.syncViewModeUI(mode);
      },
      onScanSpeed: (spd) => {
        scanSpeed = spd;
        sharedUniforms.uScanSpeed.value = spd;
        hud.syncScanSpeedUI(spd);
      },
      onTrackCommand: handleTrackCommand,
      onWatchCommand: handleWatchCommand,
      onFocusCommand: (cmd) => {
        if (cmd.action === 'HOLD') autoCam.setHoldSec(cmd.sec);
        else if (cmd.action === 'LOCK') autoCam.setFocusLock(cmd.enabled);
      },
      onMsgCommand: (cmd) => {
        if (cmd.action === 'SPEED') msgWin.setSpeed(cmd.ms);
        else if (cmd.action === 'LANG') msgWin.setLang(cmd.lang);
        else if (cmd.action === 'CLEAR') msgWin.clear();
      },
      onSonarPing: () => {
        if (lastTrackedPos) {
          targetSonar.ping(lastTrackedPos, lastTrackedState === 'LAST_KNOWN' || lastTrackedState === 'DWELL');
          hud.triggerSyncPulse('sync');
          hud.pushLog('SNR', 'PING', 'TARGET_SONAR PULSE EMITTED');
        }
      },
      onSeqCommand: (act) => {
        if (act === 'START') autoCam.replay();
        else if (act === 'STOP') autoCam.stopSequence();
        else if (act === 'HOP') autoCam.triggerHop();
      },
      onToggleLayer: (layer, active) => {
        applyLayerToggle(layer, active);
        hud.syncLayerUI(layer, active);
      },
      onLayerGain: (layer, gain) => {
        applyLayerGain(layer, gain);
        hud.syncLayerGainUI(layer, gain);
      },
      onLog: (tag, sec, msg) => hud.pushLog(tag, sec, msg),
    }
  );

  autoCam.onHopTarget = () => {
    handleWatchCommand({ action: 'NEXT' });
  };

  autoCam.onPhaseChange = (phase) => {
    hud.setPhase(phase);
    const lvl = phase === 'FPS' || phase === 'HOP' ? 'WARN' : 'INFO';
    hud.pushLog('CAM', 'AKB-0C', `SEQ -> ${phase}`, lvl);
  };
  hud.setPhase(autoCam.phase);
  hud.pushLog(
    'SYS',
    'AKB-0C',
    `VTX=${buildingsGroup.userData.vertexCount} PED=${pedSys.count} VEH=${vehSys.count}`
  );

  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.key === 'r' || e.key === 'R') {
      autoCam.replay();
      hud.pushLog('SYS', 'AKB-0C', 'REPLAY SEQUENCE [KEY:R]');
    } else if (e.key === 'h' || e.key === 'H') {
      hud.toggleVisibility();
    } else if (e.key === 'f' || e.key === 'F') {
      autoCam.enterFreeMove();
      hud.pushLog('NAV', 'AKB-0C', 'FREE_MOVE ENGAGED [KEY:F]');
    }
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    isPaused = true;
    if (animFrameId !== null) {
      cancelAnimationFrame(animFrameId);
      animFrameId = null;
    }
    showWebGLBanner('WEBGL CONTEXT LOST // ATTEMPTING RECOVERY...');
    hud.pushLog('ERR', 'GPU', 'WEBGL CONTEXT LOST');
  });

  canvas.addEventListener('webglcontextrestored', () => {
    hideWebGLBanner();
    isPaused = false;
    lastTime = performance.now();
    hud.pushLog('SYS', 'GPU', 'WEBGL CONTEXT RESTORED');
    loop(lastTime);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      isPaused = true;
      if (animFrameId !== null) {
        cancelAnimationFrame(animFrameId);
        animFrameId = null;
      }
    } else {
      isPaused = false;
      lastTime = performance.now();
      loop(lastTime);
    }
  });

  function loop(now) {
    if (isPaused) return;
    animFrameId = requestAnimationFrame(loop);

    const rawDtMs = now - lastTime;
    lastTime = now;
    const dt = Math.min(0.05, Math.max(0.001, rawDtMs / 1000));

    sharedUniforms.uTime.value += dt;
    if (scanEnabled && scanSpeed > 0) {
      sharedUniforms.uScanRadius.value += dt * 210.0 * scanSpeed;
    }

    for (const p of pulses) {
      p.t = (p.t + dt * p.speed) % 1.0;
      p.curve.getPointAt(p.t, p.position);
      p.mesh.position.copy(p.position);
    }

    if (pedSys.group.visible) pedSys.update(dt, sharedUniforms.uTime.value, lastTrackedPos);
    if (vehSys.group.visible) vehSys.update(dt, sharedUniforms.uTime.value, camera.position.y);
    if (trainSys.group.visible) trainSys.update(dt);

    const pedEvt = pedSys.popEvent();
    if (pedEvt) hud.pushLog('AGT', 'FLOW', pedEvt);

    let trackedPos = null;
    let trackedLabel = 'NONE';
    let trackedSpeed = 0.0;
    let trackedState = 'CLEAR';
    let trackedHeading = { x: 0, z: -1 };
    let trackedMeta = null;

    if (trackTargetMode === 'PED') {
      const info = pedSys.getAgentInfo(trackedPedIdx);
      trackedPos = info.position;
      trackedLabel = info.id;
      trackedSpeed = info.speed;
      trackedState = info.state;
      trackedHeading = info.heading;
      trackedMeta = info;
    } else if (trackTargetMode === 'VEH' && vehSys.vehicles.length > 0) {
      const info = vehSys.getVehicleInfo(trackedVehIdx);
      trackedPos = info.position;
      trackedLabel = info.id;
      trackedSpeed = info.speed;
      trackedState = info.state;
    } else if (trackTargetMode === 'PULSE') {
      trackedPos = pulses[0]?.position || nodeFocusVec;
      trackedLabel = pulses[0]?.id?.toUpperCase() || 'TX_TSUKUBA';
      trackedSpeed = 18.0;
      trackedState = 'SUB_PULSE';
    } else if (trackTargetMode === 'NODE') {
      trackedPos = nodeFocusVec;
      trackedLabel = 'N_CHUO_CROSS';
      trackedSpeed = 0.0;
      trackedState = 'NODE_LOCK';
    }

    lastTrackedPos = trackedPos;
    lastTrackedState = trackedState;
    const isDimmedSonar = trackedState === 'LAST_KNOWN' || trackedState === 'DWELL' || trackedState === 'BOARDING' || trackedState === 'ENTERING_SHOP';
    const sonarState = targetSonar.update(dt, trackedPos, isDimmedSonar, trackTargetMode !== 'CLEAR');
    if (sonarState.justFired) {
      hud.triggerSyncPulse('sync');
      hud.pushLog('SNR', isDimmedSonar ? 'LAST_KNOWN' : trackedLabel, isDimmedSonar ? 'LOW-GAIN SONAR PULSE' : 'TARGET_SONAR PING');
    }

    const signalsNow = vehSys.getSignalStates();
    const nearbyEnv = trackedPos ? pedSys.getNearbyEnv(trackedPos, signalsNow) : null;

    lockMarker.update(trackedPos, sharedUniforms.uTime.value, trackTargetMode !== 'CLEAR', trackedHeading, nearbyEnv?.pois);
    autoCam.update(dt, trackedPos || nodeFocusVec, trackedHeading);
    msgWin.maybeEmitPerception(now, autoCam.phase, trackedPos, trackedState, trackedSpeed, nearbyEnv);
    renderer.render(scene, camera);

    const sectorFlow = pedSys.getSectorFlowStats(controls.target.x, controls.target.z, 350);
    hud.update(rawDtMs, camera, controls.target, {
      trackedPos,
      trackedLabel,
      trackedSpeed,
      trackedState,
      scanRadius: sharedUniforms.uScanRadius.value,
      scanSpeed,
      pulses,
      pedPositions: pedSys.positions,
      pedCount: pedSys.count,
      vehicles: vehSys.vehicles,
      signals: signalsNow,
      shops: pedSys.shops,
      showPed: pedSys.group.visible,
      showVeh: vehSys.group.visible,
      sectorFlow,
      trafficStats: vehSys.getTrafficStats(),
      watchSubject: watchList[watchIdx],
      sonarState,
      trackedMeta,
      nearbyEnv,
    });
  }

  loop(performance.now());
}

init().catch((err) => {
  showWebGLBanner(`INITIALIZATION ERROR // ${err.message}`);
  console.error(err);
});
