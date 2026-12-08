import React, { useEffect, useMemo, useRef } from 'react';

interface WaveformVisualizerProps {
  audioBuffer: AudioBuffer | null;
  analyser: AnalyserNode | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  onSeek: (timeSec: number) => void;
}

const BAR_COUNT = 72;

export const WaveformVisualizer: React.FC<WaveformVisualizerProps> = ({
  audioBuffer,
  analyser,
  isPlaying,
  currentTime,
  duration,
  onSeek,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);

  // Precompute static waveform peaks from the stitched master AudioBuffer
  const staticPeaks = useMemo(() => {
    if (!audioBuffer) {
      // Quiet studio baseline wave before synthesis
      return Array.from({ length: BAR_COUNT }, (_, i) => {
        const wave = Math.sin(i * 0.24) * 0.14 + Math.cos(i * 0.11) * 0.08 + 0.24;
        return Math.max(0.08, Math.min(0.45, wave));
      });
    }

    const channel = audioBuffer.getChannelData(0);
    const blockSize = Math.max(1, Math.floor(channel.length / BAR_COUNT));
    const peaks: number[] = [];
    let maxPeak = 0.001;

    for (let i = 0; i < BAR_COUNT; i++) {
      const start = i * blockSize;
      const end = Math.min(channel.length, start + blockSize);
      let sumSq = 0;
      const stride = Math.max(1, Math.floor((end - start) / 256));
      let count = 0;
      for (let j = start; j < end; j += stride) {
        const v = channel[j];
        sumSq += v * v;
        count++;
      }
      const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
      peaks.push(rms);
      if (rms > maxPeak) maxPeak = rms;
    }

    return peaks.map((p) => Math.max(0.09, Math.min(1, p / maxPeak)));
  }, [audioBuffer]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const freqData = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(rect.height * dpr));

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const width = rect.width;
      const height = rect.height;
      const progress = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
      const playedIndex = Math.floor(progress * BAR_COUNT);

      let liveEnergy = 0;
      if (isPlaying && analyser && freqData) {
        analyser.getByteFrequencyData(freqData);
        let sum = 0;
        const limit = Math.min(48, freqData.length);
        for (let i = 0; i < limit; i++) sum += freqData[i];
        liveEnergy = sum / (limit * 255);
      }

      const gap = 3;
      const barWidth = Math.max(2, (width - gap * (BAR_COUNT - 1)) / BAR_COUNT);
      const centerY = height / 2;

      for (let i = 0; i < BAR_COUNT; i++) {
        let amp = staticPeaks[i];
        if (isPlaying && analyser && freqData) {
          const binIdx = Math.min(freqData.length - 1, Math.floor((i / BAR_COUNT) * 64));
          const liveBin = freqData[binIdx] / 255;
          if (!audioBuffer) {
            amp = Math.max(0.12, liveBin * 0.9);
          } else {
            const distFromHead = Math.abs(i - playedIndex);
            const boost = distFromHead < 4 ? (1 - distFromHead / 4) * liveEnergy * 0.45 : 0;
            amp = Math.min(1, amp + boost);
          }
        }

        const barH = Math.max(4, amp * (height - 10));
        const x = i * (barWidth + gap);
        const y = centerY - barH / 2;

        if (!audioBuffer) {
          ctx.fillStyle = isPlaying ? 'rgba(224, 164, 88, 0.55)' : 'rgba(154, 152, 146, 0.22)';
        } else if (i <= playedIndex) {
          ctx.fillStyle = '#E0A458';
        } else {
          ctx.fillStyle = 'rgba(236, 234, 228, 0.2)';
        }

        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barH, 2);
        ctx.fill();
      }

      // Subtle vertical playhead line when audio is ready
      if (audioBuffer && duration > 0) {
        const playheadX = progress * width;
        ctx.fillStyle = '#F5DFBE';
        ctx.fillRect(Math.max(0, Math.min(width - 1.5, playheadX)), 2, 1.5, height - 4);
      }

      ctx.restore();

      if (isPlaying) {
        rafRef.current = requestAnimationFrame(draw);
      }
    };

    draw();

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [audioBuffer, analyser, isPlaying, currentTime, duration, staticPeaks]);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!audioBuffer || duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * duration);
  };

  return (
    <div
      role="slider"
      tabIndex={audioBuffer ? 0 : -1}
      aria-label="播放进度波形条"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(currentTime)}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (!audioBuffer || duration <= 0) return;
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          onSeek(Math.min(duration, currentTime + 5));
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          onSeek(Math.max(0, currentTime - 5));
        }
      }}
      className={`relative h-16 w-full select-none rounded-lg bg-[#0F1115] px-2 py-2 border border-[#22262E] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0A458] ${
        audioBuffer ? 'cursor-pointer hover:border-[#343A46]' : 'cursor-default'
      }`}
    >
      <canvas ref={canvasRef} className="h-full w-full block" />
    </div>
  );
};
