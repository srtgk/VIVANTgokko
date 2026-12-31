/**
 * Cybernetic Briefing CLI Prompt Controller
 * Decoupled command parser & history buffer for future macro/API extensions.
 */
export class CommandPrompt {
  constructor(inputEl, statusEl, handlers) {
    this.inputEl = inputEl;
    this.statusEl = statusEl;
    this.handlers = handlers;
    this.history = [];
    this.historyIdx = -1;

    this.inputEl.addEventListener('keydown', (e) => {
      e.stopPropagation(); // prevent R / H global hotkeys while typing
      if (e.key === 'Enter') {
        const raw = this.inputEl.value.trim();
        this.inputEl.value = '';
        if (raw) {
          this.history.unshift(raw);
          if (this.history.length > 32) this.history.pop();
          this.historyIdx = -1;
          this.execute(raw);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.history.length > 0 && this.historyIdx < this.history.length - 1) {
          this.historyIdx += 1;
          this.inputEl.value = this.history[this.historyIdx];
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.historyIdx > 0) {
          this.historyIdx -= 1;
          this.inputEl.value = this.history[this.historyIdx];
        } else {
          this.historyIdx = -1;
          this.inputEl.value = '';
        }
      } else if (e.key === 'Escape') {
        this.inputEl.blur();
      }
    });
  }

  _setStatus(msg, isError = false) {
    this.statusEl.textContent = msg;
    this.statusEl.classList.toggle('err', isError);
    this.handlers.onLog?.('CLI', isError ? 'ERR' : 'CMD', msg);
  }

  execute(raw) {
    const parts = raw.toLowerCase().split(/\s+/);
    const cmd = parts[0];
    const arg1 = parts[1];
    const arg2 = parts[2];

    switch (cmd) {
      case 'help':
        this._setStatus('CMDS: help | msg <speed <ms>|lang <eo|jp|mix>|clear> | focus <hold|lock> | sonar ping | seq <start|stop|hop> | watch | track');
        return;

      case 'msg': {
        if (arg1 === 'speed') {
          const ms = parseInt(arg2, 10);
          if (Number.isNaN(ms) || ms < 8 || ms > 200) {
            this._setStatus('ERR: USAGE msg speed <8..200>', true);
          } else {
            this.handlers.onMsgCommand?.({ action: 'SPEED', ms });
            this._setStatus(`OK: MSG_SPEED=${ms}ms/char`);
          }
        } else if (arg1 === 'lang' && ['eo', 'jp', 'mix'].includes(arg2)) {
          this.handlers.onMsgCommand?.({ action: 'LANG', lang: arg2 });
          this._setStatus(`OK: MSG_LANG=${arg2.toUpperCase()}`);
        } else if (arg1 === 'clear') {
          this.handlers.onMsgCommand?.({ action: 'CLEAR' });
          this._setStatus('OK: MSG_BUFFER CLEARED');
        } else {
          this._setStatus('ERR: USAGE msg <speed <ms>|lang <eo|jp|mix>|clear>', true);
        }
        return;
      }

      case 'focus': {
        if (arg1 === 'hold') {
          const sec = parseFloat(arg2);
          if (Number.isNaN(sec) || sec < 1 || sec > 120) {
            this._setStatus('ERR: USAGE focus hold <1..120>', true);
          } else {
            this.handlers.onFocusCommand?.({ action: 'HOLD', sec });
            this._setStatus(`OK: SCAN_HOLD=${sec.toFixed(1)}s`);
          }
        } else if (arg1 === 'lock' && (arg2 === 'on' || arg2 === 'off')) {
          this.handlers.onFocusCommand?.({ action: 'LOCK', enabled: arg2 === 'on' });
          this._setStatus(`OK: FOCUS_LOCK=${arg2.toUpperCase()}`);
        } else {
          this._setStatus('ERR: USAGE focus <hold <sec>|lock <on|off>>', true);
        }
        return;
      }

      case 'sonar': {
        if (!arg1 || arg1 === 'ping') {
          this.handlers.onSonarPing?.();
          this._setStatus('OK: TARGET_SONAR PING FIRED');
        } else {
          this._setStatus('ERR: USAGE sonar ping', true);
        }
        return;
      }

      case 'seq': {
        if (arg1 === 'start') {
          this.handlers.onSeqCommand?.('START');
          this._setStatus('OK: SEQUENCE STARTED (DIVE->FPS->TPS->PULL_UP->HOP)');
        } else if (arg1 === 'stop') {
          this.handlers.onSeqCommand?.('STOP');
          this._setStatus('OK: SEQUENCE STOPPED -> MANUAL');
        } else if (arg1 === 'hop') {
          this.handlers.onSeqCommand?.('HOP');
          this._setStatus('OK: HOPPING TO NEXT TARGET');
        } else {
          this._setStatus('ERR: USAGE seq <start|stop|hop>', true);
        }
        return;
      }

      case 'watch': {
        if (arg1 === 'list') {
          this.handlers.onWatchCommand?.({ action: 'LIST' });
          this._setStatus('OK: WATCH_LIST DUMPED TO TELEMETRY');
        } else if (arg1 === 'next') {
          this.handlers.onWatchCommand?.({ action: 'NEXT' });
          this._setStatus('OK: WATCH_TARGET -> NEXT');
        } else {
          const idx = parseInt(arg1, 10);
          if (Number.isNaN(idx) || idx < 0) {
            this._setStatus('ERR: USAGE watch <list|next|idx>', true);
          } else {
            this.handlers.onWatchCommand?.({ action: 'SELECT', index: idx });
            this._setStatus(`OK: WATCH_TARGET=${idx}`);
          }
        }
        return;
      }

      case 'free':
        this.handlers.onFreeMove?.();
        this._setStatus('OK: FREE_MOVE ENABLED (WASD/QE/SHIFT)');
        return;

      case 'dive':
        this.handlers.onReplay?.();
        this._setStatus('OK: AUTO DIVE & TRACK INITIATED');
        return;

      case 'mode': {
        const map = { normal: 0, thermal: 1, wire: 2, wire_only: 2 };
        if (arg1 in map) {
          this.handlers.onViewMode?.(map[arg1]);
          this._setStatus(`OK: VIEW_MODE=${arg1.toUpperCase()}`);
        } else {
          this._setStatus('ERR: USAGE mode <normal|thermal|wire>', true);
        }
        return;
      }

      case 'scan': {
        const valid = ['0', '1', '2.5', '5'];
        if (valid.includes(arg1)) {
          this.handlers.onScanSpeed?.(parseFloat(arg1));
          this._setStatus(`OK: SCAN_RATE=x${arg1}`);
        } else {
          this._setStatus('ERR: USAGE scan <0|1|2.5|5>', true);
        }
        return;
      }

      case 'track': {
        if (arg1 === 'next') {
          this.handlers.onTrackCommand?.({ action: 'NEXT' });
          this._setStatus('OK: LOCK_TARGET -> NEXT PED');
        } else if (arg1 === 'clear') {
          this.handlers.onTrackCommand?.({ action: 'CLEAR' });
          this._setStatus('OK: LOCK_TARGET CLEARED');
        } else if (arg1 === 'ped' || arg1 === 'veh') {
          const numStr = (arg2 || '0').replace(/^(ped_|veh_)/i, '');
          const idx = parseInt(numStr, 10);
          if (Number.isNaN(idx) || idx < 0) {
            this._setStatus(`ERR: INVALID ID [${arg2}]`, true);
          } else {
            this.handlers.onTrackCommand?.({ action: arg1.toUpperCase(), index: idx });
            this._setStatus(`OK: LOCK_TARGET=${arg1.toUpperCase()}_${String(idx).padStart(4, '0')}`);
          }
        } else if (['pulse', 'node'].includes(arg1)) {
          this.handlers.onTrackCommand?.({ action: arg1.toUpperCase() });
          this._setStatus(`OK: LOCK_TARGET=${arg1.toUpperCase()}`);
        } else {
          this._setStatus('ERR: USAGE track <next|ped <id>|veh <id>|pulse|node|clear>', true);
        }
        return;
      }

      case 'layer': {
        const layerAlias = {
          bldg: 'BLDG',
          contour: 'CONTOUR',
          road: 'ROAD',
          stn: 'STN',
          station: 'STN',
          rvr: 'RVR',
          river: 'RVR',
          tree: 'TREE',
          rail: 'RAIL',
          sub: 'SUB_NET',
          sub_net: 'SUB_NET',
          ped: 'PED',
          veh: 'VEH',
          scan: 'SCAN_WAVE',
          scan_wave: 'SCAN_WAVE',
        };
        const targetLayer = layerAlias[arg1];
        if (!targetLayer || !['on', 'off', 'hi', 'lo'].includes(arg2)) {
          this._setStatus('ERR: USAGE layer <bldg|contour|rail|sub|ped|veh|scan> <on|off|hi|lo>', true);
          return;
        }
        if (arg2 === 'hi' || arg2 === 'lo') {
          this.handlers.onLayerGain?.(targetLayer, arg2 === 'hi' ? 1.0 : 0.35);
          this._setStatus(`OK: ${targetLayer} GAIN=${arg2.toUpperCase()}`);
        } else {
          this.handlers.onToggleLayer?.(targetLayer, arg2 === 'on');
          this._setStatus(`OK: ${targetLayer}=${arg2.toUpperCase()}`);
        }
        return;
      }

      default:
        this._setStatus(`ERR: UNBOUND [${cmd}]`, true);
    }
  }
}
