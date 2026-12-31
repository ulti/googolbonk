// Retro Windows 95 Web Audio Synthesizer for GoogolBonk
(function (global) {
  class RetroSfx {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.muted = false;
      this.volume = 0.8;
    }

    unlock() {
      if (!this.ctx) {
        const AudioCtx = global.AudioContext || global.webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
          this.masterGain = this.ctx.createGain();
          this.masterGain.gain.value = this.muted ? 0 : this.volume;
          this.masterGain.connect(this.ctx.destination);
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }

    setVolume(v) {
      this.volume = Math.max(0, Math.min(1, Number(v) || 0));
      if (this.masterGain && !this.muted) {
        this.masterGain.gain.value = this.volume;
      }
    }

    setMuted(m) {
      this.muted = Boolean(m);
      if (this.masterGain) {
        this.masterGain.gain.value = this.muted ? 0 : this.volume;
      }
    }

    _tone(freq, dur, type = 'square', gainVal = 0.08, endFreq = null, delay = 0) {
      if (this.muted || this.volume <= 0) return;
      this.unlock();
      if (!this.ctx || !this.masterGain) return;

      const t0 = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (endFreq !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
      }

      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(gainVal, t0 + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + dur + 0.01);
    }

    paddleBounce(pitchOffset = 0, spinAmount = 0) {
      this._tone(440 + pitchOffset * 60, 0.075, 'square', 0.08, 520 + pitchOffset * 60);
      const absSpin = Math.abs(spinAmount);
      if (absSpin > 0.35) {
        // Subtle whip-shimmer harmonic when slicing spin onto the ball
        const base = 620 + Math.min(1, absSpin) * 340;
        this._tone(base, 0.11, 'triangle', 0.055, base * 1.32, 0.012);
      }
    }

    wallBounce() {
      this._tone(260, 0.055, 'square', 0.06, 220);
    }

    brickBreak(rowIndex = 0) {
      const base = 360 + Math.max(0, 7 - rowIndex) * 55;
      this._tone(base, 0.08, 'square', 0.075, base * 1.35);
    }

    brickSteel() {
      this._tone(820, 0.05, 'triangle', 0.09, 640);
      this._tone(1240, 0.04, 'square', 0.04, 980, 0.015);
    }

    lavaDelete() {
      // Sizzling downward + crackle sweep
      this._tone(680, 0.14, 'sawtooth', 0.09, 130);
      this._tone(920, 0.08, 'square', 0.05, 240, 0.02);
    }

    boomerangLaunch() {
      this._tone(320, 0.14, 'triangle', 0.09, 660);
      this._tone(660, 0.12, 'triangle', 0.07, 420, 0.11);
    }

    boomerangReturn(returnsLeft) {
      const top = returnsLeft > 0 ? 780 : 580;
      this._tone(220, 0.16, 'triangle', 0.09, top);
      this._tone(top, 0.12, 'sine', 0.07, top * 0.75, 0.14);
    }

    powerupPickup() {
      this._tone(523.25, 0.07, 'square', 0.07, null, 0.0);
      this._tone(659.25, 0.07, 'square', 0.07, null, 0.055);
      this._tone(783.99, 0.09, 'square', 0.07, null, 0.11);
      this._tone(1046.5, 0.13, 'square', 0.075, null, 0.165);
    }

    laserFire() {
      this._tone(1100, 0.06, 'sawtooth', 0.045, 280);
    }

    laserCharge(charge, maxCharge) {
      const ratio = Math.min(1, charge / Math.max(1, maxCharge));
      const f = 380 + ratio * 480;
      this._tone(f, 0.07, 'triangle', 0.06, f * 1.25);
    }

    laserVolley(tier = 1) {
      const count = Math.min(4, 1 + Math.floor(tier / 2));
      for (let i = 0; i < count; i++) {
        this._tone(1250 - i * 110, 0.09, 'sawtooth', 0.055, 240, i * 0.032);
      }
    }

    wallChip() {
      this._tone(340, 0.06, 'square', 0.075, 190);
      this._tone(520, 0.04, 'triangle', 0.05, 300, 0.015);
    }

    wallBreak() {
      this._tone(260, 0.12, 'sawtooth', 0.09, 75);
      this._tone(170, 0.14, 'square', 0.07, 55, 0.04);
    }

    ballLost() {
      this._tone(240, 0.18, 'sawtooth', 0.08, 90);
      this._tone(150, 0.22, 'square', 0.07, 65, 0.14);
    }

    levelClear() {
      const notes = [523.25, 659.25, 783.99, 1046.5, 987.77, 1046.5];
      notes.forEach((n, i) => {
        this._tone(n, i === notes.length - 1 ? 0.25 : 0.09, 'square', 0.075, null, i * 0.085);
      });
    }

    playerJoin() {
      // Friendly Win95-flavored triad chime
      this._tone(523.25, 0.16, 'triangle', 0.075, null, 0.0);
      this._tone(659.25, 0.18, 'triangle', 0.075, null, 0.06);
      this._tone(783.99, 0.24, 'triangle', 0.08, null, 0.12);
    }

    ceilingDrop() {
      this._tone(180, 0.09, 'square', 0.06, 130);
    }

    iceFrost() {
      this._tone(1320, 0.07, 'sine', 0.055, 1760, 0.0);
      this._tone(1760, 0.09, 'triangle', 0.05, 2240, 0.04);
    }

    iceShatter() {
      this._tone(1560, 0.06, 'triangle', 0.06, 980, 0.0);
      this._tone(2100, 0.07, 'sine', 0.05, 1280, 0.03);
    }
  }

  global.RetroSfx = RetroSfx;
})(window);
