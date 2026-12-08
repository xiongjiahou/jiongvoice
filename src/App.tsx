import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Loader2,
  Mic,
  Music,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Square,
  Upload,
  Volume2,
} from 'lucide-react';
import {
  BGM_PRESETS,
  DEFAULT_CORRECTIONS,
  DEFAULT_EPISODE_TITLE,
  DEFAULT_SEGMENTS,
  VOICE_PERSONAS,
  type BgmPresetId,
  type ScriptCorrection,
  type ScriptSegment,
  type VoicePersona,
} from './data/defaultScript';
import {
  buildSingleTakeMaster,
  decodeWavBase64,
  encodeAudioBufferToWavBlob,
  formatTimecode,
  renderMixedMasterWav,
  scheduleAmbientBgm,
  stitchSegmentsToMaster,
  type StitchedMasterResult,
} from './audio/studioAudio';
import { WaveformVisualizer } from './components/WaveformVisualizer';
import { SegmentRow, type SegmentAudioState } from './components/SegmentRow';
import { ScriptImportModal } from './components/ScriptImportModal';

const HERO_IMAGE_SRC = '/src/assets/images/studio_night_desk_1796611688324.jpg';
const COVER_IMAGE_SRC = '/src/assets/images/cover_let_them_1796611688472.jpg';

type TtsModelId = 'gemini-3.8-flash-tts' | 'gemini-3.8-flash-lite-tts';

export default function App() {
  const [episodeTitle, setEpisodeTitle] = useState(DEFAULT_EPISODE_TITLE);
  const [segments, setSegments] = useState<ScriptSegment[]>(DEFAULT_SEGMENTS);
  const [corrections, setCorrections] = useState<ScriptCorrection[]>(DEFAULT_CORRECTIONS);
  const [showCorrections, setShowCorrections] = useState(false);

  // Voice & synthesis settings
  const [voiceId, setVoiceId] = useState<VoicePersona['id']>('Kore');
  const [ttsModel, setTtsModel] = useState<TtsModelId>('gemini-3.8-flash-lite-tts');
  const [audioMap, setAudioMap] = useState<Record<string, SegmentAudioState>>({});

  // Full-episode synthesis state (single-request synthesis prevents Free Tier 3 RPM 429 throttling)
  const [isBatchGenerating, setIsBatchGenerating] = useState(false);
  const [hasFullTake, setHasFullTake] = useState(false);
  const [fullTakeStale, setFullTakeStale] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const fullTakeBufferRef = useRef<AudioBuffer | null>(null);
  const fullAbortRef = useRef<AbortController | null>(null);

  // Mixer settings
  const [bgmPreset, setBgmPreset] = useState<BgmPresetId>('piano');
  const [bgmVolume, setBgmVolume] = useState(0.24);
  const [voiceVolume, setVoiceVolume] = useState(1.0);
  const [introSec, setIntroSec] = useState(2.5);
  const [outroSec, setOutroSec] = useState(4.0);

  // Playback state
  const [masterResult, setMasterResult] = useState<StitchedMasterResult | null>(null);
  const [isPlayingMaster, setIsPlayingMaster] = useState(false);
  const [isAuditioningBgm, setIsAuditioningBgm] = useState(false);
  const [auditioningSegmentId, setAuditioningSegmentId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [isExportingWav, setIsExportingWav] = useState<'mixed' | 'dry' | null>(null);
  const [copiedAnnotated, setCopiedAnnotated] = useState(false);

  // UI modals & image fallbacks
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [coverImgFailed, setCoverImgFailed] = useState(false);

  // Web Audio runtime refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const decodedCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
  const voiceSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const voiceGainRef = useRef<GainNode | null>(null);
  const bgmHandleRef = useRef<{ stop: () => void; gainNode: GainNode } | null>(null);
  const playbackStartCtxTimeRef = useRef<number>(0);
  const playbackStartOffsetRef = useRef<number>(0);
  const progressRafRef = useRef<number | null>(null);

  const selectedVoice = useMemo(
    () => VOICE_PERSONAS.find((v) => v.id === voiceId) ?? VOICE_PERSONAS[0],
    [voiceId],
  );
  const selectedBgm = useMemo(
    () => BGM_PRESETS.find((b) => b.id === bgmPreset) ?? BGM_PRESETS[0],
    [bgmPreset],
  );

  const totalChars = useMemo(
    () => segments.reduce((sum, s) => sum + s.text.replace(/\s+/g, '').length, 0),
    [segments],
  );
  const readyCount = useMemo(
    () =>
      hasFullTake
        ? segments.length
        : segments.filter((s) => audioMap[s.id]?.status === 'ready').length,
    [hasFullTake, segments, audioMap],
  );
  const estimatedSeconds = useMemo(() => {
    if (masterResult && (hasFullTake || readyCount === segments.length)) {
      return masterResult.totalDuration;
    }
    const speechEst = totalChars / 3.2; // ~192 chars/min calm night radio pace
    const pausesEst = segments.reduce((acc, s) => acc + s.pauseAfter, 0);
    return speechEst + pausesEst + (bgmPreset === 'none' ? 0 : introSec + outroSec);
  }, [masterResult, hasFullTake, readyCount, segments, totalChars, bgmPreset, introSec, outroSec]);

  const ensureAudioContext = useCallback(() => {
    if (!audioCtxRef.current) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.8;
      analyser.connect(ctx.destination);
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
    }
    if (audioCtxRef.current.state === 'suspended') {
      void audioCtxRef.current.resume();
    }
    return {
      ctx: audioCtxRef.current,
      analyser: analyserRef.current!,
    };
  }, []);

  const stopAllPlayback = useCallback((resetOffset = false) => {
    if (progressRafRef.current !== null) {
      cancelAnimationFrame(progressRafRef.current);
      progressRafRef.current = null;
    }
    if (voiceSourceRef.current) {
      try {
        voiceSourceRef.current.onended = null;
        voiceSourceRef.current.stop();
        voiceSourceRef.current.disconnect();
      } catch {
        // already stopped
      }
      voiceSourceRef.current = null;
    }
    if (bgmHandleRef.current) {
      bgmHandleRef.current.stop();
      bgmHandleRef.current = null;
    }
    setIsPlayingMaster(false);
    setIsAuditioningBgm(false);
    setAuditioningSegmentId(null);
    if (resetOffset) {
      setCurrentTime(0);
      playbackStartOffsetRef.current = 0;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopAllPlayback(false);
      if (audioCtxRef.current) {
        void audioCtxRef.current.close();
      }
    };
  }, [stopAllPlayback]);

  // Rebuild master AudioBuffer whenever ready segments, full take, pauses, or intro/outro change
  useEffect(() => {
    const effectiveIntro = bgmPreset === 'none' ? 0.3 : introSec;
    const effectiveOutro = bgmPreset === 'none' ? 0.5 : outroSec;

    if (hasFullTake && fullTakeBufferRef.current) {
      const { ctx } = ensureAudioContext();
      const singleMaster = buildSingleTakeMaster(
        ctx,
        fullTakeBufferRef.current,
        segments,
        effectiveIntro,
        effectiveOutro,
      );
      setMasterResult(singleMaster);
      return;
    }

    const readyItems: Array<{ id: string; buffer: AudioBuffer; pauseAfter: number }> = [];
    for (const seg of segments) {
      const buf = decodedCacheRef.current.get(seg.id);
      if (buf && audioMap[seg.id]?.status === 'ready') {
        readyItems.push({ id: seg.id, buffer: buf, pauseAfter: seg.pauseAfter });
      }
    }

    if (readyItems.length === 0) {
      setMasterResult(null);
      return;
    }

    const { ctx } = ensureAudioContext();
    const stitched = stitchSegmentsToMaster(ctx, readyItems, effectiveIntro, effectiveOutro);
    setMasterResult(stitched);
  }, [segments, audioMap, hasFullTake, introSec, outroSec, bgmPreset, ensureAudioContext]);

  // Live gain adjustment while master or BGM audition is playing
  useEffect(() => {
    if (voiceGainRef.current && audioCtxRef.current) {
      voiceGainRef.current.gain.setTargetAtTime(voiceVolume, audioCtxRef.current.currentTime, 0.04);
    }
  }, [voiceVolume]);

  useEffect(() => {
    if (bgmHandleRef.current && audioCtxRef.current) {
      bgmHandleRef.current.gainNode.gain.setTargetAtTime(
        Math.max(0.0001, bgmVolume),
        audioCtxRef.current.currentTime,
        0.06,
      );
    }
  }, [bgmVolume]);

  // Determine which paragraph is currently highlighted during master playback
  const activeSegmentId = useMemo(() => {
    if (!masterResult || (!isPlayingMaster && currentTime === 0)) return null;
    const hit = masterResult.timeline.find(
      (entry) => currentTime >= entry.startSec && currentTime <= entry.endSec + 0.35,
    );
    return hit?.id ?? null;
  }, [masterResult, isPlayingMaster, currentTime]);

  // Synthesize one segment via backend Gemini 3.8 TTS API
  const synthesizeSegment = useCallback(
    async (
      seg: ScriptSegment,
      targetVoice: VoicePersona = selectedVoice,
      targetModel: TtsModelId = ttsModel,
    ): Promise<AudioBuffer | null> => {
      setGlobalError(null);
      setAudioMap((prev) => ({
        ...prev,
        [seg.id]: {
          ...prev[seg.id],
          status: 'generating',
          errorMessage: undefined,
        },
      }));

      try {
        const composedStyle = `${targetVoice.baseStyle} Delivery direction for this paragraph: ${seg.styleDirection}`;
        const res = await fetch('/api/tts/segment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: seg.text,
            voiceName: targetVoice.id,
            stylePrompt: composedStyle,
            model: targetModel,
          }),
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || '合成失败，请稍后重试。');
        }

        const { ctx } = ensureAudioContext();
        const audioBuffer = await decodeWavBase64(ctx, data.audioBase64);
        decodedCacheRef.current.set(seg.id, audioBuffer);

        setAudioMap((prev) => ({
          ...prev,
          [seg.id]: {
            status: 'ready',
            audioBase64: data.audioBase64,
            durationSec: audioBuffer.duration,
            stale: false,
            errorMessage: undefined,
          },
        }));

        return audioBuffer;
      } catch (err) {
        const message = err instanceof Error ? err.message : '语音合成失败。';
        setAudioMap((prev) => ({
          ...prev,
          [seg.id]: {
            ...prev[seg.id],
            status: 'error',
            errorMessage: message,
          },
        }));
        setGlobalError(message);
        return null;
      }
    },
    [selectedVoice, ttsModel, ensureAudioContext],
  );

  // Play a single segment audio buffer (with optional subtle BGM)
  const playSingleSegmentBuffer = useCallback(
    (segId: string, buffer: AudioBuffer) => {
      stopAllPlayback(false);
      const { ctx, analyser } = ensureAudioContext();

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const vGain = ctx.createGain();
      vGain.gain.setValueAtTime(voiceVolume, ctx.currentTime);
      src.connect(vGain);
      vGain.connect(analyser);

      if (bgmPreset !== 'none') {
        bgmHandleRef.current = scheduleAmbientBgm(
          ctx,
          analyser,
          bgmPreset,
          ctx.currentTime,
          buffer.duration + 0.8,
          {
            baseVolume: bgmVolume,
            introSec: 0.4,
            outroSec: 0.6,
            duckDuringSpeech: false,
          },
        );
      }

      voiceSourceRef.current = src;
      voiceGainRef.current = vGain;
      setAuditioningSegmentId(segId);

      src.onended = () => {
        if (voiceSourceRef.current === src) {
          stopAllPlayback(false);
        }
      };

      src.start(ctx.currentTime);
    },
    [stopAllPlayback, ensureAudioContext, voiceVolume, bgmPreset, bgmVolume],
  );

  const handleAuditionOrSynthesize = useCallback(
    async (segId: string) => {
      if (auditioningSegmentId === segId) {
        stopAllPlayback(false);
        return;
      }

      const seg = segments.find((s) => s.id === segId);
      if (!seg) return;

      const state = audioMap[segId];
      const cached = decodedCacheRef.current.get(segId);

      if (state?.status === 'ready' && !state.stale && cached) {
        playSingleSegmentBuffer(segId, cached);
        return;
      }

      const generated = await synthesizeSegment(seg);
      if (generated) {
        playSingleSegmentBuffer(segId, generated);
      }
    },
    [auditioningSegmentId, stopAllPlayback, segments, audioMap, playSingleSegmentBuffer, synthesizeSegment],
  );

  const handleRegenerateSegment = useCallback(
    async (segId: string) => {
      const seg = segments.find((s) => s.id === segId);
      if (!seg) return;
      if (auditioningSegmentId === segId) {
        stopAllPlayback(false);
      }
      const generated = await synthesizeSegment(seg);
      if (generated) {
        playSingleSegmentBuffer(segId, generated);
      }
    },
    [segments, auditioningSegmentId, stopAllPlayback, synthesizeSegment, playSingleSegmentBuffer],
  );

  // Master broadcast playback with exact seek + synced BGM bed
  const startMasterPlayback = useCallback(
    (offsetSec: number, overrideMaster?: StitchedMasterResult) => {
      const activeMaster = overrideMaster ?? masterResult;
      if (!activeMaster) return;

      stopAllPlayback(false);
      const { ctx, analyser } = ensureAudioContext();
      const clampedOffset = Math.max(0, Math.min(activeMaster.totalDuration - 0.05, offsetSec));
      const remaining = Math.max(0.05, activeMaster.totalDuration - clampedOffset);

      const src = ctx.createBufferSource();
      src.buffer = activeMaster.voiceBuffer;
      const vGain = ctx.createGain();
      vGain.gain.setValueAtTime(voiceVolume, ctx.currentTime);
      src.connect(vGain);
      vGain.connect(analyser);

      if (bgmPreset !== 'none') {
        const remainingIntro = Math.max(0, activeMaster.introSec - clampedOffset);
        bgmHandleRef.current = scheduleAmbientBgm(
          ctx,
          analyser,
          bgmPreset,
          ctx.currentTime,
          remaining,
          {
            baseVolume: bgmVolume,
            introSec: remainingIntro,
            outroSec: activeMaster.outroSec,
            duckDuringSpeech: true,
          },
        );
      }

      voiceSourceRef.current = src;
      voiceGainRef.current = vGain;
      playbackStartCtxTimeRef.current = ctx.currentTime;
      playbackStartOffsetRef.current = clampedOffset;
      setCurrentTime(clampedOffset);
      setIsPlayingMaster(true);

      src.onended = () => {
        if (voiceSourceRef.current === src) {
          stopAllPlayback(true);
        }
      };

      src.start(ctx.currentTime, clampedOffset);

      const tick = () => {
        if (!audioCtxRef.current || voiceSourceRef.current !== src) return;
        const elapsed =
          playbackStartOffsetRef.current +
          (audioCtxRef.current.currentTime - playbackStartCtxTimeRef.current);
        if (elapsed >= activeMaster.totalDuration) {
          setCurrentTime(activeMaster.totalDuration);
          return;
        }
        setCurrentTime(elapsed);
        progressRafRef.current = requestAnimationFrame(tick);
      };
      progressRafRef.current = requestAnimationFrame(tick);
    },
    [masterResult, stopAllPlayback, ensureAudioContext, voiceVolume, bgmPreset, bgmVolume],
  );

  const handleToggleMasterPlay = () => {
    if (isPlayingMaster) {
      const pausedAt = currentTime;
      stopAllPlayback(false);
      setCurrentTime(pausedAt);
      playbackStartOffsetRef.current = pausedAt;
      return;
    }
    if (!masterResult) return;
    const startAt = currentTime >= masterResult.totalDuration - 0.15 ? 0 : currentTime;
    startMasterPlayback(startAt);
  };

  // Generate the entire episode in ONE single API request to stay well within Free Tier RPM quotas
  const handleGenerateAll = async () => {
    if (isBatchGenerating) {
      fullAbortRef.current?.abort();
      fullAbortRef.current = null;
      setIsBatchGenerating(false);
      return;
    }

    stopAllPlayback(false);
    setGlobalError(null);

    if (hasFullTake && !fullTakeStale && masterResult) {
      startMasterPlayback(0);
      return;
    }

    const activeSegments = segments.filter((s) => s.text.trim().length > 0);
    if (activeSegments.length === 0) {
      setGlobalError('文稿为空，请先输入配音内容。');
      return;
    }

    const controller = new AbortController();
    fullAbortRef.current = controller;
    setIsBatchGenerating(true);

    try {
      const res = await fetch('/api/tts/full', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          segments: activeSegments.map((s) => ({
            text: s.text,
            cueLabel: s.cueLabel,
            pauseAfter: s.pauseAfter,
          })),
          voiceName: selectedVoice.id,
          baseStyle: selectedVoice.baseStyle,
          model: ttsModel,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '整篇语音合成失败，请稍后重试。');
      }

      const { ctx } = ensureAudioContext();
      const decodedFull = await decodeWavBase64(ctx, data.audioBase64);
      fullTakeBufferRef.current = decodedFull;
      setHasFullTake(true);
      setFullTakeStale(false);

      const effectiveIntro = bgmPreset === 'none' ? 0.3 : introSec;
      const effectiveOutro = bgmPreset === 'none' ? 0.5 : outroSec;
      const singleMaster = buildSingleTakeMaster(
        ctx,
        decodedFull,
        segments,
        effectiveIntro,
        effectiveOutro,
      );
      setMasterResult(singleMaster);
      startMasterPlayback(0, singleMaster);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setGlobalError(err instanceof Error ? err.message : '语音合成失败，请稍后重试。');
    } finally {
      if (fullAbortRef.current === controller) {
        fullAbortRef.current = null;
      }
      setIsBatchGenerating(false);
    }
  };

  // Standalone BGM audition so user can feel the late-night atmosphere immediately
  const handleToggleBgmAudition = () => {
    if (isAuditioningBgm) {
      stopAllPlayback(false);
      return;
    }
    if (bgmPreset === 'none') return;
    stopAllPlayback(false);
    const { ctx, analyser } = ensureAudioContext();
    bgmHandleRef.current = scheduleAmbientBgm(ctx, analyser, bgmPreset, ctx.currentTime, 24, {
      baseVolume: Math.max(0.22, bgmVolume),
      introSec: 1.0,
      outroSec: 2.0,
      duckDuringSpeech: false,
    });
    setIsAuditioningBgm(true);
  };

  // Switch voice -> mark existing synthesized audio stale so user knows to re-synthesize
  const handleSelectVoice = (newVoiceId: VoicePersona['id']) => {
    if (newVoiceId === voiceId) return;
    setVoiceId(newVoiceId);
    if (hasFullTake) setFullTakeStale(true);
    setAudioMap((prev) => {
      const next: Record<string, SegmentAudioState> = {};
      for (const [k, v] of Object.entries(prev)) {
        next[k] = v.status === 'ready' ? { ...v, stale: true } : v;
      }
      return next;
    });
  };

  const handleSelectBgm = (preset: BgmPresetId) => {
    setBgmPreset(preset);
    if (isAuditioningBgm) {
      stopAllPlayback(false);
      if (preset !== 'none') {
        const { ctx, analyser } = ensureAudioContext();
        bgmHandleRef.current = scheduleAmbientBgm(ctx, analyser, preset, ctx.currentTime, 24, {
          baseVolume: Math.max(0.22, bgmVolume),
          introSec: 0.8,
          outroSec: 2.0,
          duckDuringSpeech: false,
        });
        setIsAuditioningBgm(true);
      }
    }
  };

  // Segment editing handlers
  const handleChangeText = (id: string, text: string) => {
    setSegments((prev) => prev.map((s) => (s.id === id ? { ...s, text } : s)));
    if (hasFullTake) setFullTakeStale(true);
    setAudioMap((prev) =>
      prev[id]?.status === 'ready' ? { ...prev, [id]: { ...prev[id], stale: true } } : prev,
    );
  };

  const handleChangeEmotion = (id: string, cueLabel: string, styleDirection: string) => {
    setSegments((prev) =>
      prev.map((s) => (s.id === id ? { ...s, cueLabel, styleDirection } : s)),
    );
    if (hasFullTake) setFullTakeStale(true);
    setAudioMap((prev) =>
      prev[id]?.status === 'ready' ? { ...prev, [id]: { ...prev[id], stale: true } } : prev,
    );
  };

  const handleChangePause = (id: string, pauseAfter: number) => {
    setSegments((prev) => prev.map((s) => (s.id === id ? { ...s, pauseAfter } : s)));
  };

  const handleInsertBelow = (id: string) => {
    const newSeg: ScriptSegment = {
      id: `seg-${Date.now()}`,
      text: '',
      cueLabel: '娓娓道来',
      styleDirection: 'Warm, calm late-night Chinese FM storytelling, gentle unhurried phrasing.',
      pauseAfter: 1.2,
    };
    if (hasFullTake) setFullTakeStale(true);
    setSegments((prev) => {
      const idx = prev.findIndex((s) => s.id === id);
      if (idx === -1) return [...prev, newSeg];
      return [...prev.slice(0, idx + 1), newSeg, ...prev.slice(idx + 1)];
    });
  };

  const handleDeleteSegment = (id: string) => {
    if (segments.length <= 1) return;
    if (auditioningSegmentId === id) stopAllPlayback(false);
    decodedCacheRef.current.delete(id);
    if (hasFullTake) setFullTakeStale(true);
    setSegments((prev) => prev.filter((s) => s.id !== id));
    setAudioMap((prev) => {
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
  };

  const handleResetDefaultScript = () => {
    stopAllPlayback(true);
    decodedCacheRef.current.clear();
    fullTakeBufferRef.current = null;
    setHasFullTake(false);
    setFullTakeStale(false);
    setAudioMap({});
    setMasterResult(null);
    setEpisodeTitle(DEFAULT_EPISODE_TITLE);
    setSegments(DEFAULT_SEGMENTS);
    setCorrections(DEFAULT_CORRECTIONS);
    setGlobalError(null);
  };

  const triggerBlobDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadSingleSegment = (id: string) => {
    const buf = decodedCacheRef.current.get(id);
    if (!buf) return;
    const idx = segments.findIndex((s) => s.id === id);
    const blob = encodeAudioBufferToWavBlob(buf);
    triggerBlobDownload(blob, `${episodeTitle}-第${String(idx + 1).padStart(2, '0')}段.wav`);
  };

  const handleExportMaster = async (mode: 'mixed' | 'dry') => {
    if (!masterResult) return;
    setIsExportingWav(mode);
    setGlobalError(null);
    try {
      const blob =
        mode === 'dry'
          ? encodeAudioBufferToWavBlob(masterResult.voiceBuffer)
          : await renderMixedMasterWav(masterResult, bgmPreset, bgmVolume, voiceVolume);
      const suffix = mode === 'dry' ? '纯人声干音' : `电台混音-${selectedBgm.name}`;
      triggerBlobDownload(blob, `夜听-${episodeTitle}-${suffix}.wav`);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : '母带导出失败，请稍后重试。');
    } finally {
      setIsExportingWav(null);
    }
  };

  const handleCopyAnnotatedScript = async () => {
    const formatted = [
      `《${episodeTitle}》`,
      '',
      ...segments.map(
        (seg, idx) =>
          `${String(idx + 1).padStart(2, '0')}. [${seg.cueLabel} · 留白 ${seg.pauseAfter.toFixed(1)}s]\n${seg.text}`,
      ),
    ].join('\n\n');
    try {
      await navigator.clipboard.writeText(formatted);
      setCopiedAnnotated(true);
      setTimeout(() => setCopiedAnnotated(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSeekToSegment = (segId: string) => {
    if (!masterResult) return;
    const entry = masterResult.timeline.find((t) => t.id === segId);
    if (!entry) return;
    startMasterPlayback(entry.startSec);
  };

  const staleCount = useMemo(
    () => segments.filter((s) => audioMap[s.id]?.stale).length,
    [segments, audioMap],
  );
  const allReadyAndFresh =
    (hasFullTake && !fullTakeStale) ||
    (readyCount === segments.length && staleCount === 0 && segments.length > 0);

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#ECEAE4]">
      {/* Top Bar Contract: strictly 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-[#1C1F26] bg-[#0B0C0E]/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-6 py-4 lg:px-10">
          {/* Zone 1: Single-line Brand wordmark */}
          <a
            href="#top"
            className="font-serif text-lg font-semibold tracking-tight text-[#ECEAE4] whitespace-nowrap shrink-0"
          >
            夜听配音室
          </a>

          {/* Zone 2: 4 concise single-line text nav links */}
          <nav className="hidden md:flex items-center gap-7 text-sm text-[#9A9892]">
            <a
              href="#script-section"
              className="hover:text-[#ECEAE4] transition-colors whitespace-nowrap shrink-0"
            >
              配音文稿
            </a>
            <a
              href="#voice-section"
              className="hover:text-[#ECEAE4] transition-colors whitespace-nowrap shrink-0"
            >
              主播声线
            </a>
            <a
              href="#mixer-section"
              className="hover:text-[#ECEAE4] transition-colors whitespace-nowrap shrink-0"
            >
              混音与母带
            </a>
            <button
              type="button"
              onClick={() => setImportModalOpen(true)}
              className="hover:text-[#ECEAE4] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              新稿导入
            </button>
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleGenerateAll}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0A458] ${
                isBatchGenerating
                  ? 'bg-[#2A2218] text-[#E0A458] border border-[#E0A458]/50 hover:bg-[#362B1D]'
                  : 'bg-[#E0A458] text-[#12100C] hover:bg-[#EBBA78]'
              }`}
            >
              {isBatchGenerating ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>正在合成整篇 · 取消</span>
                </>
              ) : allReadyAndFresh ? (
                <>
                  <Play className="h-3.5 w-3.5" />
                  <span>播放完整成品</span>
                </>
              ) : (
                <>
                  <Mic className="h-3.5 w-3.5" />
                  <span>生成完整配音</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="mx-auto max-w-[1440px] px-6 py-8 lg:px-10 lg:py-10">
        {/* Atmospheric Editorial Episode Header — 2-column balanced split */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch pb-10 border-b border-[#1C1F26]">
          <div className="lg:col-span-7 flex flex-col justify-between gap-6">
            <div>
              <p className="text-xs text-[#E0A458] tracking-wide mb-3">今晚单集 · 深夜情感夜读</p>
              <input
                type="text"
                value={episodeTitle}
                onChange={(e) => setEpisodeTitle(e.target.value)}
                aria-label="单集标题"
                className="w-full bg-transparent font-serif text-3xl sm:text-4xl font-semibold tracking-tight text-[#ECEAE4] focus:outline-none focus:text-[#F6E6CC] text-balance"
              />
              <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-[#A3A19B]">
                已载入你的完整《随他们去》夜听文稿，按深夜电台呼吸节奏拆分为 {segments.length}{' '}
                个情绪段落。可逐段微调语气与段尾留白、单段即时试听，或一键合成为带深夜配乐淡入淡出的广播级 WAV 母带。
              </p>

              {/* Clean unboxed metadata row */}
              <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-[#8E8C86]">
                <span className="font-mono tabular-nums">{segments.length} 段文稿</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{totalChars} 字</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  预计时长 {formatTimecode(estimatedSeconds)}
                </span>
                <span aria-hidden="true">·</span>
                <span>主播 {selectedVoice.name}（{selectedVoice.role}）</span>
              </div>
            </div>

            {/* Quiet inline proofread notice (zero pills, zero thick left border) */}
            {corrections.length > 0 && (
              <div className="rounded-lg border border-[#22262E] bg-[#121418] px-4 py-3 text-xs text-[#A8A6A0]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    文稿勘误提示：已自动修正 {corrections.length} 处原稿笔误（“
                    {corrections[0].original}” → “{corrections[0].corrected}”）
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowCorrections((v) => !v)}
                    className="text-[#E0A458] hover:underline whitespace-nowrap shrink-0"
                  >
                    {showCorrections ? '收起详情' : '查看详情'}
                  </button>
                </div>
                {showCorrections && (
                  <ul className="mt-2.5 space-y-1.5 border-t border-[#1E222A] pt-2.5 text-[#9A9892]">
                    {corrections.map((item, idx) => (
                      <li key={idx}>
                        <span className="line-through text-[#72706B]">{item.original}</span>
                        <span className="mx-2 text-[#E0A458]">→</span>
                        <span className="text-[#ECEAE4]">{item.corrected}</span>
                        <span className="ml-2 text-[#7E7D78]">（{item.reason}）</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          <div className="lg:col-span-5">
            <div className="relative h-56 sm:h-64 lg:h-full min-h-[220px] w-full overflow-hidden rounded-xl border border-[#22262E] bg-[#14161A]">
              {!heroImgFailed ? (
                <img
                  src={HERO_IMAGE_SRC}
                  alt="深夜雨窗前的电台播音桌，暖色台灯照亮电容麦克风与文稿笔记本"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImgFailed(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#181A20] to-[#0D0F13] text-[#7E7D78]">
                  <Mic className="h-10 w-10 opacity-40" />
                </div>
              )}
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0B0C0E]/85 via-[#0B0C0E]/20 to-transparent" />
              <div className="absolute bottom-4 left-4 right-4 flex items-end justify-between gap-4 text-xs text-[#D6D3CC]">
                <div>
                  <p className="font-serif text-sm text-[#ECEAE4]">深夜播音间</p>
                  <p className="mt-0.5 text-[#B4B1A9]">
                    {selectedVoice.name} · {selectedBgm.name}
                  </p>
                </div>
                <span className="font-mono tabular-nums text-[#E0A458]">
                  已合成 {readyCount}/{segments.length} 段
                </span>
              </div>
            </div>
          </div>
        </section>

        {globalError && (
          <div
            role="alert"
            className="mt-6 flex items-center justify-between gap-4 rounded-lg border border-[#5B2A2A] bg-[#211314] px-4 py-3 text-sm text-[#F2B8B5]"
          >
            <span>{globalError}</span>
            <button
              type="button"
              onClick={() => setGlobalError(null)}
              className="text-xs text-[#F2B8B5]/80 hover:text-white whitespace-nowrap shrink-0"
            >
              关闭
            </button>
          </div>
        )}

        {/* Main 2-Column Studio Workspace */}
        <div className="mt-10 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          {/* Left 7 cols: Manuscript & Paragraph Voice Direction */}
          <section id="script-section" className="lg:col-span-7 scroll-mt-24">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#22262E]">
              <div>
                <h2 className="font-serif text-xl font-semibold text-[#ECEAE4]">
                  分段配音文稿
                </h2>
                <p className="mt-1 text-xs text-[#8A8984]">
                  点击文稿可直接修改措辞；可先点任意一段“合成并试听”确认主播声线，再一键合成全文。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setImportModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#262A32] px-3 py-1.5 text-xs text-[#C8C5BD] hover:border-[#3A404D] hover:text-[#ECEAE4] transition-colors whitespace-nowrap shrink-0"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>导入新稿</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyAnnotatedScript}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#262A32] px-3 py-1.5 text-xs text-[#C8C5BD] hover:border-[#3A404D] hover:text-[#ECEAE4] transition-colors whitespace-nowrap shrink-0"
                >
                  {copiedAnnotated ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#E0A458]" />
                      <span className="text-[#E0A458]">已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>复制标注稿</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleResetDefaultScript}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#262A32] px-3 py-1.5 text-xs text-[#8E8C86] hover:border-[#3A404D] hover:text-[#ECEAE4] transition-colors whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>重置默认稿</span>
                </button>
              </div>
            </div>

            <div>
              {segments.map((seg, idx) => {
                const state: SegmentAudioState = audioMap[seg.id] ?? { status: 'idle' };
                const inTimeline = masterResult?.timeline.some((t) => t.id === seg.id) ?? false;
                return (
                  <SegmentRow
                    key={seg.id}
                    index={idx}
                    segment={seg}
                    audioState={state}
                    isActiveInMaster={activeSegmentId === seg.id}
                    isAuditioningThis={auditioningSegmentId === seg.id}
                    canDelete={segments.length > 1}
                    onChangeText={handleChangeText}
                    onChangeEmotion={handleChangeEmotion}
                    onChangePause={handleChangePause}
                    onAuditionOrSynthesize={handleAuditionOrSynthesize}
                    onRegenerate={handleRegenerateSegment}
                    onDownloadSingle={handleDownloadSingleSegment}
                    onInsertBelow={handleInsertBelow}
                    onDelete={handleDeleteSegment}
                    onSeekToSegment={inTimeline ? handleSeekToSegment : undefined}
                  />
                );
              })}
            </div>

            <div className="mt-6 flex items-center justify-between">
              <button
                type="button"
                onClick={() => handleInsertBelow(segments[segments.length - 1]?.id ?? '')}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#262A32] px-3.5 py-2 text-xs text-[#C8C5BD] hover:border-[#E0A458]/60 hover:text-[#ECEAE4] transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>末尾新增一段</span>
              </button>
              <span className="text-xs text-[#7E7D78] font-mono tabular-nums">
                共 {segments.length} 段 · {totalChars} 字
              </span>
            </div>
          </section>

          {/* Right 5 cols: Sticky Broadcast Console (Player, Voices, BGM Mixer & WAV Export) */}
          <aside className="lg:col-span-5 lg:sticky lg:top-24 space-y-8">
            {/* 1. Master Episode Player */}
            <div className="rounded-xl border border-[#22262E] bg-[#14161A] p-6">
              <div className="flex items-center gap-4">
                <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-[#2A2E38] bg-[#0F1115]">
                  {!coverImgFailed ? (
                    <img
                      src={COVER_IMAGE_SRC}
                      alt="夜听单集封面：雨夜窗前的陶瓷茶杯与暖黄台灯光影"
                      referrerPolicy="no-referrer"
                      onError={() => setCoverImgFailed(true)}
                      className="h-full w-full scale-115 object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[#7E7D78]">
                      <Music className="h-6 w-6" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="truncate font-serif text-lg font-semibold text-[#ECEAE4]">
                    {episodeTitle || '未命名夜听'}
                  </h3>
                  <p className="mt-0.5 text-xs text-[#9A9892]">
                    {selectedVoice.name} · {selectedBgm.name} ·{' '}
                    <span className="font-mono tabular-nums">
                      {readyCount}/{segments.length} 段就绪
                    </span>
                  </p>
                </div>
              </div>

              <div className="mt-5">
                <WaveformVisualizer
                  audioBuffer={masterResult?.voiceBuffer ?? null}
                  analyser={analyserRef.current}
                  isPlaying={isPlayingMaster || isAuditioningBgm || auditioningSegmentId !== null}
                  currentTime={currentTime}
                  duration={masterResult?.totalDuration ?? 0}
                  onSeek={(t) => {
                    if (isPlayingMaster) {
                      startMasterPlayback(t);
                    } else {
                      setCurrentTime(t);
                      playbackStartOffsetRef.current = t;
                    }
                  }}
                />
                <div className="mt-2 flex items-center justify-between font-mono text-xs tabular-nums text-[#8A8984]">
                  <span>{formatTimecode(currentTime)}</span>
                  <span>
                    {masterResult
                      ? formatTimecode(masterResult.totalDuration)
                      : `约 ${formatTimecode(estimatedSeconds)}`}
                  </span>
                </div>
              </div>

              {/* Primary Player Transport */}
              <div className="mt-5 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={masterResult ? handleToggleMasterPlay : handleGenerateAll}
                  disabled={isBatchGenerating}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-[#E0A458] px-4 py-2.5 text-sm font-semibold text-[#12100C] hover:bg-[#EBBA78] transition-colors disabled:opacity-60 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0A458]"
                >
                  {isBatchGenerating ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>整篇合成中，请稍候…</span>
                    </>
                  ) : !masterResult ? (
                    <>
                      <Mic className="h-4 w-4" />
                      <span>一键合成完整配音</span>
                    </>
                  ) : isPlayingMaster ? (
                    <>
                      <Pause className="h-4 w-4" />
                      <span>暂停播放</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4" />
                      <span>
                        {hasFullTake
                          ? '播放完整成品'
                          : readyCount < segments.length
                            ? `试听已合成 (${readyCount}段)`
                            : '播放完整成品'}
                      </span>
                    </>
                  )}
                </button>

                {masterResult && (
                  <button
                    type="button"
                    onClick={() => stopAllPlayback(true)}
                    title="停止并回到开头"
                    aria-label="停止并回到开头"
                    className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#282C36] text-[#C8C5BD] hover:bg-[#1C1F27] hover:text-[#ECEAE4] transition-colors shrink-0"
                  >
                    <Square className="h-4 w-4" />
                  </button>
                )}

                {masterResult && !allReadyAndFresh && !isBatchGenerating && (
                  <button
                    type="button"
                    onClick={handleGenerateAll}
                    className="rounded-lg border border-[#E0A458]/50 px-3.5 py-2.5 text-xs font-medium text-[#E0A458] hover:bg-[#E0A458]/10 transition-colors whitespace-nowrap shrink-0"
                  >
                    {fullTakeStale ? '重新合成全文' : '合成完整全文'}
                  </button>
                )}
              </div>
            </div>

            {/* 2. Voice Persona & TTS Engine */}
            <div id="voice-section" className="scroll-mt-24 pt-2">
              <div className="flex items-center justify-between gap-3 mb-3">
                <h3 className="font-serif text-base font-semibold text-[#ECEAE4]">主播声线</h3>
                <div className="flex items-center gap-1 rounded-lg bg-[#14161A] p-1 border border-[#22262E]">
                  <button
                    type="button"
                    onClick={() => {
                      setTtsModel('gemini-3.8-flash-lite-tts');
                      if (hasFullTake) setFullTakeStale(true);
                    }}
                    className={`rounded-md px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                      ttsModel === 'gemini-3.8-flash-lite-tts'
                        ? 'bg-[#232730] text-[#ECEAE4] font-medium'
                        : 'text-[#8A8984] hover:text-[#D2CFC8]'
                    }`}
                  >
                    流畅标准
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTtsModel('gemini-3.8-flash-tts');
                      if (hasFullTake) setFullTakeStale(true);
                    }}
                    className={`rounded-md px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                      ttsModel === 'gemini-3.8-flash-tts'
                        ? 'bg-[#232730] text-[#ECEAE4] font-medium'
                        : 'text-[#8A8984] hover:text-[#D2CFC8]'
                    }`}
                  >
                    情感演播
                  </button>
                </div>
              </div>

              <div className="divide-y divide-[#1D2028] rounded-xl border border-[#22262E] bg-[#14161A] overflow-hidden">
                {VOICE_PERSONAS.map((persona) => {
                  const selected = persona.id === voiceId;
                  return (
                    <button
                      key={persona.id}
                      type="button"
                      onClick={() => handleSelectVoice(persona.id)}
                      className={`w-full flex items-center justify-between gap-4 px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#E0A458] ${
                        selected ? 'bg-[#1B1F27]' : 'hover:bg-[#181B21]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-sm">
                          <span
                            className={`font-medium ${
                              selected ? 'text-[#E0A458]' : 'text-[#ECEAE4]'
                            }`}
                          >
                            {persona.name}
                          </span>
                          <span aria-hidden="true" className="text-[#3C404A]">
                            ·
                          </span>
                          <span className="text-xs text-[#9A9892]">{persona.role}</span>
                        </div>
                        <p className="mt-0.5 truncate text-xs text-[#7E7D78]">
                          {persona.toneSummary}
                        </p>
                      </div>
                      <span
                        className={`text-xs whitespace-nowrap shrink-0 ${
                          selected ? 'text-[#E0A458] font-medium' : 'text-[#5A5C64]'
                        }`}
                      >
                        {selected ? '当前使用' : '切换'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3. Late-Night BGM Mixer & Master WAV Export */}
            <div id="mixer-section" className="scroll-mt-24 pt-2 space-y-6">
              <div>
                <div className="flex items-center justify-between gap-3 mb-3">
                  <h3 className="font-serif text-base font-semibold text-[#ECEAE4]">
                    背景配乐与混音
                  </h3>
                  {bgmPreset !== 'none' && (
                    <button
                      type="button"
                      onClick={handleToggleBgmAudition}
                      className="inline-flex items-center gap-1.5 text-xs text-[#E0A458] hover:text-[#EBBA78] transition-colors whitespace-nowrap shrink-0"
                    >
                      {isAuditioningBgm ? (
                        <>
                          <Square className="h-3 w-3" />
                          <span>停止配乐试听</span>
                        </>
                      ) : (
                        <>
                          <Volume2 className="h-3.5 w-3.5" />
                          <span>试听当前配乐</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                {/* Segmented BGM preset selector */}
                <div className="grid grid-cols-2 gap-2">
                  {BGM_PRESETS.map((preset) => {
                    const active = preset.id === bgmPreset;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleSelectBgm(preset.id)}
                        className={`rounded-lg border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0A458] ${
                          active
                            ? 'border-[#E0A458]/70 bg-[#1B1F27]'
                            : 'border-[#22262E] bg-[#14161A] hover:border-[#323844]'
                        }`}
                      >
                        <p
                          className={`text-sm font-medium ${
                            active ? 'text-[#E0A458]' : 'text-[#ECEAE4]'
                          }`}
                        >
                          {preset.name}
                        </p>
                        <p className="mt-0.5 text-xs text-[#7E7D78] truncate">
                          {preset.subtitle}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {/* Faders */}
                <div className="mt-4 rounded-xl border border-[#22262E] bg-[#14161A] p-4 space-y-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor="voice-vol" className="text-[#C8C5BD]">
                        主播人声音量
                      </label>
                      <span className="font-mono tabular-nums text-[#9A9892]">
                        {Math.round(voiceVolume * 100)}%
                      </span>
                    </div>
                    <input
                      id="voice-vol"
                      type="range"
                      min={0.5}
                      max={1.3}
                      step={0.05}
                      value={voiceVolume}
                      onChange={(e) => setVoiceVolume(Number(e.target.value))}
                      className="studio-slider w-full"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor="bgm-vol" className="text-[#C8C5BD]">
                        背景音乐垫底（自动压低闪避）
                      </label>
                      <span className="font-mono tabular-nums text-[#9A9892]">
                        {bgmPreset === 'none' ? '已关闭' : `${Math.round(bgmVolume * 100)}%`}
                      </span>
                    </div>
                    <input
                      id="bgm-vol"
                      type="range"
                      min={0.05}
                      max={0.6}
                      step={0.02}
                      disabled={bgmPreset === 'none'}
                      value={bgmVolume}
                      onChange={(e) => setBgmVolume(Number(e.target.value))}
                      className="studio-slider w-full disabled:opacity-40"
                    />
                  </div>

                  {bgmPreset !== 'none' && (
                    <div className="grid grid-cols-2 gap-4 pt-2 border-t border-[#1E222A]">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="intro-sec" className="text-[#9A9892]">
                            前奏渐入
                          </label>
                          <span className="font-mono tabular-nums text-[#C8C5BD]">
                            {introSec.toFixed(1)}s
                          </span>
                        </div>
                        <input
                          id="intro-sec"
                          type="range"
                          min={0}
                          max={5}
                          step={0.5}
                          value={introSec}
                          onChange={(e) => setIntroSec(Number(e.target.value))}
                          className="studio-slider w-full"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="outro-sec" className="text-[#9A9892]">
                            尾奏渐出
                          </label>
                          <span className="font-mono tabular-nums text-[#C8C5BD]">
                            {outroSec.toFixed(1)}s
                          </span>
                        </div>
                        <input
                          id="outro-sec"
                          type="range"
                          min={0}
                          max={6}
                          step={0.5}
                          value={outroSec}
                          onChange={(e) => setOutroSec(Number(e.target.value))}
                          className="studio-slider w-full"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Master WAV Export Actions */}
              <div className="rounded-xl border border-[#22262E] bg-[#14161A] p-5">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h4 className="font-serif text-sm font-semibold text-[#ECEAE4]">
                    导出广播母带
                  </h4>
                  <span className="font-mono text-xs tabular-nums text-[#8A8984]">
                    24kHz · 16-bit WAV
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-[#8A8984] mb-4">
                  {masterResult
                    ? `当前母带包含 ${readyCount} 段已合成语音（共 ${formatTimecode(masterResult.totalDuration)}），支持导出带配乐混音成品或纯人声干音。`
                    : '合成至少 1 段或点击“生成完整配音”后，即可在此下载无损 WAV 音频文件。'}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={!masterResult || isExportingWav !== null}
                    onClick={() => handleExportMaster('mixed')}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#232730] px-4 py-2.5 text-xs font-medium text-[#ECEAE4] hover:bg-[#2E3440] transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    {isExportingWav === 'mixed' ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>混音渲染中…</span>
                      </>
                    ) : (
                      <>
                        <Download className="h-3.5 w-3.5 text-[#E0A458]" />
                        <span>下载混音成品 WAV</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={!masterResult || isExportingWav !== null}
                    onClick={() => handleExportMaster('dry')}
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#2A2E38] px-4 py-2.5 text-xs font-medium text-[#C8C5BD] hover:border-[#3E4554] hover:text-[#ECEAE4] transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    {isExportingWav === 'dry' ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>打包导出中…</span>
                      </>
                    ) : (
                      <>
                        <Download className="h-3.5 w-3.5" />
                        <span>下载纯人声干音 WAV</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </main>

      <footer className="mt-16 border-t border-[#181B22] py-8">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-6 text-xs text-[#6F6E6A] lg:px-10">
          <span>夜听配音室 · 愿你今夜好眠</span>
          <span>支持逐段情绪指导、实时配乐闪避混音与本地 WAV 母带导出</span>
        </div>
      </footer>

      <ScriptImportModal
        isOpen={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImport={({ title, segments: nextSegments, corrections: nextCorrections }) => {
          stopAllPlayback(true);
          decodedCacheRef.current.clear();
          fullTakeBufferRef.current = null;
          setHasFullTake(false);
          setFullTakeStale(false);
          setAudioMap({});
          setMasterResult(null);
          setEpisodeTitle(title);
          setSegments(nextSegments);
          setCorrections(nextCorrections);
          setShowCorrections(nextCorrections.length > 0);
        }}
      />
    </div>
  );
}
