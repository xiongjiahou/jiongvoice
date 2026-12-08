import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const VALID_VOICES = new Set(['Kore', 'Zephyr', 'Charon', 'Fenrir', 'Puck']);
const VALID_TTS_MODELS = new Set([
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
]);

// Shared standard client for text tasks (script proofreading & direction)
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Dedicated v1beta client required for Gemini 3.8 TTS (speechMetadata & speechConfig)
const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

function parseRetryAfterSec(rawMessage: string): number | undefined {
  const retryDelayMatch = rawMessage.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  if (retryDelayMatch) return Math.ceil(Number(retryDelayMatch[1]));
  const retryInMatch = rawMessage.match(/retry in\s+(\d+(?:\.\d+)?)s/i);
  if (retryInMatch) return Math.ceil(Number(retryInMatch[1]));
  return undefined;
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('RESOURCE_EXHAUSTED') || msg.includes('"code":429') || /\b429\b/.test(msg);
}

function formatGeminiError(err: unknown): { status: number; message: string; retryAfterSec?: number } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const statusMatch = rawMessage.match(/\b(400|401|403|404|429|500|503)\b/);
  const statusCode = statusMatch ? Number(statusMatch[1]) : 500;

  if (!process.env.GEMINI_API_KEY) {
    return {
      status: 500,
      message: '未检测到服务端 GEMINI_API_KEY，请在设置面板的 Secrets 中配置后再试。',
    };
  }
  if (rawMessage.includes('PERMISSION_DENIED') || rawMessage.includes('API_KEY_INVALID') || statusCode === 403) {
    return {
      status: 403,
      message: '语音服务鉴权失败，请检查 Settings > Secrets 中的 API Key 配置。',
    };
  }
  if (isQuotaError(err)) {
    const retryAfterSec = parseRetryAfterSec(rawMessage);
    const waitHint = retryAfterSec ? `请约 ${retryAfterSec} 秒后再试` : '请稍候十几秒后再试';
    return {
      status: 429,
      retryAfterSec,
      message: `当前免费层每分钟语音请求次数已达上限，${waitHint}（也可在 Settings > Secrets 中切换已开通计费的 API Key 以提升配额）。`,
    };
  }
  return {
    status: statusCode >= 400 && statusCode < 600 ? statusCode : 500,
    message: `语音合成遇到问题：${rawMessage.slice(0, 220)}`,
  };
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      // Do not immediately spam retries on 429 RPM quota exhaustion; let caller fall back or report retryDelay
      if (isQuotaError(err)) {
        throw err;
      }
      const isRetryable =
        msg.includes('503') ||
        msg.includes('500') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('DEADLINE_EXCEEDED');
      if (!isRetryable || attempt === maxRetries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 700 * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}

function cleanTextForSpeech(input: string): string {
  return input
    .replace(/\*\*/g, '')
    .replace(/｜/g, '，')
    .replace(/‖/g, '。')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Concatenates multiple 24kHz mono 16-bit WAV buffers into one valid WAV buffer
 * by stripping the 44-byte RIFF header from all clips after the first and updating header lengths.
 */
function concatWavBuffers(buffers: Buffer[]): Buffer {
  if (buffers.length === 1) return buffers[0];
  const header = Buffer.from(buffers[0].subarray(0, 44));
  const pcmParts = buffers.map((buf) => (buf.length > 44 ? buf.subarray(44) : Buffer.alloc(0)));
  const totalPcmLen = pcmParts.reduce((sum, p) => sum + p.length, 0);
  header.writeUInt32LE(36 + totalPcmLen, 4);
  header.writeUInt32LE(totalPcmLen, 40);
  return Buffer.concat([header, ...pcmParts]);
}

async function synthesizeWithFallback(params: {
  text: string;
  voiceName: string;
  stylePrompt: string;
  preferredModel: string;
}): Promise<{ wavBuffer: Buffer; mimeType: string; modelUsed: string; fallbackUsed: boolean }> {
  const callModel = async (model: string) => {
    const response = await withRetry(() =>
      ttsAi.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: params.text,
                speechMetadata: {
                  style: params.stylePrompt,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: params.voiceName,
              },
            },
          },
        },
      }),
    );

    const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    const base64Audio = inlineData?.data;
    if (!base64Audio) {
      throw new Error('模型未返回有效音频数据，请调整文稿或稍后重试。');
    }
    return {
      wavBuffer: Buffer.from(base64Audio, 'base64'),
      mimeType: inlineData?.mimeType || 'audio/wav',
      modelUsed: model,
    };
  };

  try {
    const result = await callModel(params.preferredModel);
    return { ...result, fallbackUsed: false };
  } catch (err) {
    // On Free Tier, gemini-3.8-flash-tts has a strict 3 RPM limit; automatically fall back to Lite TTS
    if (isQuotaError(err) && params.preferredModel === 'gemini-3.8-flash-tts') {
      console.warn('[TTS] Flash TTS quota exhausted (429), falling back to gemini-3.8-flash-lite-tts');
      const fallbackResult = await callModel('gemini-3.8-flash-lite-tts');
      return { ...fallbackResult, fallbackUsed: true };
    }
    throw err;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Health check
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // Synthesize a single voiceover paragraph using Gemini 3.8 TTS (returns WAV base64)
  app.post('/api/tts/segment', async (req: Request, res: Response) => {
    try {
      const { text, voiceName, stylePrompt, model } = req.body as {
        text?: string;
        voiceName?: string;
        stylePrompt?: string;
        model?: string;
      };

      const cleanedText = cleanTextForSpeech(typeof text === 'string' ? text : '');
      if (!cleanedText) {
        res.status(400).json({ error: '段落文稿不能为空。' });
        return;
      }
      if (cleanedText.length > 2500) {
        res.status(400).json({ error: '单段文稿请控制在 2500 字以内。' });
        return;
      }

      const selectedVoice = voiceName && VALID_VOICES.has(voiceName) ? voiceName : 'Kore';
      const selectedModel =
        model && VALID_TTS_MODELS.has(model) ? model : 'gemini-3.8-flash-lite-tts';
      const effectiveStyle =
        typeof stylePrompt === 'string' && stylePrompt.trim().length > 0
          ? stylePrompt.trim()
          : 'Warm, calm, intimate late-night Chinese FM radio host, slow soothing pace, soft breathy warmth, conversational and empathetic.';

      const result = await synthesizeWithFallback({
        text: cleanedText,
        voiceName: selectedVoice,
        stylePrompt: effectiveStyle,
        preferredModel: selectedModel,
      });

      res.json({
        audioBase64: result.wavBuffer.toString('base64'),
        mimeType: result.mimeType,
        byteLength: result.wavBuffer.length,
        voiceName: selectedVoice,
        model: result.modelUsed,
        fallbackUsed: result.fallbackUsed,
      });
    } catch (err) {
      console.error('[TTS Segment Error]', err);
      const { status, message, retryAfterSec } = formatGeminiError(err);
      res.status(status).json({ error: message, retryAfterSec });
    }
  });

  // Synthesize the entire episode in a single request (avoids Free Tier 3 RPM per-paragraph throttling)
  app.post('/api/tts/full', async (req: Request, res: Response) => {
    try {
      const { segments, voiceName, baseStyle, model } = req.body as {
        segments?: Array<{ text?: string; cueLabel?: string; pauseAfter?: number }>;
        voiceName?: string;
        baseStyle?: string;
        model?: string;
      };

      const validSegments = Array.isArray(segments)
        ? segments
            .map((s) => ({
              text: cleanTextForSpeech(typeof s?.text === 'string' ? s.text : ''),
              cueLabel: typeof s?.cueLabel === 'string' ? s.cueLabel : '',
            }))
            .filter((s) => s.text.length > 0)
        : [];

      if (validSegments.length === 0) {
        res.status(400).json({ error: '文稿内容为空，无法合成。' });
        return;
      }

      const selectedVoice = voiceName && VALID_VOICES.has(voiceName) ? voiceName : 'Kore';
      const selectedModel =
        model && VALID_TTS_MODELS.has(model) ? model : 'gemini-3.8-flash-lite-tts';
      const effectiveStyle =
        typeof baseStyle === 'string' && baseStyle.trim().length > 0
          ? `${baseStyle.trim()} Pause naturally and unhurriedly between paragraphs (about 1 second of calm breathing room), letting emotional transitions flow organically from weary empathy to gentle relief, quiet strength, and a hushed warm goodnight.`
          : 'Warm, calm, intimate late-night Chinese FM radio host, slow soothing pace, soft breathy warmth, natural unhurried pauses between paragraphs.';

      // Batch into chunks of up to 1800 characters so typical episodes take exactly 1 API request
      const chunks: string[] = [];
      let current = '';
      for (const seg of validSegments) {
        const candidate = current ? `${current}\n\n${seg.text}` : seg.text;
        if (candidate.length > 1800 && current) {
          chunks.push(current);
          current = seg.text;
        } else {
          current = candidate;
        }
      }
      if (current) chunks.push(current);

      const wavParts: Buffer[] = [];
      let modelUsed = selectedModel;
      let fallbackUsed = false;

      for (const chunkText of chunks) {
        const result = await synthesizeWithFallback({
          text: chunkText,
          voiceName: selectedVoice,
          stylePrompt: effectiveStyle,
          preferredModel: modelUsed,
        });
        wavParts.push(result.wavBuffer);
        modelUsed = result.modelUsed;
        fallbackUsed = fallbackUsed || result.fallbackUsed;
      }

      const combinedWav = concatWavBuffers(wavParts);
      res.json({
        audioBase64: combinedWav.toString('base64'),
        mimeType: 'audio/wav',
        byteLength: combinedWav.length,
        voiceName: selectedVoice,
        model: modelUsed,
        fallbackUsed,
        requestCount: chunks.length,
      });
    } catch (err) {
      console.error('[TTS Full Episode Error]', err);
      const { status, message, retryAfterSec } = formatGeminiError(err);
      res.status(status).json({ error: message, retryAfterSec });
    }
  });

  // Proofread, split, and annotate any raw late-night script into voiceover segments
  app.post('/api/script/polish', async (req: Request, res: Response) => {
    try {
      const { rawText } = req.body as { rawText?: string };
      const trimmed = typeof rawText === 'string' ? rawText.trim() : '';

      if (!trimmed) {
        res.status(400).json({ error: '请先粘贴需要审校与分段的新文案。' });
        return;
      }
      if (trimmed.length > 8000) {
        res.status(400).json({ error: '文案长度请控制在 8000 字以内。' });
        return;
      }

      const response = await withRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `请作为专业深夜电台制作人与配音导演，审校并整理以下口播文稿。
要求：
1. 仔细排查错别字、不通顺的口语和标点错误（例如误写字词），在 corrections 数组中列出每一处修改。
2. 将全文按情绪呼吸自然拆分为 4 至 14 个配音段落（segments），保留原文的文学温度和完整意思，不要大幅删减内容。
3. 为每段生成简短中文情绪标签 cueLabel（4-6个字，如“轻声开场”“疲惫共情”“干脆释然”“坚定有力”“温柔晚安”）、给英文语音合成模型用的精确朗读风格指令 styleDirection（英文，描述语速、气息、情绪层次，统一深夜中文电台主播基调），以及段尾推荐留白秒数 pauseAfter（范围 0.5 到 2.0）。
4. 提炼一个雅致的电台单集标题 title（不超过 18 字）。

原始文稿：
${trimmed}`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                corrections: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      original: { type: Type.STRING },
                      corrected: { type: Type.STRING },
                      reason: { type: Type.STRING },
                    },
                    required: ['original', 'corrected', 'reason'],
                  },
                },
                segments: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      text: { type: Type.STRING },
                      cueLabel: { type: Type.STRING },
                      styleDirection: { type: Type.STRING },
                      pauseAfter: { type: Type.NUMBER },
                    },
                    required: ['text', 'cueLabel', 'styleDirection', 'pauseAfter'],
                  },
                },
              },
              required: ['title', 'corrections', 'segments'],
            },
          },
        }),
      );

      const parsed = JSON.parse((response.text ?? '{}').trim());
      if (!Array.isArray(parsed.segments) || parsed.segments.length === 0) {
        res.status(502).json({ error: '未能解析出有效段落，请重试。' });
        return;
      }

      res.json(parsed);
    } catch (err) {
      console.error('[Script Polish Error]', err);
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Ye Ting Studio server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
