import * as THREE from 'three';

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

// Phase duration specs (min / max / default in seconds) => cycle ~28-55s
export const FOCUS_PHASE_SPECS = {
  LOCK_IN:        { min: 2.0, max: 4.0,  def: 3.0  },
  TPS_ORBIT:      { min: 7.0, max: 14.0, def: 10.5 },
  FPS_DRIFT:      { min: 6.0, max: 12.0, def: 9.0  },
  SCAN_HOLD:      { min: 8.0, max: 16.0, def: 12.0 },
  PULL_UP:        { min: 1.8, max: 3.2,  def: 2.4  },
  HOP:            { min: 1.5, max: 2.8,  def: 2.1  },
  OCCLUDED_RELAY: { min: 1.6, max: 2.6,  def: 2.0  },
};

const SEQUENCE_ORDER = ['LOCK_IN', 'TPS_ORBIT', 'FPS_DRIFT', 'SCAN_HOLD', 'PULL_UP', 'HOP'];

export class AutoDiveCamera {
  constructor(camera, controls, terrainHeightAt = null, buildingBoxes = null) {
    this.camera = camera;
    this.controls = controls;
    this.terrainHeightAt = terrainHeightAt || (() => 4.0);
    this.buildingBoxes = buildingBoxes || [];

    this.phase = 'LOCK_IN';
    this.prevPhase = null;
    this.stateElapsed = 0.0;
    this.stateDuration = 3.0;
    this.focusElapsed = 0.0; // Total time spent focused on current subject
    this.moveSpeed = 85.0;

    this.focusLocked = false;   // `focus lock on|off`
    this.holdOverrideSec = null; // `focus hold <sec>`

    this._jitter = {
      dir: 1,
      orbitRadius: 34,
      orbitHeight: 16,
      orbitSpeed: 0.24,
      fovTarget: 50,
      holdDist: 26,
      holdHeight: 12,
      pullHeight: 245,
      pullDist: 145,
      hopArcY: 360,
      hopRadius: 270,
      hopSweep: 1.4,
    };

    this._startPos = new THREE.Vector3(460, 390, 520);
    this._startTarget = new THREE.Vector3(0, 10, 0);
    this._hoppedThisCycle = false;
    this._avoidCooldown = 0.0;
    this._occludedTries = 0;

    this._desiredPos = new THREE.Vector3();
    this._desiredTarget = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._moveVec = new THREE.Vector3();

    this.keys = new Set();
    this.onPhaseChange = null;
    this.onHopTarget = null;

    this._onControlStart = () => {
      if (this.phase !== 'MANUAL' && this.phase !== 'FREE_MOVE') {
        this._setPhase('MANUAL');
      }
    };
    this.controls.addEventListener('start', this._onControlStart);

    window.addEventListener('keydown', (e) => {
      if (this._isInputFocused()) return;
      const k = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'q', 'e', 'shift', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
        this.keys.add(k);
        if (this.phase !== 'FREE_MOVE' && ['w', 'a', 's', 'd', 'q', 'e'].includes(k)) {
          this.enterFreeMove();
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.key.toLowerCase());
    });

    window.addEventListener('wheel', (e) => {
      if (this.phase === 'FREE_MOVE') {
        const factor = e.deltaY < 0 ? 1.15 : 0.87;
        this.moveSpeed = Math.max(15.0, Math.min(350.0, this.moveSpeed * factor));
      }
    }, { passive: true });

    this._randomizeJitter('LOCK_IN');
  }

  _isInputFocused() {
    const tag = document.activeElement?.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA';
  }

  _randomizeJitter(phase) {
    const spec = FOCUS_PHASE_SPECS[phase] || { min: 3.0, max: 5.0 };
    const dir = Math.random() < 0.5 ? 1 : -1;
    this._jitter.dir = dir;
    this.stateDuration = (phase === 'SCAN_HOLD' && this.holdOverrideSec !== null)
      ? this.holdOverrideSec
      : randRange(spec.min, spec.max);

    this._jitter.orbitRadius = randRange(24, 46);
    this._jitter.orbitHeight = randRange(11, 24);
    this._jitter.orbitSpeed = randRange(0.18, 0.32) * dir;
    this._jitter.holdDist = randRange(18, 34);
    this._jitter.holdHeight = randRange(9, 18);
    this._jitter.pullHeight = randRange(210, 300);
    this._jitter.pullDist = randRange(115, 200);
    this._jitter.hopArcY = randRange(290, 430);
    this._jitter.hopRadius = randRange(200, 320);
    this._jitter.hopSweep = randRange(0.9, 2.0) * dir;
    this._jitter.fovTarget =
      phase === 'FPS_DRIFT' ? randRange(54, 61)
      : phase === 'SCAN_HOLD' ? randRange(44, 50)
      : phase === 'LOCK_IN' ? randRange(48, 54)
      : 48;
  }

  _isInsideBuilding(pos, margin = 3.5) {
    for (let i = 0; i < this.buildingBoxes.length; i++) {
      const b = this.buildingBoxes[i];
      if (
        pos.x >= b.minX - margin && pos.x <= b.maxX + margin &&
        pos.z >= b.minZ - margin && pos.z <= b.maxZ + margin &&
        pos.y >= b.minY && pos.y <= b.maxY + margin
      ) {
        return true;
      }
    }
    return false;
  }

  _transitionTo(next) {
    const prev = this.phase;
    this.prevPhase = prev;
    this.phase = next;
    this.stateElapsed = 0.0;
    this._hoppedThisCycle = false;
    this._startPos.copy(this.camera.position);
    this._startTarget.copy(this.controls.target);
    if (next === 'LOCK_IN') {
      this.focusElapsed = 0.0;
      this._occludedTries = 0;
    }
    this._randomizeJitter(next);
    this.controls.enableZoom = next !== 'FREE_MOVE';
    if (next === 'MANUAL' || next === 'FREE_MOVE') {
      this.camera.fov = 48;
      this.camera.updateProjectionMatrix();
    }
    if (prev !== next && this.onPhaseChange) this.onPhaseChange(next);
  }

  _setPhase(next) {
    if (this.phase !== next) this._transitionTo(next);
  }

  setHoldSec(sec) {
    this.holdOverrideSec = sec;
    if (this.phase === 'SCAN_HOLD') {
      this.stateDuration = sec;
    }
  }

  setFocusLock(on) {
    this.focusLocked = Boolean(on);
  }

  enterFreeMove() {
    this._setPhase('FREE_MOVE');
  }

  stopSequence() {
    this._setPhase('MANUAL');
  }

  replay() {
    this.prevPhase = null;
    this._transitionTo('LOCK_IN');
  }

  triggerHop() {
    this._transitionTo('HOP');
  }

  resumeAuto() {
    if (this.phase === 'MANUAL' || this.phase === 'FREE_MOVE') {
      this.replay();
    }
  }

  update(dt, targetVec3, headingXZ = { x: 0, z: -1 }) {
    if (this._avoidCooldown > 0) this._avoidCooldown -= dt;

    if (this.phase === 'FREE_MOVE') {
      this.camera.getWorldDirection(this._fwd);
      this._fwd.y = 0;
      if (this._fwd.lengthSq() > 1e-6) this._fwd.normalize();
      this._right.crossVectors(this._fwd, THREE.Object3D.DEFAULT_UP).normalize();

      this._moveVec.set(0, 0, 0);
      if (this.keys.has('w') || this.keys.has('arrowup')) this._moveVec.add(this._fwd);
      if (this.keys.has('s') || this.keys.has('arrowdown')) this._moveVec.sub(this._fwd);
      if (this.keys.has('d') || this.keys.has('arrowright')) this._moveVec.add(this._right);
      if (this.keys.has('a') || this.keys.has('arrowleft')) this._moveVec.sub(this._right);
      if (this.keys.has('e')) this._moveVec.y += 1;
      if (this.keys.has('q')) this._moveVec.y -= 1;

      if (this._moveVec.lengthSq() > 0) {
        this._moveVec.normalize();
        const boost = this.keys.has('shift') ? 2.8 : 1.0;
        this._moveVec.multiplyScalar(this.moveSpeed * boost * dt);
        this.camera.position.add(this._moveVec);
        this.controls.target.add(this._moveVec);

        const minY = this.terrainHeightAt(this.camera.position.x, this.camera.position.z) + 2.0;
        if (this.camera.position.y < minY) {
          const dy = minY - this.camera.position.y;
          this.camera.position.y = minY;
          this.controls.target.y += dy;
        }
      }
      this.controls.update();
      return;
    }

    if (this.phase === 'MANUAL') {
      this.controls.update();
      return;
    }

    this.stateElapsed += dt;
    this.focusElapsed += dt;
    const pNorm = Math.min(1.0, this.stateElapsed / Math.max(0.5, this.stateDuration));
    const focus = targetVec3 || new THREE.Vector3(0, 6, 0);
    const hx = headingXZ?.x ?? 0;
    const hz = headingXZ?.z ?? -1;
    const rx = -hz;
    const rz = hx;

    if (this.phase === 'LOCK_IN') {
      // Smooth push-in convergence toward locked subject
      const k = easeInOutCubic(pNorm);
      this._desiredTarget.set(focus.x, focus.y + 1.8, focus.z);
      this._desiredPos.set(focus.x - hx * 24 + rx * 14, focus.y + 18, focus.z - hz * 24 + rz * 14);
      this.camera.position.lerpVectors(this._startPos, this._desiredPos, k);
      this.controls.target.lerpVectors(this._startTarget, this._desiredTarget, k);
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, this._jitter.fovTarget, Math.min(1, dt * 3));
      this.camera.updateProjectionMatrix();
    } else if (this.phase === 'TPS_ORBIT') {
      // Slow sweeping orbit weaving around target with gentle canyon push-in
      const ang = this.stateElapsed * this._jitter.orbitSpeed;
      const rad = this._jitter.orbitRadius * (1.0 - pNorm * 0.18);
      const hOff = this._jitter.orbitHeight * (1.0 - pNorm * 0.15);
      this._desiredTarget.set(focus.x + hx * 4.0, focus.y + 2.0, focus.z + hz * 4.0);
      this._desiredPos.set(
        focus.x + Math.cos(ang) * rad,
        focus.y + hOff,
        focus.z + Math.sin(ang) * rad
      );
      const smooth = 1.0 - Math.exp(-dt * 3.6);
      this.camera.position.lerp(this._desiredPos, smooth);
      this.controls.target.lerp(this._desiredTarget, smooth);
    } else if (this.phase === 'FPS_DRIFT') {
      // Lead dolly ahead/eye-level with subtle walking sway
      const bob = Math.sin(this.stateElapsed * 6.5) * 0.12;
      const drift = Math.sin(this.stateElapsed * 0.8) * 1.6;
      const eyeY = focus.y + 2.1 + bob;
      this._desiredPos.set(focus.x + rx * drift - hx * 1.8, eyeY, focus.z + rz * drift - hz * 1.8);
      this._desiredTarget.set(focus.x + hx * 32, eyeY + 0.35, focus.z + hz * 32);
      const smooth = 1.0 - Math.exp(-dt * 7.2);
      this.camera.position.lerp(this._desiredPos, smooth);
      this.controls.target.lerp(this._desiredTarget, smooth);
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, this._jitter.fovTarget, smooth);
      this.camera.updateProjectionMatrix();
    } else if (this.phase === 'SCAN_HOLD') {
      // Analytical hold: subtle parallax drift while HUD expands deep telemetry
      const para = Math.sin(this.stateElapsed * 0.42 * this._jitter.dir) * 9.5;
      this._desiredTarget.set(focus.x, focus.y + 2.2, focus.z);
      this._desiredPos.set(
        focus.x - hx * this._jitter.holdDist + rx * para,
        focus.y + this._jitter.holdHeight + Math.cos(this.stateElapsed * 0.35) * 2.2,
        focus.z - hz * this._jitter.holdDist + rz * para
      );
      const smooth = 1.0 - Math.exp(-dt * 3.0);
      this.camera.position.lerp(this._desiredPos, smooth);
      this.controls.target.lerp(this._desiredTarget, smooth);
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, this._jitter.fovTarget, smooth);
      this.camera.updateProjectionMatrix();
    } else if (this.phase === 'OCCLUDED_RELAY') {
      // Brief altitude/angle lift to clear obstructing building before retrying
      this._desiredTarget.set(focus.x, focus.y + 2.0, focus.z);
      this._desiredPos.set(focus.x + rx * 28, focus.y + 42, focus.z + rz * 28);
      const smooth = 1.0 - Math.exp(-dt * 4.5);
      this.camera.position.lerp(this._desiredPos, smooth);
      this.controls.target.lerp(this._desiredTarget, smooth);
    } else if (this.phase === 'PULL_UP') {
      const k = easeInOutCubic(pNorm);
      this._desiredPos.set(
        focus.x + this._jitter.dir * this._jitter.pullDist * 0.8,
        Math.max(this._jitter.pullHeight, focus.y + this._jitter.pullHeight),
        focus.z + this._jitter.pullDist
      );
      this._desiredTarget.set(focus.x, focus.y + 8, focus.z);
      const smooth = 1.0 - Math.exp(-dt * (2.6 + k * 2.8));
      this.camera.position.lerp(this._desiredPos, smooth);
      this.controls.target.lerp(this._desiredTarget, smooth);
    } else if (this.phase === 'HOP') {
      if (!this._hoppedThisCycle && pNorm > 0.25) {
        this._hoppedThisCycle = true;
        if (this.onHopTarget) this.onHopTarget();
      }
      const arcY = this._jitter.hopArcY + Math.sin(pNorm * Math.PI) * 90;
      const sweep = pNorm * this._jitter.hopSweep;
      this._desiredTarget.set(focus.x, focus.y + 6, focus.z);
      this._desiredPos.set(
        focus.x + Math.cos(sweep) * this._jitter.hopRadius,
        arcY,
        focus.z + Math.sin(sweep) * this._jitter.hopRadius
      );
      const smooth = 1.0 - Math.exp(-dt * 3.8);
      this.camera.position.lerp(this._desiredPos, smooth);
      this.controls.target.lerp(this._desiredTarget, smooth);
    }

    // Occlusion check -> brief OCCLUDED_RELAY before falling back to PULL_UP
    if (this._avoidCooldown <= 0 && (this.phase === 'TPS_ORBIT' || this.phase === 'SCAN_HOLD')) {
      if (this._isInsideBuilding(this.camera.position, 4.0)) {
        this._avoidCooldown = 2.4;
        if (this._occludedTries < 1) {
          this._occludedTries += 1;
          this._transitionTo('OCCLUDED_RELAY');
        } else {
          this._transitionTo('PULL_UP');
        }
        return;
      }
    }

    const minCamY = this.terrainHeightAt(this.camera.position.x, this.camera.position.z) + 1.4;
    if (this.camera.position.y < minCamY) {
      this.camera.position.y = minCamY;
    }

    this.controls.update();

    if (this.stateElapsed >= this.stateDuration) {
      if (this.phase === 'OCCLUDED_RELAY') {
        this._transitionTo('TPS_ORBIT');
        return;
      }
      if (this.focusLocked && (this.phase === 'SCAN_HOLD' || this.phase === 'PULL_UP')) {
        this._transitionTo('TPS_ORBIT');
        return;
      }
      const idx = SEQUENCE_ORDER.indexOf(this.phase);
      const next = idx >= 0 ? SEQUENCE_ORDER[(idx + 1) % SEQUENCE_ORDER.length] : 'LOCK_IN';
      this._transitionTo(next);
    }
  }
}
