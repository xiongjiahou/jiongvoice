export interface ScriptSegment {
  id: string;
  text: string;
  cueLabel: string;
  styleDirection: string;
  pauseAfter: number; // seconds of trailing silence
}

export interface ScriptCorrection {
  original: string;
  corrected: string;
  reason: string;
}

export interface VoicePersona {
  id: 'Kore' | 'Zephyr' | 'Charon' | 'Fenrir' | 'Puck';
  name: string;
  role: string;
  toneSummary: string;
  baseStyle: string;
}

export type BgmPresetId = 'piano' | 'rain' | 'vinyl' | 'none';

export interface BgmPreset {
  id: BgmPresetId;
  name: string;
  subtitle: string;
}

export const VOICE_PERSONAS: VoicePersona[] = [
  {
    id: 'Kore',
    name: '林晚',
    role: '温润女声',
    toneSummary: '气息柔和细腻，深夜陪伴感极强',
    baseStyle:
      'Intimate late-night Chinese FM female radio host, warm gentle voice, soft breathy timbre, unhurried soothing cadence, conversational like talking across a quiet table at midnight.',
  },
  {
    id: 'Charon',
    name: '沈岸',
    role: '低沉男声',
    toneSummary: '磁性克制沉稳，适合情感夜读',
    baseStyle:
      'Deep calm late-night Chinese FM male radio host, warm resonant baritone, gentle unhurried pacing, comforting and steady storytelling tone.',
  },
  {
    id: 'Zephyr',
    name: '苏禾',
    role: '清朗女声',
    toneSummary: '舒缓通透自然，带有微风松弛感',
    baseStyle:
      'Clear serene Chinese female narrator, relaxed airy tone, natural conversational phrasing, warm empathetic late-night podcast style.',
  },
  {
    id: 'Fenrir',
    name: '陆沉',
    role: '厚实男声',
    toneSummary: '笃定从容有力，金句更具分量',
    baseStyle:
      'Grounded mature Chinese male radio host, rich warm voice with quiet strength and reassuring clarity, measured literary pacing.',
  },
  {
    id: 'Puck',
    name: '顾念',
    role: '轻暖青年',
    toneSummary: '贴近耳畔聊天感，真实不端腔',
    baseStyle:
      'Warm approachable young Chinese radio storyteller, soft close-mic conversational delivery, sincere and relaxed.',
  },
];

export const BGM_PRESETS: BgmPreset[] = [
  {
    id: 'piano',
    name: '深夜钢琴',
    subtitle: '柔和毛毡钢琴分解和弦',
  },
  {
    id: 'rain',
    name: '窗外微雨',
    subtitle: '细雨声与极轻氛围铺底',
  },
  {
    id: 'vinyl',
    name: '暖灯黑胶',
    subtitle: '微噪黑胶与温暖电钢和声',
  },
  {
    id: 'none',
    name: '纯人声干音',
    subtitle: '无配乐，适合导入剪映二次编辑',
  },
];

export const EMOTION_PRESETS: Array<{ label: string; styleDirection: string }> = [
  {
    label: '轻声开场',
    styleDirection: 'Soft, welcoming opening whisper-warmth, slow gentle greeting with a tender smile in the voice.',
  },
  {
    label: '深夜共鸣',
    styleDirection: 'Reflective, quiet midnight storytelling, unhurried breathing, evoking late-night stillness.',
  },
  {
    label: '疲惫无奈',
    styleDirection: 'Slightly tighter empathetic cadence with a subtle sigh of exhaustion and unspoken understanding.',
  },
  {
    label: '娓娓道来',
    styleDirection: 'Warm composed literary narration, clear gentle phrasing, inviting the listener in.',
  },
  {
    label: '放慢共情',
    styleDirection: 'Markedly slower, lower, deeply tender and comforting, lingering slightly on emotional words.',
  },
  {
    label: '干脆释然',
    styleDirection: 'Light, crisp relief with a subtle relaxed smile, letting go of tension naturally.',
  },
  {
    label: '清醒松弛',
    styleDirection: 'Calm, lucid, and unbothered, steady rhythmic cadence with mature emotional clarity.',
  },
  {
    label: '坚定有力',
    styleDirection: 'Warmly rising quiet strength and grounded determination, clear confident emphasis.',
  },
  {
    label: '温柔安抚',
    styleDirection: 'Very soft, slow lullaby-like soothing tone, calming the listener into peaceful rest.',
  },
  {
    label: '晚安告别',
    styleDirection: 'Tender, hushed goodnight sign-off, lingering warmth fading gently into the quiet night.',
  },
];

export const DEFAULT_EPISODE_TITLE = '随他们去，让我来';

export const DEFAULT_CORRECTIONS: ScriptCorrection[] = [
  {
    original: '祝你今晚睡个好人',
    corrected: '祝你今晚睡个好觉',
    reason: '原稿结尾存在笔误，已自动勘误为“睡个好觉”，避免语音合成误读。',
  },
];

export const DEFAULT_SEGMENTS: ScriptSegment[] = [
  {
    id: 'seg-01',
    text: '晚上好，欢迎来到今晚的夜听。',
    cueLabel: '轻声开场',
    styleDirection: 'Soft, welcoming opening warmth, slow gentle midnight radio greeting with a tender smile.',
    pauseAfter: 1.3,
  },
  {
    id: 'seg-02',
    text: '不知道你有没有过这样的时刻：深夜下班回到家，坐在车里不想上楼，或者躺在床上刷着手机，明明已经很累了，脑子里却像放电影一样，反复回放白天发生的事。',
    cueLabel: '深夜共鸣',
    styleDirection: 'Reflective, quiet midnight storytelling, unhurried breathing, evoking late-night fatigue and stillness.',
    pauseAfter: 1.1,
  },
  {
    id: 'seg-03',
    text: '想起那个在群里阴阳怪气的同事，想起父母电话里那句“你看谁谁家的孩子又升职了”，想起自己掏心掏肺对一个人好，换来的却是对方理所当然的冷漠。我们总是在别人的态度里找存在感，在别人的评价里衡量自己的价值，结果活得像一根紧绷的弦，稍微一点风吹草动，就让自己内耗到半夜。',
    cueLabel: '疲惫无奈',
    styleDirection: 'Slightly tighter empathetic cadence with a subtle sigh of tiredness and quiet helplessness, gently emphasizing emotional exhaustion.',
    pauseAfter: 1.3,
  },
  {
    id: 'seg-04',
    text: '最近有本在全世界都很火的书，叫《随他们去》。书里只有两句核心的话，却像一剂良药，戳中了我们这一代成年人最大的痛点——我们太想控制那些根本控制不了的事了。',
    cueLabel: '娓娓道来',
    styleDirection: 'Warm composed literary narration, calm conversational clarity, gently highlighting the core insight.',
    pauseAfter: 1.1,
  },
  {
    id: 'seg-05',
    text: '在这个充满不确定性的时代，我们习惯了用“努力”和“操心”去换取安全感。在职场上，你拼尽全力扛下最难的项目，却发现晋升的名单里没有你；在家里，你苦口婆心地劝孩子放下手机、劝伴侣注意身体，换来的却是不耐烦的顶嘴，或是冷战；在朋友圈里，你发了一张精心挑选的照片，却盯着那几个没点赞的名字琢磨半天，怀疑自己是不是哪里得罪了人。',
    cueLabel: '叙事铺陈',
    styleDirection: 'Steady empathetic storytelling, relatable everyday rhythm, soft reflective pacing across the three life scenes.',
    pauseAfter: 1.2,
  },
  {
    id: 'seg-06',
    text: '你越想抓住，手心越痛；你越想改变别人，自己越委屈。',
    cueLabel: '放慢共情',
    styleDirection: 'Markedly slower, lower, deeply tender and comforting, pausing gently between the two halves with heartfelt empathy.',
    pauseAfter: 1.5,
  },
  {
    id: 'seg-07',
    text: '《随他们去》告诉我们，面对这些让人心累的瞬间，不妨先念四个字：随他们去。',
    cueLabel: '干脆释然',
    styleDirection: 'Warm release of tension, delivering the final four words with crisp, gentle relief and a subtle relaxed smile.',
    pauseAfter: 1.3,
  },
  {
    id: 'seg-08',
    text: '同事爱在背后议论，随他们去；领导看不见你的付出，随他们去；伴侣暂时不想沟通，随他们去；那些渐行渐远的朋友，也随他们去。这不是认输，更不是冷漠，而是一种清醒的止损——成年人的世界里，每个人只能为自己的课题负责，你永远叫不醒一个装睡的人，也无法替另一个人走完他该走的弯路。',
    cueLabel: '清醒松弛',
    styleDirection: 'Calm, lucid, and unbothered, rhythmic gentle cadence on the repeated phrase, transitioning to warm grounded wisdom.',
    pauseAfter: 1.4,
  },
  {
    id: 'seg-09',
    text: '但“随他们去”只是前半句，真正让你重新长出力量的，是后半句：让我来。',
    cueLabel: '坚定有力',
    styleDirection: 'Shifting from relaxed lightness to warm, quiet strength and grounded empowerment, uplifting inflection on the final three words.',
    pauseAfter: 1.3,
  },
  {
    id: 'seg-10',
    text: '当你把盯在别人身上的目光收回来，你会突然发现，原来自己还有这么多时间和精力。领导不赏识，那就“让我来”：更新简历、打磨不可替代的本事；孩子不听劝，那就“让我来”：先放下焦虑，活出从容自律的样子；一段关系让你委屈，那就“让我来”：设立边界，学会先爱自己。',
    cueLabel: '笃定向上',
    styleDirection: 'Warm, reassuring determination and quiet self-confidence, clear steady momentum without sounding loud or harsh.',
    pauseAfter: 1.5,
  },
  {
    id: 'seg-11',
    text: '夜深了，外面很静。那些白天让你纠结、愤怒、不甘心的人和事，其实在这一刻，都已经过去了。',
    cueLabel: '温柔安抚',
    styleDirection: 'Voice softens and slows down significantly into a peaceful late-night soothing tone, quiet breathy reassurance.',
    pauseAfter: 1.5,
  },
  {
    id: 'seg-12',
    text: '从今晚开始，试着做一个“温柔而有边界”的大人吧。把别人的还给别人，把自己的留给自己。随他们去，让我来。',
    cueLabel: '温柔收束',
    styleDirection: 'Tender, luminous closing reflection, intimate slow pacing, leaving a serene lingering resonance.',
    pauseAfter: 1.4,
  },
  {
    id: 'seg-13',
    text: '祝你今晚睡个好觉，我们明天见。',
    cueLabel: '晚安告别',
    styleDirection: 'Hushed, affectionate midnight goodnight sign-off, warm gentle smile fading softly into silence.',
    pauseAfter: 0.8,
  },
];
