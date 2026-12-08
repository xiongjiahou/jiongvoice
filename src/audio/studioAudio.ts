import type { BgmPresetId } from '../data/defaultScript';

export interface SegmentTimelineEntry {
  id: string;
  startSec: number;
  endSec: number;
}

export interface StitchedMasterResult {
  voiceBuffer: AudioBuffer;
  timeline: SegmentTimelineEntry[];
  introSec: number;
  outroSec: number;
  totalDuration: number;
}

const STUDIO_SAMPLE_RATE = 24000;

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function decodeWavBase64(
  ctx: BaseAudioContext,
  base64: string,
): Promise<AudioBuffer> {
  const bytes = base64ToUint8Array(base64);
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return await ctx.decodeAudioData(copy);
}

/**
 * Resamples an AudioBuffer to targetSampleRate mono Float32Array if needed.
 */
function extractMonoAtSampleRate(
  buffer: AudioBuffer,
  targetRate: number,
): Float32Array {
  const src = buffer.getChannelData(0);
  if (buffer.sampleRate === targetRate) {
    return new Float32Array(src);
  }
  const ratio = buffer.sampleRate / targetRate;
  const newLength = Math.max(1, Math.round(src.length / ratio));
  const out = new Float32Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = src[idx] ?? 0;
    const s1 = src[Math.min(idx + 1, src.length - 1)] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

/**
 * Applies a subtle 12ms fade-in/fade-out on clip edges to eliminate any click between segments.
 */
function applyMicroFades(samples: Float32Array, sampleRate: number): void {
  const fadeSamples = Math.min(Math.floor(sampleRate * 0.012), Math.floor(samples.length / 4));
  for (let i = 0; i < fadeSamples; i++) {
    const gain = i / fadeSamples;
    samples[i] *= gain;
    samples[samples.length - 1 - i] *= gain;
  }
}

/**
 * Stitches individual segment AudioBuffers into a single continuous timeline AudioBuffer
 * with exact trailing pauses plus optional broadcast intro/outro music pads.
 */
export function stitchSegmentsToMaster(
  ctx: BaseAudioContext,
  items: Array<{ id: string; buffer: AudioBuffer; pauseAfter: number }>,
  introSec: number,
  outroSec: number,
): StitchedMasterResult {
  const sampleRate = STUDIO_SAMPLE_RATE;
  const prepared = items.map((item) => {
    const samples = extractMonoAtSampleRate(item.buffer, sampleRate);
    applyMicroFades(samples, sampleRate);
    return {
      id: item.id,
      samples,
      pauseSamples: Math.max(0, Math.round(item.pauseAfter * sampleRate)),
    };
  });

  const introSamples = Math.round(introSec * sampleRate);
  const outroSamples = Math.round(outroSec * sampleRate);

  let speechSamples = 0;
  for (let i = 0; i < prepared.length; i++) {
    speechSamples += prepared[i].samples.length;
    if (i < prepared.length - 1) {
      speechSamples += prepared[i].pauseSamples;
    }
  }

  const totalSamples = Math.max(1, introSamples + speechSamples + outroSamples);
  const masterBuffer = ctx.createBuffer(1, totalSamples, sampleRate);
  const channel = masterBuffer.getChannelData(0);

  const timeline: SegmentTimelineEntry[] = [];
  let cursor = introSamples;

  for (let i = 0; i < prepared.length; i++) {
    const seg = prepared[i];
    const startSec = cursor / sampleRate;
    channel.set(seg.samples, cursor);
    cursor += seg.samples.length;
    const endSec = cursor / sampleRate;
    timeline.push({ id: seg.id, startSec, endSec });
    if (i < prepared.length - 1) {
      cursor += seg.pauseSamples;
    }
  }

  return {
    voiceBuffer: masterBuffer,
    timeline,
    introSec,
    outroSec,
    totalDuration: totalSamples / sampleRate,
  };
}

/**
 * Wraps a single continuous full-episode AudioBuffer with broadcast intro/outro silence pads
 * and calculates proportional paragraph timestamps for live highlight & click-to-seek.
 */
export function buildSingleTakeMaster(
  ctx: BaseAudioContext,
  fullVoiceBuffer: AudioBuffer,
  segments: Array<{ id: string; text: string; pauseAfter: number }>,
  introSec: number,
  outroSec: number,
): StitchedMasterResult {
  const sampleRate = STUDIO_SAMPLE_RATE;
  const speechSamples = extractMonoAtSampleRate(fullVoiceBuffer, sampleRate);
  applyMicroFades(speechSamples, sampleRate);

  const introSamples = Math.round(introSec * sampleRate);
  const outroSamples = Math.round(outroSec * sampleRate);
  const totalSamples = Math.max(1, introSamples + speechSamples.length + outroSamples);

  const masterBuffer = ctx.createBuffer(1, totalSamples, sampleRate);
  masterBuffer.getChannelData(0).set(speechSamples, introSamples);

  const speechDuration = speechSamples.length / sampleRate;
  const weights = segments.map((s) => Math.max(4, s.text.replace(/\s+/g, '').length) + s.pauseAfter * 2.5);
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;

  const timeline: SegmentTimelineEntry[] = [];
  let cursorSec = introSec;
  for (let i = 0; i < segments.length; i++) {
    const segDur = (weights[i] / totalWeight) * speechDuration;
    timeline.push({
      id: segments[i].id,
      startSec: cursorSec,
      endSec: cursorSec + segDur,
    });
    cursorSec += segDur;
  }

  return {
    voiceBuffer: masterBuffer,
    timeline,
    introSec,
    outroSec,
    totalDuration: totalSamples / sampleRate,
  };
}

/**
 * Encodes an AudioBuffer (mono or stereo) into a standard 16-bit PCM WAV Blob.
 */
export function encodeAudioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // 16-bit
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

/**
 * Schedules a warm, musical late-night ambient BGM track into any BaseAudioContext
 * (works identically for live playback and OfflineAudioContext master export).
 */
export function scheduleAmbientBgm(
  ctx: BaseAudioContext,
  destination: AudioNode,
  preset: BgmPresetId,
  startTime: number,
  duration: number,
  options: {
    baseVolume: number;
    introSec: number;
    outroSec: number;
    duckDuringSpeech: boolean;
  },
): { stop: () => void; gainNode: GainNode } {
  const masterGain = ctx.createGain();
  masterGain.connect(destination);

  const stoppers: Array<() => void> = [];
  if (preset === 'none' || duration <= 0.1) {
    masterGain.gain.setValueAtTime(0, startTime);
    return { stop: () => {}, gainNode: masterGain };
  }

  // Broadcast gain envelope: gentle intro swell -> duck under speech -> warm outro swell & fade
  const vol = Math.max(0.0001, options.baseVolume);
  const introEnd = startTime + Math.min(options.introSec, duration * 0.3);
  const outroStart = startTime + Math.max(options.introSec, duration - options.outroSec);
  const endTime = startTime + duration;

  masterGain.gain.setValueAtTime(0.0001, startTime);
  if (options.duckDuringSpeech && options.introSec > 0.3) {
    masterGain.gain.linearRampToValueAtTime(Math.min(0.85, vol * 1.45), startTime + Math.min(1.6, options.introSec * 0.65));
    masterGain.gain.linearRampToValueAtTime(vol, introEnd + 0.5);
  } else {
    masterGain.gain.linearRampToValueAtTime(vol, startTime + Math.min(1.2, duration * 0.25));
  }

  if (options.duckDuringSpeech && options.outroSec > 1.0 && outroStart > introEnd + 0.6) {
    masterGain.gain.setValueAtTime(vol, outroStart - 0.15);
    masterGain.gain.linearRampToValueAtTime(Math.min(0.85, vol * 1.35), outroStart + 0.9);
    masterGain.gain.setValueAtTime(Math.min(0.85, vol * 1.35), Math.max(outroStart + 1.0, endTime - 2.4));
    masterGain.gain.linearRampToValueAtTime(0.0001, endTime);
  } else {
    masterGain.gain.setValueAtTime(vol, Math.max(startTime + 0.2, endTime - 1.5));
    masterGain.gain.linearRampToValueAtTime(0.0001, endTime);
  }

  // Warm stereo low-pass filter to sit gently behind human voice frequencies
  const toneFilter = ctx.createBiquadFilter();
  toneFilter.type = 'lowpass';
  toneFilter.frequency.setValueAtTime(preset === 'rain' ? 1400 : 1050, startTime);
  toneFilter.Q.setValueAtTime(0.6, startTime);
  toneFilter.connect(masterGain);

  if (preset === 'piano') {
    // Subtle echo bus for intimate room resonance
    const delay = ctx.createDelay(1.0);
    delay.delayTime.setValueAtTime(0.42, startTime);
    const feedback = ctx.createGain();
    feedback.gain.setValueAtTime(0.28, startTime);
    const delayFilter = ctx.createBiquadFilter();
    delayFilter.type = 'lowpass';
    delayFilter.frequency.setValueAtTime(750, startTime);
    delay.connect(delayFilter);
    delayFilter.connect(feedback);
    feedback.connect(delay);
    delayFilter.connect(toneFilter);

    // D major / Bm7 / Gmaj7 / Asus4 nostalgic midnight felt-piano progression
    const chords = [
      [146.83, 220.0, 293.66, 369.99, 440.0], // Dmaj
      [123.47, 185.0, 246.94, 293.66, 369.99], // Bm7
      [98.0, 196.0, 246.94, 293.66, 369.99], // Gmaj7
      [110.0, 164.81, 220.0, 277.18, 329.63], // A6/9
    ];

    const stepSec = 0.85;
    let t = startTime;
    let stepIndex = 0;

    while (t < endTime + 0.2) {
      const chordIdx = Math.floor(stepIndex / 6) % chords.length;
      const chord = chords[chordIdx];
      const pattern = [0, 2, 3, 4, 3, 2];
      const noteFreq = chord[pattern[stepIndex % pattern.length]];

      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const noteGain = ctx.createGain();

      osc1.type = 'sine';
      osc2.type = 'triangle';
      osc1.frequency.setValueAtTime(noteFreq, t);
      osc2.frequency.setValueAtTime(noteFreq * 2, t);

      const overtoneGain = ctx.createGain();
      overtoneGain.gain.setValueAtTime(0.08, t);

      const peak = stepIndex % 6 === 0 ? 0.24 : 0.16;
      noteGain.gain.setValueAtTime(0.0001, t);
      noteGain.gain.linearRampToValueAtTime(peak, t + 0.045);
      noteGain.gain.exponentialRampToValueAtTime(0.0008, t + 2.8);

      osc1.connect(noteGain);
      osc2.connect(overtoneGain);
      overtoneGain.connect(noteGain);
      noteGain.connect(toneFilter);
      noteGain.connect(delay);

      osc1.start(t);
      osc2.start(t);
      osc1.stop(Math.min(t + 3.0, endTime + 0.5));
      osc2.stop(Math.min(t + 3.0, endTime + 0.5));

      stoppers.push(() => {
        try {
          osc1.stop();
          osc2.stop();
        } catch {
          // already stopped
        }
      });

      t += stepSec;
      stepIndex++;
    }
  } else if (preset === 'rain') {
    // Seamless 4-second looping pink-noise rain texture
    const noiseLen = Math.floor(ctx.sampleRate * 4);
    const noiseBuffer = ctx.createBuffer(2, noiseLen, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = noiseBuffer.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < noiseLen; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.045;
        b6 = white * 0.115926;
      }
    }

    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;
    noiseSrc.loop = true;

    const rainBand = ctx.createBiquadFilter();
    rainBand.type = 'bandpass';
    rainBand.frequency.setValueAtTime(880, startTime);
    rainBand.Q.setValueAtTime(0.45, startTime);

    const rainGain = ctx.createGain();
    rainGain.gain.setValueAtTime(0.75, startTime);

    noiseSrc.connect(rainBand);
    rainBand.connect(rainGain);
    rainGain.connect(toneFilter);

    noiseSrc.start(startTime);
    noiseSrc.stop(endTime + 0.2);
    stoppers.push(() => {
      try {
        noiseSrc.stop();
      } catch {
        // ignore
      }
    });

    // Subtle warm distant harmonic pad underneath the rain
    const padNotes = [146.83, 220.0, 293.66, 329.63]; // Dadd9
    padNotes.forEach((freq) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, startTime);
      const padGain = ctx.createGain();
      padGain.gain.setValueAtTime(0.045, startTime);
      osc.connect(padGain);
      padGain.connect(toneFilter);
      osc.start(startTime);
      osc.stop(endTime + 0.2);
      stoppers.push(() => {
        try {
          osc.stop();
        } catch {
          // ignore
        }
      });
    });
  } else if (preset === 'vinyl') {
    // Gentle analog vinyl crackle loop
    const vinylLen = Math.floor(ctx.sampleRate * 5);
    const vinylBuf = ctx.createBuffer(2, vinylLen, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = vinylBuf.getChannelData(ch);
      for (let i = 0; i < vinylLen; i++) {
        let s = (Math.random() * 2 - 1) * 0.008;
        if (Math.random() < 0.00045) {
          s += (Math.random() * 2 - 1) * 0.14;
        }
        data[i] = s;
      }
    }
    const vinylSrc = ctx.createBufferSource();
    vinylSrc.buffer = vinylBuf;
    vinylSrc.loop = true;
    const vinylGain = ctx.createGain();
    vinylGain.gain.setValueAtTime(0.65, startTime);
    vinylSrc.connect(vinylGain);
    vinylGain.connect(masterGain);
    vinylSrc.start(startTime);
    vinylSrc.stop(endTime + 0.2);
    stoppers.push(() => {
      try {
        vinylSrc.stop();
      } catch {
        // ignore
      }
    });

    // Warm electric piano seventh chords (Fmaj7 -> Em7 -> Dm9 -> Cmaj7)
    const epChords = [
      [174.61, 220.0, 261.63, 329.63],
      [164.81, 196.0, 246.94, 293.66],
      [146.83, 220.0, 261.63, 329.63],
      [130.81, 196.0, 246.94, 329.63],
    ];

    const chordDur = 4.6;
    let t = startTime;
    let idx = 0;
    while (t < endTime + 0.2) {
      const chord = epChords[idx % epChords.length];
      for (const freq of chord) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.09, t + 0.35);
        g.gain.exponentialRampToValueAtTime(0.001, t + chordDur + 0.3);
        osc.connect(g);
        g.connect(toneFilter);
        osc.start(t);
        osc.stop(Math.min(t + chordDur + 0.5, endTime + 0.3));
        stoppers.push(() => {
          try {
            osc.stop();
          } catch {
            // ignore
          }
        });
      }
      t += chordDur;
      idx++;
    }
  }

  return {
    gainNode: masterGain,
    stop: () => {
      for (const fn of stoppers) fn();
      try {
        masterGain.disconnect();
      } catch {
        // ignore
      }
    },
  };
}

/**
 * Renders a complete stereo WAV Blob mixing the stitched voiceover + selected BGM preset
 * with broadcast intro/outro fades and vocal ducking via OfflineAudioContext.
 */
export async function renderMixedMasterWav(
  master: StitchedMasterResult,
  bgmPreset: BgmPresetId,
  bgmVolume: number,
  voiceVolume: number,
): Promise<Blob> {
  if (bgmPreset === 'none') {
    return encodeAudioBufferToWavBlob(master.voiceBuffer);
  }

  const sampleRate = STUDIO_SAMPLE_RATE;
  const totalFrames = Math.ceil(master.totalDuration * sampleRate);
  const offlineCtx = new OfflineAudioContext(2, totalFrames, sampleRate);

  const voiceSrc = offlineCtx.createBufferSource();
  voiceSrc.buffer = master.voiceBuffer;
  const voiceGain = offlineCtx.createGain();
  voiceGain.gain.setValueAtTime(voiceVolume, 0);
  voiceSrc.connect(voiceGain);
  voiceGain.connect(offlineCtx.destination);
  voiceSrc.start(0);

  scheduleAmbientBgm(offlineCtx, offlineCtx.destination, bgmPreset, 0, master.totalDuration, {
    baseVolume: bgmVolume,
    introSec: master.introSec,
    outroSec: master.outroSec,
    duckDuringSpeech: true,
  });

  const rendered = await offlineCtx.startRendering();
  return encodeAudioBufferToWavBlob(rendered);
}

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
