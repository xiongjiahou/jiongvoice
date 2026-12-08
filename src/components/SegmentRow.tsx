import React, { useEffect, useRef } from 'react';
import {
  Download,
  Loader2,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCw,
  Trash2,
} from 'lucide-react';
import { EMOTION_PRESETS, type ScriptSegment } from '../data/defaultScript';
import { formatTimecode } from '../audio/studioAudio';

export interface SegmentAudioState {
  status: 'idle' | 'generating' | 'ready' | 'error';
  audioBase64?: string;
  durationSec?: number;
  stale?: boolean;
  errorMessage?: string;
}

interface SegmentRowProps {
  index: number;
  segment: ScriptSegment;
  audioState: SegmentAudioState;
  isActiveInMaster: boolean;
  isAuditioningThis: boolean;
  canDelete: boolean;
  onChangeText: (id: string, text: string) => void;
  onChangeEmotion: (id: string, cueLabel: string, styleDirection: string) => void;
  onChangePause: (id: string, pauseAfter: number) => void;
  onAuditionOrSynthesize: (id: string) => void;
  onRegenerate: (id: string) => void;
  onDownloadSingle: (id: string) => void;
  onInsertBelow: (id: string) => void;
  onDelete: (id: string) => void;
  onSeekToSegment?: (id: string) => void;
}

export const SegmentRow: React.FC<SegmentRowProps> = ({
  index,
  segment,
  audioState,
  isActiveInMaster,
  isAuditioningThis,
  canDelete,
  onChangeText,
  onChangeEmotion,
  onChangePause,
  onAuditionOrSynthesize,
  onRegenerate,
  onDownloadSingle,
  onInsertBelow,
  onDelete,
  onSeekToSegment,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [segment.text]);

  const isGenerating = audioState.status === 'generating';
  const isReady = audioState.status === 'ready' && !audioState.stale;
  const needsResync = audioState.status === 'ready' && audioState.stale;

  return (
    <article
      className={`group py-6 border-b border-[#1E2129] transition-colors duration-200 ${
        isActiveInMaster ? 'bg-[#15181F] -mx-4 px-4 rounded-lg border-b-transparent' : ''
      }`}
    >
      {/* Top metadata line — clean unboxed editorial typography */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-3">
        <div className="flex items-center gap-3 text-xs text-[#9A9892]">
          <button
            type="button"
            onClick={() => onSeekToSegment?.(segment.id)}
            disabled={!onSeekToSegment}
            title={onSeekToSegment ? '点击跳转至本段播放' : undefined}
            className={`font-mono tabular-nums text-sm font-medium transition-colors ${
              isActiveInMaster
                ? 'text-[#E0A458]'
                : onSeekToSegment
                  ? 'text-[#7C7B76] hover:text-[#ECEAE4] cursor-pointer'
                  : 'text-[#666560] cursor-default'
            }`}
          >
            {String(index + 1).padStart(2, '0')}
          </button>
          <span aria-hidden="true" className="text-[#3C404A]">
            ·
          </span>
          <span className={isActiveInMaster ? 'text-[#E0A458]' : 'text-[#C2BFB8]'}>
            {segment.cueLabel}
          </span>
          <span aria-hidden="true" className="text-[#3C404A]">
            ·
          </span>
          <span className="font-mono tabular-nums">{segment.text.length} 字</span>
          {audioState.durationSec !== undefined && (
            <>
              <span aria-hidden="true" className="text-[#3C404A]">
                ·
              </span>
              <span className="font-mono tabular-nums text-[#C8C5BD]">
                {formatTimecode(audioState.durationSec)}
              </span>
            </>
          )}
          {needsResync && (
            <>
              <span aria-hidden="true" className="text-[#3C404A]">
                ·
              </span>
              <span className="text-[#E0A458]">已修改，需重新合成</span>
            </>
          )}
        </div>

        {/* Segment playback / synthesis action */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onAuditionOrSynthesize(segment.id)}
            disabled={isGenerating || !segment.text.trim()}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0A458] disabled:opacity-50 ${
              isAuditioningThis
                ? 'bg-[#E0A458] text-[#12100C]'
                : isReady
                  ? 'bg-[#1D2028] text-[#ECEAE4] hover:bg-[#272B35]'
                  : 'border border-[#2A2E38] text-[#D8D5CE] hover:border-[#E0A458]/60 hover:text-[#E0A458]'
            }`}
          >
            {isGenerating ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>合成中</span>
              </>
            ) : isAuditioningThis ? (
              <>
                <Pause className="h-3.5 w-3.5" />
                <span>停止试听</span>
              </>
            ) : isReady ? (
              <>
                <Play className="h-3.5 w-3.5" />
                <span>试听本段</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" />
                <span>合成并试听</span>
              </>
            )}
          </button>

          {audioState.status === 'ready' && (
            <>
              <button
                type="button"
                onClick={() => onRegenerate(segment.id)}
                disabled={isGenerating}
                title="重新合成该段落"
                aria-label="重新合成该段落"
                className="flex h-8 w-8 items-center justify-center rounded-md text-[#8A8984] hover:bg-[#1D2028] hover:text-[#ECEAE4] transition-colors disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0A458]"
              >
                <RotateCw className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onDownloadSingle(segment.id)}
                title="下载本段 WAV"
                aria-label="下载本段 WAV"
                className="flex h-8 w-8 items-center justify-center rounded-md text-[#8A8984] hover:bg-[#1D2028] hover:text-[#ECEAE4] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0A458]"
              >
                <Download className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Literary serif editable manuscript block */}
      <textarea
        ref={textareaRef}
        value={segment.text}
        onChange={(e) => onChangeText(segment.id, e.target.value)}
        rows={1}
        aria-label={`第 ${index + 1} 段文稿内容`}
        className="w-full resize-none overflow-hidden bg-transparent font-serif text-[16px] leading-[1.9] text-[#ECEAE4] placeholder:text-[#555760] focus:outline-none"
        placeholder="输入本段夜听文稿……"
      />

      {audioState.status === 'error' && audioState.errorMessage && (
        <p className="mt-2 text-xs text-[#E57373]" role="alert">
          {audioState.errorMessage}
        </p>
      )}

      {/* Subtle director controls bar */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#8A8984]">
        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex items-center gap-2">
            <span className="text-[#6F6E6A]">语气</span>
            <select
              value={segment.cueLabel}
              onChange={(e) => {
                const selected = EMOTION_PRESETS.find((p) => p.label === e.target.value);
                if (selected) {
                  onChangeEmotion(segment.id, selected.label, selected.styleDirection);
                }
              }}
              aria-label={`第 ${index + 1} 段朗读情绪`}
              className="rounded border border-[#232730] bg-[#111317] px-2 py-1 text-xs text-[#D2CFC8] focus:border-[#E0A458] focus:outline-none"
            >
              {!EMOTION_PRESETS.some((p) => p.label === segment.cueLabel) && (
                <option value={segment.cueLabel}>{segment.cueLabel}</option>
              )}
              {EMOTION_PRESETS.map((preset) => (
                <option key={preset.label} value={preset.label}>
                  {preset.label}
                </option>
              ))}
            </select>
          </label>

          <div className="inline-flex items-center gap-1.5">
            <span className="text-[#6F6E6A]">段尾留白</span>
            <button
              type="button"
              onClick={() =>
                onChangePause(
                  segment.id,
                  Math.max(0.2, Number((segment.pauseAfter - 0.2).toFixed(1))),
                )
              }
              aria-label="减少留白时长"
              className="flex h-6 w-6 items-center justify-center rounded border border-[#232730] text-[#9A9892] hover:border-[#3A404D] hover:text-[#ECEAE4] transition-colors"
            >
              <Minus className="h-3 w-3" />
            </button>
            <span className="w-9 text-center font-mono tabular-nums text-[#C8C5BD]">
              {segment.pauseAfter.toFixed(1)}s
            </span>
            <button
              type="button"
              onClick={() =>
                onChangePause(
                  segment.id,
                  Math.min(3.0, Number((segment.pauseAfter + 0.2).toFixed(1))),
                )
              }
              aria-label="增加留白时长"
              className="flex h-6 w-6 items-center justify-center rounded border border-[#232730] text-[#9A9892] hover:border-[#3A404D] hover:text-[#ECEAE4] transition-colors"
            >
              <Plus className="h-3 w-3" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3 opacity-70 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
          <button
            type="button"
            onClick={() => onInsertBelow(segment.id)}
            className="text-xs text-[#8A8984] hover:text-[#ECEAE4] transition-colors whitespace-nowrap shrink-0"
          >
            + 下方插段
          </button>
          {canDelete && (
            <button
              type="button"
              onClick={() => onDelete(segment.id)}
              aria-label="删除本段"
              className="inline-flex items-center gap-1 text-xs text-[#8A8984] hover:text-[#E57373] transition-colors whitespace-nowrap shrink-0"
            >
              <Trash2 className="h-3 w-3" />
              <span>删除</span>
            </button>
          )}
        </div>
      </div>
    </article>
  );
};
