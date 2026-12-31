const ORIGIN_LAT = 35.698383;
const ORIGIN_LON = 139.773072;
const EARTH_R = 6378137.0;
const COS_LAT0 = Math.cos((ORIGIN_LAT * Math.PI) / 180);

function localToLatLon(x, z) {
  const lon = ORIGIN_LON + ((x / (EARTH_R * COS_LAT0)) * 180) / Math.PI;
  const lat = ORIGIN_LAT - ((z / EARTH_R) * 180) / Math.PI;
  return { lat, lon };
}

function formatTimecode() {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export class BriefingHUD {
  constructor(callbacks) {
    this.callbacks = callbacks;
    this.visible = true;
    this.currentPhase = 'ORBIT';
    this.currentViewMode = 0;

    this.hudLayer = document.getElementById('hud-layer');
    this.elLat = document.getElementById('val-lat');
    this.elLon = document.getElementById('val-lon');
    this.elAlt = document.getElementById('val-alt');
    this.elPitch = document.getElementById('val-pitch');
    this.elYaw = document.getElementById('val-yaw');
    this.elSector = document.getElementById('val-sector');
    this.elTrkId = document.getElementById('val-trk-id');
    this.elTrkSpd = document.getElementById('val-trk-spd');
    this.elTrkState = document.getElementById('val-trk-state');
    this.elTrkDist = document.getElementById('val-trk-dist');
    this.elWatchAlias = document.getElementById('val-watch-alias');
    this.elWatchRisk = document.getElementById('val-watch-risk');
    this.elWatchType = document.getElementById('val-watch-type');
    this.elVehStats = document.getElementById('val-veh-stats');
    this.elDosOd = document.getElementById('val-dos-od');
    this.elDosGap = document.getElementById('val-dos-gap');
    this.elDosDen = document.getElementById('val-dos-den');
    this.elDosPoi = document.getElementById('val-dos-poi');
    this.elDosDwell = document.getElementById('val-dos-dwell');
    this.elDosRecov = document.getElementById('val-dos-recov');
    this.elCrtOverlay = document.getElementById('crt-overlay');
    this.elLockBadge = document.getElementById('lock-badge');
    this.elReticle = document.getElementById('center-reticle');
    this.elRetLabel = document.getElementById('reticle-label');
    this.elResumeBtn = document.getElementById('btn-resume-auto');

    this.elDepthMarker = document.getElementById('depth-marker');
    this.elDepthVal = document.getElementById('depth-val');
    this.elPulseName = document.getElementById('pulse-name');

    this.elFrameMs = document.getElementById('val-frame-ms');
    this.elScanOut = document.getElementById('val-scan-out');
    this.elFps = document.getElementById('val-fps');
    this.elPedFlow = document.getElementById('val-ped-flow');

    this.logContainer = document.getElementById('telemetry-log');
    this.elFpsFrame = document.getElementById('fps-hud-frame');
    this._lastLogByKey = new Map();
    this._lastSignalPhase = '';
    this._lastClusterLog = 0;

    this.phaseSteps = {
      LOCK_IN: document.getElementById('phase-lockin'),
      TPS_ORBIT: document.getElementById('phase-tps-orbit'),
      FPS_DRIFT: document.getElementById('phase-fps-drift'),
      SCAN_HOLD: document.getElementById('phase-scan-hold'),
      HOP: document.getElementById('phase-hop'),
    };

    this.sparkCanvas = document.getElementById('sparkline-canvas');
    this.sparkCtx = this.sparkCanvas.getContext('2d');
    this.radarCanvas = document.getElementById('radar-canvas');
    this.radarCtx = this.radarCanvas.getContext('2d');
    this.watchCanvas = document.getElementById('watch-face-canvas');
    this.watchCtx = this.watchCanvas ? this.watchCanvas.getContext('2d') : null;

    this.scanHistory = new Array(80).fill(0.4);
    this.frameHistory = new Array(80).fill(16.6);
    this._lastLogTime = 0;
    this._sweepAngle = 0;

    // Profile switch typewriter & wireframe scan-mask state
    this._profileTextFull = '';
    this._profileTextIdx = 0;
    this._profileCharTimer = 0;
    this._profileCharDelay = 0.02; // 12-28ms/char
    this._profileScanProgress = 1.0;
    this._profileScanDir = 'TOP_DOWN'; // 'TOP_DOWN' | 'BOTTOM_UP'
    this._lastWatchId = null;

    this._bindEvents();
  }

  triggerSyncPulse(type = 'sync') {
    if (!this.elCrtOverlay) return;
    const cls = type === 'glitch' ? 'glitch-flash' : 'sync-pulse';
    this.elCrtOverlay.classList.add(cls);
    setTimeout(() => this.elCrtOverlay?.classList.remove(cls), 140);
  }

  resetWatchProfile(watchSubject, sector, stateStr) {
    if (!watchSubject) return;
    this._lastWatchId = watchSubject.id;
    this._profileScanDir = Math.random() < 0.5 ? 'TOP_DOWN' : 'BOTTOM_UP';
    this._profileScanProgress = 0.0;
    this._profileTextFull = `${watchSubject.alias}//${sector}//${stateStr}`;
    this._profileTextIdx = 0;
    this._profileCharTimer = 0;
    this._profileCharDelay = 0.012 + Math.random() * 0.016; // 12-28ms/char
    if (this.elWatchType) this.elWatchType.textContent = '';
    this.triggerSyncPulse('glitch');
  }

  _bindEvents() {
    document.getElementById('btn-replay').addEventListener('click', () => {
      this.callbacks.onReplay?.();
      this.pushLog('SYS', 'AKB-0C', 'REPLAY SEQUENCE INITIATED');
    });

    document.getElementById('btn-toggle-hud').addEventListener('click', () => {
      this.toggleVisibility();
    });

    this.elResumeBtn.addEventListener('click', () => {
      this.callbacks.onResumeAuto?.();
      this.pushLog('NAV', 'AKB-0C', 'AUTO DIVE & TRACK RESUMED');
    });

    document.getElementById('btn-free-move')?.addEventListener('click', () => {
      this.callbacks.onFreeMove?.();
      this.pushLog('NAV', 'AKB-0C', 'FREE_MOVE ENGAGED (WASD/QE)');
    });

    // Layer toggles
    document.querySelectorAll('.layer-row[data-layer]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.classList.contains('gain-btn')) return;
        const layer = row.dataset.layer;
        const active = !row.classList.contains('active');
        this.syncLayerUI(layer, active);
        this.callbacks.onToggleLayer?.(layer, active);
        this.pushLog('LYR', layer, active ? 'CHANNEL ONLINE' : 'CHANNEL MUTED');
      });
    });

    // Gain toggles for PED / VEH
    document.querySelectorAll('.gain-btn[data-gain-layer]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const layer = btn.dataset.gainLayer;
        const isHi = btn.textContent.trim() === 'HI';
        const nextGain = isHi ? 0.35 : 1.0;
        this.syncLayerGainUI(layer, nextGain);
        this.callbacks.onLayerGain?.(layer, nextGain);
        this.pushLog('GAN', layer, `GAIN=${nextGain >= 1.0 ? 'HI' : 'LO'}`);
      });
    });

    // Track target buttons
    document.querySelectorAll('[data-track-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tgt = btn.dataset.trackTarget;
        this.syncTrackTargetUI(tgt);
        this.callbacks.onTrackTarget?.(tgt);
        this.pushLog('TRK', tgt, `LOCK TARGET -> ${tgt}`);
      });
    });

    document.getElementById('btn-track-next')?.addEventListener('click', () => {
      this.callbacks.onTrackNext?.();
    });

    document.getElementById('btn-watch-next')?.addEventListener('click', () => {
      this.callbacks.onWatchNext?.();
    });

    // Scan speed multipliers
    document.querySelectorAll('[data-scan-speed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const spd = parseFloat(btn.dataset.scanSpeed);
        this.syncScanSpeedUI(spd);
        this.callbacks.onScanSpeed?.(spd);
        this.pushLog('SCN', 'WAVE', `SCAN RATE x${spd}`);
      });
    });

    // View modes
    document.querySelectorAll('[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = parseInt(btn.dataset.viewMode, 10);
        this.syncViewModeUI(mode);
        this.callbacks.onViewMode?.(mode);
        const names = ['NORMAL', 'THERMAL', 'WIRE_ONLY'];
        this.pushLog('VIS', names[mode] || 'MODE', 'SHADER PIPELINE SWITCHED');
      });
    });
  }

  syncLayerUI(layer, active) {
    const row = document.querySelector(`.layer-row[data-layer="${layer}"]`);
    if (row) row.classList.toggle('active', active);
  }

  syncLayerGainUI(layer, gain) {
    const btn = document.querySelector(`.gain-btn[data-gain-layer="${layer}"]`);
    if (btn) {
      const isHi = gain >= 1.0;
      btn.textContent = isHi ? 'HI' : 'LO';
      btn.classList.toggle('dim', !isHi);
    }
  }

  syncTrackTargetUI(tgt) {
    document.querySelectorAll('[data-track-target]').forEach((b) => {
      b.classList.toggle('active', b.dataset.trackTarget === tgt);
    });
  }

  syncScanSpeedUI(spd) {
    document.querySelectorAll('[data-scan-speed]').forEach((b) => {
      b.classList.toggle('active', parseFloat(b.dataset.scanSpeed) === spd);
    });
  }

  syncViewModeUI(mode) {
    this.currentViewMode = mode;
    document.querySelectorAll('[data-view-mode]').forEach((b) => {
      b.classList.toggle('active', parseInt(b.dataset.viewMode, 10) === mode);
    });
  }

  toggleVisibility() {
    this.visible = !this.visible;
    this.hudLayer.classList.toggle('hud-hidden', !this.visible);
  }

  setPhase(phase) {
    this.currentPhase = phase;
    Object.entries(this.phaseSteps).forEach(([k, el]) => {
      if (el) el.classList.toggle('active', k === phase);
    });

    this.elLockBadge.classList.remove('locked', 'manual');
    this.elReticle.classList.remove('locked');
    this.elResumeBtn.classList.remove('alert');
    if (this.elFpsFrame) {
      this.elFpsFrame.classList.toggle('active', phase === 'FPS_DRIFT');
      if (phase === 'FPS_DRIFT' || phase === 'HOP' || phase === 'LOCK_IN') {
        this.elFpsFrame.classList.add('scan-flash');
        setTimeout(() => this.elFpsFrame?.classList.remove('scan-flash'), 180);
      }
    }

    if (phase === 'FPS_DRIFT' || phase === 'TPS_ORBIT' || phase === 'SCAN_HOLD') {
      this.elLockBadge.textContent = phase === 'FPS_DRIFT' ? 'FPS_SYNC' : phase === 'SCAN_HOLD' ? 'ANALYZING' : 'ORBIT_LOCK';
      this.elLockBadge.classList.add('locked');
      this.elReticle.classList.add('locked');
      this.elRetLabel.textContent = phase === 'FPS_DRIFT' ? 'EYE-SYNC // DRIFT' : phase === 'SCAN_HOLD' ? 'SCAN_HOLD // DOSSIER' : 'ORBIT // LOCKED';
    } else if (phase === 'OCCLUDED_RELAY') {
      this.elLockBadge.textContent = 'RE-ACQUIRE';
      this.elLockBadge.classList.add('manual');
    } else if (phase === 'FREE_MOVE') {
      this.elLockBadge.textContent = 'FREE_MOVE';
      this.elLockBadge.classList.add('manual');
      this.elResumeBtn.classList.add('alert');
    } else if (phase === 'MANUAL') {
      this.elLockBadge.textContent = 'MANUAL';
      this.elLockBadge.classList.add('manual');
      this.elResumeBtn.classList.add('alert');
    } else if (phase === 'LOCK_IN' || phase === 'HOP') {
      this.elLockBadge.textContent = phase;
      this.elReticle.classList.add('locked');
      this.elRetLabel.textContent = phase === 'HOP' ? 'TRANSITION // HOP' : 'VECTOR // LOCK_IN';
    } else {
      this.elLockBadge.textContent = phase;
    }
  }

  pushLog(hexTag, sector, msg, level = 'INFO') {
    const now = performance.now();
    const dedupKey = `${hexTag}:${sector}:${msg}`;
    const lastTs = this._lastLogByKey.get(dedupKey) || 0;
    if (now - lastTs < 2400) return; // duplicate suppression window
    this._lastLogByKey.set(dedupKey, now);

    const line = document.createElement('div');
    line.className = 'log-line' + (level === 'WARN' ? ' warn' : level === 'CRIT' ? ' crit' : '');
    const hex = `0x${Math.floor(Math.random() * 0xffff).toString(16).toUpperCase().padStart(4, '0')}`;
    line.innerHTML = `<span class="ts">[${formatTimecode()}]</span> <span class="hex">${hex}</span> <span class="sec">${sector}</span> ${msg}`;
    this.logContainer.appendChild(line);
    while (this.logContainer.children.length > 6) {
      this.logContainer.removeChild(this.logContainer.firstChild);
    }
  }

  update(dtMs, camera, target, state) {
    const {
      trackedPos,
      trackedLabel,
      trackedSpeed,
      trackedState,
      scanRadius,
      scanSpeed,
      pulses,
      pedPositions,
      pedCount,
      vehicles,
      signals,
      shops,
      showPed,
      showVeh,
      sectorFlow,
      trafficStats,
      watchSubject,
      sonarState,
      trackedMeta,
      nearbyEnv,
    } = state;

    const { lat, lon } = localToLatLon(target.x, target.z);
    this.elLat.textContent = lat.toFixed(6);
    this.elLon.textContent = lon.toFixed(6);
    this.elAlt.textContent = `${camera.position.y.toFixed(1)}m`;

    const dx = target.x - camera.position.x;
    const dy = target.y - camera.position.y;
    const dz = target.z - camera.position.z;
    const horiz = Math.hypot(dx, dz) || 1;
    const pitchDeg = (Math.atan2(dy, horiz) * 180) / Math.PI;
    const yawDeg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;

    this.elPitch.textContent = `${pitchDeg.toFixed(1)}°`;
    this.elYaw.textContent = `${yawDeg.toFixed(1)}°`;

    const col = target.x < -350 ? 'W' : target.x > 350 ? 'E' : 'C';
    const row = target.z < -350 ? 'N' : target.z > 350 ? 'S' : '0';
    this.elSector.textContent = `AKB-${row}${col}`;

    if (trackedPos) {
      const y = trackedPos.y;
      const pct = Math.max(0, Math.min(100, ((60 - y) / 105) * 100));
      this.elDepthMarker.style.top = `${pct}%`;
      this.elDepthVal.textContent = `${y.toFixed(1)}m`;
      this.elPulseName.textContent = trackedLabel || 'TARGET';

      const camDist = camera.position.distanceTo(trackedPos);
      if (this.elTrkId) this.elTrkId.textContent = trackedLabel || 'NONE';
      if (this.elTrkSpd) this.elTrkSpd.textContent = `${(trackedSpeed ?? 0).toFixed(1)}m/s`;
      if (this.elTrkState) this.elTrkState.textContent = trackedState || 'IDLE';
      if (this.elTrkDist) this.elTrkDist.textContent = `${camDist.toFixed(1)}m`;
    } else {
      if (this.elTrkId) this.elTrkId.textContent = 'NONE';
      if (this.elTrkSpd) this.elTrkSpd.textContent = '0.0m/s';
      if (this.elTrkState) this.elTrkState.textContent = 'CLEAR';
      if (this.elTrkDist) this.elTrkDist.textContent = '--';
    }

    const scanVal = scanSpeed === 0 ? 0.1 : 0.45 + 0.45 * Math.sin(scanRadius * 0.015) * Math.min(1.5, 0.7 + scanSpeed * 0.2);
    this.scanHistory.push(Math.max(0.05, Math.min(1.0, scanVal)));
    if (this.scanHistory.length > 80) this.scanHistory.shift();

    this.frameHistory.push(Math.max(1.0, Math.min(45.0, dtMs)));
    if (this.frameHistory.length > 80) this.frameHistory.shift();

    const fps = dtMs > 0 ? Math.round(1000 / dtMs) : 60;
    this.elFrameMs.textContent = `${dtMs.toFixed(1)}ms`;
    this.elScanOut.textContent = `${(scanVal * 100).toFixed(0)}%`;
    if (this.elFps) this.elFps.textContent = `${fps}FPS`;
    if (this.elPedFlow && sectorFlow) {
      const spd = Math.hypot(sectorFlow.meanVx, sectorFlow.meanVz);
      this.elPedFlow.textContent = `PED:${sectorFlow.count} ${spd.toFixed(1)}m/s`;
    }
    if (this.elVehStats && trafficStats) {
      this.elVehStats.textContent = `${trafficStats.moving}M/${trafficStats.stopped}S`;
    }
    if (watchSubject) {
      if (this._lastWatchId !== watchSubject.id) {
        this.resetWatchProfile(watchSubject, `AKB-${row}${col}`, trackedState || 'TRANSIT');
      }
      if (this.elWatchAlias) this.elWatchAlias.textContent = `${watchSubject.alias} (${watchSubject.id})`;
      if (this.elWatchRisk) {
        this.elWatchRisk.textContent = watchSubject.risk;
        this.elWatchRisk.style.color =
          watchSubject.risk === 'WATCH' ? '#ef4444' : watchSubject.risk === 'ELEVATED' ? '#f59e0b' : '#67e8f9';
      }
    }

    if (trackedMeta) {
      if (this.elDosOd) this.elDosOd.textContent = trackedMeta.odLabel || '--';
      if (this.elDosGap) this.elDosGap.textContent = `${(trackedMeta.groundGap ?? 0).toFixed(2)}m`;
      if (this.elDosDwell) this.elDosDwell.textContent = `${(trackedMeta.totalDwellSec ?? 0).toFixed(1)}s`;
      if (this.elDosRecov) this.elDosRecov.textContent = String(trackedMeta.lastKnownRecoveries ?? 0);
    }
    if (nearbyEnv) {
      if (this.elDosDen) this.elDosDen.textContent = `${nearbyEnv.c50} / ${nearbyEnv.c150}`;
      if (this.elDosPoi && nearbyEnv.nearPoi) {
        this.elDosPoi.textContent = `${nearbyEnv.nearPoi.id.slice(0, 10)} ${Math.round(nearbyEnv.nearPoi.dist)}m`;
      }
    }

    // Advance typewriter (12-28ms/char) & wireframe scan-mask reveal
    const dtSec = Math.min(0.1, Math.max(0.001, dtMs / 1000));
    if (this._profileTextIdx < this._profileTextFull.length) {
      this._profileCharTimer += dtSec;
      while (this._profileCharTimer >= this._profileCharDelay && this._profileTextIdx < this._profileTextFull.length) {
        this._profileCharTimer -= this._profileCharDelay;
        this._profileTextIdx++;
      }
      if (this.elWatchType) {
        this.elWatchType.textContent = this._profileTextFull.slice(0, this._profileTextIdx);
      }
    }
    if (this._profileScanProgress < 1.0) {
      this._profileScanProgress = Math.min(1.0, this._profileScanProgress + dtSec * 1.35);
    }

    this._drawSparkline();
    this._drawRadar(dtMs, yawDeg, camera.fov, scanRadius, scanSpeed, pulses, pedPositions, pedCount, vehicles, signals, shops, trackedPos, showPed, showVeh, sectorFlow, sonarState);
    this._drawWatchFace(watchSubject, trackedState);

    const now = performance.now();
    if (signals && signals.length > 0) {
      const sigPh = signals[0].nsPhase;
      if (sigPh !== this._lastSignalPhase) {
        this._lastSignalPhase = sigPh;
        this.pushLog('SIG', 'CHUO', `SIGNAL PHASE -> NS:${sigPh}`, sigPh === 'RED' ? 'WARN' : 'INFO');
      }
    }
    if (sectorFlow && sectorFlow.count > 260 && now - this._lastClusterLog > 5500) {
      this._lastClusterLog = now;
      this.pushLog('CLS', `AKB-${row}${col}`, `HIGH-DENSITY CLUSTER (${sectorFlow.count} PAX)`, 'WARN');
    }
    if (trackedState === 'LAST_KNOWN' && now - this._lastLogTime > 3200) {
      this._lastLogTime = now;
      this.pushLog('TRK', trackedLabel, 'SIGNAL OCCLUDED // LAST_KNOWN HOLD', 'CRIT');
    }
  }

  _drawSparkline() {
    const ctx = this.sparkCtx;
    const w = this.sparkCanvas.width;
    const h = this.sparkCanvas.height;
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(34, 211, 238, 0.12)';
    ctx.lineWidth = 1;
    for (let y = 16; y < h; y += 16) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    ctx.strokeStyle = this.currentViewMode === 1 ? '#f59e0b' : '#22d3ee';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    this.scanHistory.forEach((v, i) => {
      const x = (i / (this.scanHistory.length - 1)) * w;
      const y = h - v * (h - 10) - 5;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    this.frameHistory.forEach((ms, i) => {
      const x = (i / (this.frameHistory.length - 1)) * w;
      const norm = Math.min(1.0, ms / 40.0);
      const y = h - norm * (h - 10) - 5;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  _drawRadar(dtMs, yawDeg, fovDeg, scanRadius, scanSpeed, pulses, pedPositions, pedCount, vehicles, signals, shops, trackedPos, showPed, showVeh, sectorFlow, sonarState) {
    const ctx = this.radarCtx;
    const w = this.radarCanvas.width;
    const h = this.radarCanvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const r = w * 0.44;

    ctx.clearRect(0, 0, w, h);

    // Mode-reactive palette
    let gridStroke = 'rgba(34, 211, 238, 0.25)';
    let accent = '#22d3ee';
    if (this.currentViewMode === 1) {
      gridStroke = 'rgba(245, 158, 11, 0.28)';
      accent = '#f59e0b';
    } else if (this.currentViewMode === 2) {
      gridStroke = 'rgba(226, 232, 240, 0.28)';
      accent = '#e2e8f0';
    }

    // Phase-reactive sweep speed
    const phaseMul = this.currentPhase === 'LOCK-ON TRACK' ? 1.8 : this.currentPhase === 'APPROACH' ? 1.3 : 0.7;
    this._sweepAngle = (this._sweepAngle + (dtMs / 1000) * 1.4 * phaseMul) % (Math.PI * 2);

    // Outer warning ring if LOCK-ON or MANUAL
    if (this.currentPhase === 'LOCK-ON TRACK') {
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.55)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Concentric range rings (400m, 800m, 1200m)
    ctx.strokeStyle = gridStroke;
    ctx.lineWidth = 1;
    [r, r * 0.66, r * 0.33].forEach((rad) => {
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.stroke();
    });

    // Crosshairs
    ctx.beginPath();
    ctx.moveTo(cx - r, cy);
    ctx.lineTo(cx + r, cy);
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx, cy + r);
    ctx.stroke();

    // Synchronized scanOrder wavefront ring
    const scanNorm = (scanRadius % 1550) / 1550;
    const scanR = scanNorm * r;
    ctx.strokeStyle = accent;
    ctx.globalAlpha = Math.max(0.1, (1.0 - scanNorm) * (scanSpeed > 0 ? 0.85 : 0.3));
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, scanR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1.0;

    // Radar sweep line
    ctx.strokeStyle = gridStroke;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(this._sweepAngle) * r, cy + Math.sin(this._sweepAngle) * r);
    ctx.stroke();

    // Camera FOV cone
    const headRad = ((yawDeg - 90) * Math.PI) / 180;
    const halfFov = ((fovDeg || 48) * Math.PI) / 360;
    ctx.fillStyle = this.currentViewMode === 1 ? 'rgba(245, 158, 11, 0.16)' : 'rgba(34, 211, 238, 0.16)';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, headRad - halfFov, headRad + halfFov);
    ctx.closePath();
    ctx.fill();

    // Project PED cluster sample dots (highlight near-target cluster within R_near=160m)
    if (showPed && pedPositions) {
      const fx = trackedPos ? trackedPos.x : 0;
      const fz = trackedPos ? trackedPos.z : 0;
      for (let i = 0; i < pedCount; i += 12) {
        const ax = pedPositions[i * 3];
        const az = pedPositions[i * 3 + 2];
        const near = trackedPos && Math.hypot(ax - fx, az - fz) <= 160;
        ctx.fillStyle = near ? 'rgba(226, 232, 240, 0.9)' : 'rgba(103, 232, 249, 0.36)';
        const px = cx + (ax / 1200) * r;
        const py = cy + (az / 1200) * r;
        const sz = near ? 2.0 : 1.2;
        ctx.fillRect(px, py, sz, sz);
      }
    }

    // Project VEH traffic dots
    if (showVeh && vehicles) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.78)';
      for (let i = 0; i < vehicles.length; i += 2) {
        const v = vehicles[i].position;
        const vx = cx + (v.x / 1200) * r;
        const vy = cy + (v.z / 1200) * r;
        ctx.fillRect(vx - 1, vy - 1, 2, 2);
      }
    }

    // Project SUB_NET pulses
    if (pulses) {
      ctx.fillStyle = '#e2e8f0';
      for (const p of pulses) {
        const px = cx + (p.position.x / 1200) * r;
        const py = cy + (p.position.z / 1200) * r;
        ctx.beginPath();
        ctx.arc(px, py, 2.0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Project shop entrances (cyan diamonds)
    if (shops) {
      ctx.fillStyle = 'rgba(34, 211, 238, 0.72)';
      for (const sh of shops) {
        const sx = cx + (sh.x / 1200) * r;
        const sy = cy + (sh.z / 1200) * r;
        ctx.fillRect(sx - 1.5, sy - 1.5, 3, 3);
      }
    }

    // Project traffic signal phases
    if (signals) {
      for (const sg of signals) {
        const sx = cx + (sg.x / 1200) * r;
        const sy = cy + (sg.z / 1200) * r;
        ctx.fillStyle = sg.nsPhase === 'GREEN' ? '#34d399' : sg.nsPhase === 'YELLOW' ? '#f59e0b' : '#ef4444';
        ctx.beginPath();
        ctx.arc(sx, sy, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Highlight LOCK-ON target & synchronized TARGET_SONAR ring
    if (trackedPos) {
      const tx = cx + Math.max(-1, Math.min(1, trackedPos.x / 1200)) * r;
      const ty = cy + Math.max(-1, Math.min(1, trackedPos.z / 1200)) * r;
      if (sonarState && sonarState.active && sonarState.alpha > 0.02) {
        const sr = (sonarState.radius / 1200) * r;
        ctx.save();
        ctx.strokeStyle = sonarState.dimmed ? '#f59e0b' : '#e2e8f0';
        ctx.globalAlpha = Math.min(0.9, sonarState.alpha);
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(tx, ty, sr, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(tx - 4, ty - 4, 8, 8);
    }

    // Sector mean pedestrian flow vector
    if (showPed && sectorFlow && (Math.abs(sectorFlow.meanVx) > 0.01 || Math.abs(sectorFlow.meanVz) > 0.01)) {
      const mag = Math.hypot(sectorFlow.meanVx, sectorFlow.meanVz) || 1;
      const scale = Math.min(18, 6 + mag * 8);
      const fx = cx + (sectorFlow.meanVx / mag) * scale;
      const fy = cy + (sectorFlow.meanVz / mag) * scale;
      ctx.strokeStyle = '#67e8f9';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(fx, fy);
      ctx.stroke();
      ctx.fillStyle = '#67e8f9';
      ctx.fillRect(fx - 1.5, fy - 1.5, 3, 3);
    }

    // North indicator
    ctx.fillStyle = accent;
    ctx.font = '9px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('N', cx, 9);
  }

  _drawWatchFace(watchSubject, trackedState) {
    const ctx = this.watchCtx;
    if (!ctx) return;
    const w = this.watchCanvas.width;
    const h = this.watchCanvas.height;
    const cx = w / 2;
    const seed = watchSubject?.seed || 1024;
    const t = performance.now() * 0.002;

    ctx.clearRect(0, 0, w, h);

    // Subtle background grid
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.12)';
    ctx.lineWidth = 1;
    for (let x = 12; x < w; x += 12) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (let y = 12; y < h; y += 12) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }

    // Seed-dependent cranial & jaw proportions (abstract wireframe face)
    const jawW = 14 + (seed % 5);
    const cheekW = 20 + ((seed >> 2) % 4);
    const browY = 26 + ((seed >> 3) % 3);
    const eyeY = browY + 8;
    const noseY = eyeY + 11;
    const mouthY = noseY + 9;
    const chinY = 66;

    const accent = watchSubject?.risk === 'WATCH' ? '#ef4444' : watchSubject?.risk === 'ELEVATED' ? '#f59e0b' : '#22d3ee';
    const p = this._profileScanProgress;
    const isTopDown = this._profileScanDir === 'TOP_DOWN';
    const clipY = isTopDown ? 0 : h * (1.0 - p);
    const clipH = h * p;

    // Clip-mask wireframe reveal (TOP_DOWN or BOTTOM_UP)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, clipY, w, clipH);
    ctx.clip();

    // Subtle post-load horizontal jitter
    const glitchShift = p >= 1.0 && Math.sin(t * 23) > 0.96 ? (Math.sin(t * 97) * 2.0) : 0;
    ctx.translate(glitchShift, 0);

    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.1;

    // Cranial & jaw wireframe contour
    ctx.beginPath();
    ctx.moveTo(cx, 10);
    ctx.lineTo(cx + cheekW * 0.85, 16);
    ctx.lineTo(cx + cheekW, eyeY);
    ctx.lineTo(cx + jawW, mouthY);
    ctx.lineTo(cx, chinY);
    ctx.lineTo(cx - jawW, mouthY);
    ctx.lineTo(cx - cheekW, eyeY);
    ctx.lineTo(cx - cheekW * 0.85, 16);
    ctx.closePath();
    ctx.stroke();

    // Central symmetry axis & cheekbones
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
    ctx.beginPath();
    ctx.moveTo(cx, 10); ctx.lineTo(cx, chinY);
    ctx.moveTo(cx - cheekW, eyeY); ctx.lineTo(cx + cheekW, eyeY);
    ctx.moveTo(cx - jawW, mouthY); ctx.lineTo(cx + jawW, mouthY);
    ctx.stroke();

    // Eye & landmark nodes
    ctx.fillStyle = '#e2e8f0';
    [
      [cx - 8, eyeY], [cx + 8, eyeY],
      [cx, noseY], [cx - 5, mouthY], [cx + 5, mouthY],
    ].forEach(([lx, ly]) => {
      ctx.fillRect(lx - 1.5, ly - 1.5, 3, 3);
    });
    ctx.restore();

    // Active scanline (tracks reveal edge during load, sweeps smoothly after)
    const scanY = p < 1.0
      ? (isTopDown ? h * p : h * (1.0 - p))
      : (((t * 22) % (h - 8)) + 4);
    ctx.strokeStyle = p < 1.0 ? '#e2e8f0' : 'rgba(103, 232, 249, 0.75)';
    ctx.lineWidth = p < 1.0 ? 1.5 : 1.0;
    ctx.beginPath();
    ctx.moveTo(2, scanY);
    ctx.lineTo(w - 2, scanY);
    ctx.stroke();

    // Noise bar if LAST_KNOWN / DWELL
    if (trackedState === 'LAST_KNOWN' || trackedState === 'DWELL') {
      ctx.fillStyle = 'rgba(239, 68, 68, 0.25)';
      ctx.fillRect(0, (Math.sin(t * 9) * 0.5 + 0.5) * (h - 6), w, 4);
    }
  }
}
