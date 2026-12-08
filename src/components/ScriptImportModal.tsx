import React, { useState } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import type { ScriptCorrection, ScriptSegment } from '../data/defaultScript';

interface ScriptImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImport: (payload: {
    title: string;
    segments: ScriptSegment[];
    corrections: ScriptCorrection[];
  }) => void;
}

export const ScriptImportModal: React.FC<ScriptImportModalProps> = ({
  isOpen,
  onClose,
  onImport,
}) => {
  const [rawText, setRawText] = useState('');
  const [isPolishing, setIsPolishing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleAiImport = async () => {
    if (!rawText.trim()) {
      setError('请先粘贴需要配音的文稿内容。');
      return;
    }
    setIsPolishing(true);
    setError(null);
    try {
      const res = await fetch('/api/script/polish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'AI 审校分段失败，请重试。');
      }

      const mappedSegments: ScriptSegment[] = (data.segments || []).map(
        (
          seg: {
            text: string;
            cueLabel?: string;
            styleDirection?: string;
            pauseAfter?: number;
          },
          idx: number,
        ) => ({
          id: `custom-${Date.now()}-${idx}`,
          text: seg.text,
          cueLabel: seg.cueLabel || '温柔叙事',
          styleDirection:
            seg.styleDirection ||
            'Warm, calm late-night Chinese FM radio storytelling, unhurried gentle cadence.',
          pauseAfter:
            typeof seg.pauseAfter === 'number'
              ? Math.max(0.4, Math.min(2.5, Number(seg.pauseAfter.toFixed(1))))
              : 1.2,
        }),
      );

      onImport({
        title: data.title || '今晚的夜听',
        segments: mappedSegments,
        corrections: Array.isArray(data.corrections) ? data.corrections : [],
      });
      setRawText('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '审校失败，请稍后重试。');
    } finally {
      setIsPolishing(false);
    }
  };

  const handlePlainSplitImport = () => {
    const paragraphs = rawText
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (paragraphs.length === 0) {
      setError('请先粘贴需要配音的文稿内容。');
      return;
    }

    const mapped: ScriptSegment[] = paragraphs.map((text, idx) => ({
      id: `plain-${Date.now()}-${idx}`,
      text,
      cueLabel: idx === 0 ? '轻声开场' : idx === paragraphs.length - 1 ? '晚安告别' : '娓娓道来',
      styleDirection:
        idx === 0
          ? 'Soft welcoming late-night radio opening warmth.'
          : idx === paragraphs.length - 1
            ? 'Tender, hushed midnight goodnight sign-off.'
            : 'Warm, calm late-night Chinese FM storytelling, steady gentle breathing.',
      pauseAfter: 1.2,
    }));

    onImport({
      title: paragraphs[0].slice(0, 14),
      segments: mapped,
      corrections: [],
    });
    setRawText('');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
    >
      <div className="w-full max-w-2xl rounded-xl border border-[#262A32] bg-[#14161A] p-6 sm:p-8 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-[#22262E] pb-4">
          <div>
            <h2
              id="import-modal-title"
              className="font-serif text-xl font-semibold text-[#ECEAE4]"
            >
              导入新配音文稿
            </h2>
            <p className="mt-1 text-sm text-[#9A9892]">
              粘贴任意夜听、散文或口播稿，自动检查错别字并拆分段落情绪与留白节奏。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-[#9A9892] hover:bg-[#1E222A] hover:text-[#ECEAE4] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E0A458]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5">
          <label htmlFor="raw-script-input" className="block text-xs text-[#9A9892] mb-2">
            文稿原文（建议每段之间以换行分隔）
          </label>
          <textarea
            id="raw-script-input"
            value={rawText}
            onChange={(e) => {
              setRawText(e.target.value);
              if (error) setError(null);
            }}
            rows={10}
            placeholder="晚上好，欢迎来到今晚的夜听……"
            className="w-full rounded-lg border border-[#262A32] bg-[#0B0C0E] p-4 font-serif text-[15px] leading-relaxed text-[#ECEAE4] placeholder:text-[#5C5E66] focus:border-[#E0A458] focus:outline-none"
          />
          {error && (
            <p className="mt-2.5 text-sm text-[#E57373]" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#22262E] pt-5">
          <button
            type="button"
            onClick={handlePlainSplitImport}
            disabled={isPolishing}
            className="px-4 py-2.5 text-sm font-medium text-[#C8C5BD] rounded-lg border border-[#2A2F3A] hover:bg-[#1C1F26] hover:text-[#ECEAE4] transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            仅按换行直接分段
          </button>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={isPolishing}
              className="px-4 py-2.5 text-sm text-[#9A9892] hover:text-[#ECEAE4] transition-colors whitespace-nowrap shrink-0"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleAiImport}
              disabled={isPolishing}
              className="inline-flex items-center gap-2 rounded-lg bg-[#E0A458] px-5 py-2.5 text-sm font-semibold text-[#12100C] hover:bg-[#EBBA78] transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {isPolishing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>审校分段中…</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  <span>AI 审校并标注节奏</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
