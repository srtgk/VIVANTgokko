/**
 * RPG-style focus subwindow with generation-guarded character typewriter
 * and Esperanto / Japanese / Mixed perception log generator.
 */
export class FocusMessageWindow {
  constructor() {
    this.elWin = document.getElementById('msg-subwindow');
    this.elTitle = document.getElementById('msg-title');
    this.elPage = document.getElementById('msg-page');
    this.elText = document.getElementById('msg-text');

    this.lang = 'eo';       // 'eo' | 'jp' | 'mix'
    this.charMs = 30;       // 22..38ms default range
    this.generationId = 0;  // incremented on target switch / clear
    this.queue = [];
    this.activeText = '';
    this.charIdx = 0;
    this.timerId = null;
    this.pageHoldTimerId = null;
    this.lastEmitTime = 0;
    this.lastPhase = '';
  }

  setSpeed(ms) {
    this.charMs = Math.max(8, Math.min(200, ms));
  }

  setLang(lang) {
    this.lang = lang;
    if (this.elTitle) this.elTitle.textContent = `PERCEPT // ${lang.toUpperCase()}`;
  }

  setVisible(visible) {
    if (!this.elWin) return;
    this.elWin.classList.toggle('hidden', !visible);
  }

  clear() {
    this.generationId += 1;
    this.queue = [];
    this.activeText = '';
    this.charIdx = 0;
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.pageHoldTimerId !== null) {
      clearTimeout(this.pageHoldTimerId);
      this.pageHoldTimerId = null;
    }
    if (this.elText) this.elText.textContent = '';
    if (this.elPage) this.elPage.textContent = '00/00';
  }

  resetForTarget() {
    this.clear();
    this.lastEmitTime = 0;
  }

  enqueue(text) {
    if (!text) return;
    this.queue.push(text);
    if (this.queue.length > 6) this.queue.shift();
    if (!this.activeText && this.timerId === null) {
      this._startNext();
    } else {
      this._updatePageLabel();
    }
  }

  _updatePageLabel() {
    if (!this.elPage) return;
    const total = this.queue.length + (this.activeText ? 1 : 0);
    this.elPage.textContent = `01/${String(Math.max(1, total)).padStart(2, '0')}`;
  }

  _startNext() {
    if (this.queue.length === 0) {
      this.activeText = '';
      this._updatePageLabel();
      return;
    }
    const gen = this.generationId;
    this.activeText = this.queue.shift();
    this.charIdx = 0;
    if (this.elText) this.elText.textContent = '';
    this._updatePageLabel();
    this._stepChar(gen);
  }

  _stepChar(gen) {
    if (gen !== this.generationId) return;
    if (this.charIdx >= this.activeText.length) {
      this.timerId = null;
      this.pageHoldTimerId = setTimeout(() => {
        if (gen !== this.generationId) return;
        this._startNext();
      }, 1500);
      return;
    }

    const ch = this.activeText[this.charIdx++];
    if (this.elText) this.elText.textContent += ch;

    // Slight pause on punctuation / newline for RPG feel
    let delay = this.charMs;
    if (ch === '.' || ch === '!' || ch === '?') delay += 170;
    else if (ch === ',' || ch === ':' || ch === ';') delay += 90;
    else if (ch === '\n') delay += 140;

    this.timerId = setTimeout(() => this._stepChar(gen), delay);
  }

  /**
   * Periodically build a perception line (never every frame).
   */
  maybeEmitPerception(nowMs, phase, trackedPos, trackedState, trackedSpeed, nearbyEnv) {
    const focusPhases = ['LOCK_IN', 'TPS_ORBIT', 'FPS_DRIFT', 'SCAN_HOLD', 'OCCLUDED_RELAY', 'HOP'];
    const isFocus = focusPhases.includes(phase);
    this.setVisible(isFocus);
    if (!isFocus) return;

    const phaseChanged = phase !== this.lastPhase;
    if (!phaseChanged && nowMs - this.lastEmitTime < 3200) return;

    this.lastPhase = phase;
    this.lastEmitTime = nowMs;

    const msg = this._composeLine(phase, trackedPos, trackedState, trackedSpeed, nearbyEnv);
    this.enqueue(msg);
  }

  _composeLine(phase, pos, stateStr, speed, env) {
    const isEo = this.lang === 'eo';
    const isMix = this.lang === 'mix';

    if (phase === 'LOCK_IN') {
      if (isEo) return 'CELO ŜLOSITA. ONDA SKANADO KOMENCIĜAS.';
      if (isMix) return 'CELO ŜLOSITA // ターゲット捕捉、走査開始。';
      return 'ターゲットをロックオン。光学走査を開始します。';
    }
    if (phase === 'OCCLUDED_RELAY') {
      if (isEo) return 'VIDO BLOKITA. REKALKULAS POZICION.';
      if (isMix) return 'VIDO BLOKITA // 遮蔽検知、高度補正中。';
      return '視界が遮蔽されました。高度と角度を補正します。';
    }
    if (phase === 'HOP') {
      if (isEo) return 'TRANSIRANTE AL LA SEKVA CELO.';
      if (isMix) return 'TRANSIRANTE // 次ターゲットへ遷移。';
      return '追跡を切り替え、次の監視対象へ移動します。';
    }

    // FPS_DRIFT: perceive what's ahead/nearby
    if (phase === 'FPS_DRIFT' && env) {
      const riverDist = pos ? Math.abs(pos.z - (260.0 + 0.12 * pos.x)) : 999;
      if (env.nearSig && env.nearSig.dist < 55) {
        const pEo = env.nearSig.phase === 'RED' ? 'RUĜA' : env.nearSig.phase === 'YELLOW' ? 'FLAVA' : 'VERDA';
        if (isEo) return `SEMAFORO: ${pEo}. ${env.nearSig.phase === 'RED' ? 'ATENDU.' : 'IRU.'}`;
        if (isMix) return `SEMAFORO: ${pEo} // 信号=${env.nearSig.phase}`;
        return `前方信号は ${env.nearSig.phase} です。`;
      }
      if (env.nearPoi && env.nearPoi.dist < 48) {
        const name = env.nearPoi.id;
        if (name.startsWith('PLT_') || name.startsWith('GATE_')) {
          if (isEo) return 'STACIO AKIHABARA. HOMOJ ENIRAS / ELIRAS.';
          if (isMix) return `STACIO AKIHABARA // ${name} 乗降観測。`;
          return `秋葉原駅 ${name} 付近で乗降を観測中。`;
        }
        if (isEo) return `PROKSIMA BUTIKO DETEKTITA: ${name}.`;
        if (isMix) return `PROKSIMA BUTIKO: ${name} (${Math.round(env.nearPoi.dist)}m)`;
        return `店舗接近: ${name} (${Math.round(env.nearPoi.dist)}m)`;
      }
      if (riverDist < 65) {
        if (isEo) return 'RIVERO KANDA PROKSIME. PONTA STRUKTURO.';
        if (isMix) return 'RIVERO KANDA // 神田川・橋梁を検出。';
        return '神田川の護岸と橋梁構造を視界内に検出。';
      }
      if (env.c50 >= 25) {
        if (isEo) return `HOMOFLUO: ALTA DENSECO (${env.c50}) EN 50 METROJ.`;
        if (isMix) return `HOMOFLUO: ${env.c50} PAX / 50m (高密度)`;
        return `半径50m内に ${env.c50} 名の高密度人流を観測。`;
      }
      if (isEo) return 'VIDKAMPO: ALTAJ KONSTRUAĴOJ / MALLARĜA STRATO.';
      if (isMix) return 'VIDKAMPO: 高層ビル谷間 / 狭隘街路。';
      return '視界内: 高層ビル群と狭隘な街路を走査中。';
    }

    // TPS_ORBIT / SCAN_HOLD general telemetry line
    const stEoMap = {
      TRANSIT: 'TRANZITO',
      DWELL: 'HALTO',
      BOARDING: 'ENIRAS TRAJNON',
      ALIGHTING: 'ELIRAS TRAJNON',
      ENTERING_SHOP: 'ENIRAS BUTIKON',
      LAST_KNOWN: 'LASTA POZICIO',
    };
    const stEo = stEoMap[stateStr] || stateStr;
    const spdStr = (speed ?? 0).toFixed(1);
    if (isEo) return `STATO: ${stEo} / RAPIDO: ${spdStr} m/s.`;
    if (isMix) return `STATO: ${stEo} // ${spdStr} m/s`;
    return `状態: ${stateStr} / 移動速度: ${spdStr} m/s`;
  }
}
