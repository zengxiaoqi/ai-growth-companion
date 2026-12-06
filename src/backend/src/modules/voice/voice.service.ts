import { Injectable, Logger, Optional } from '@nestjs/common';
import { EdgeTTS } from '@andresaya/edge-tts';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { AiService } from '../ai/ai.service';
import type { WordBoundary } from '../learning/subtitle-timing';
import { installEdgeTtsV2Patch } from './edge-tts-v2';

/** TTS 结果：音频 + 词级时间戳（offset/duration 单位 100ns，相对音频起点） */
export type TtsWithTimingResult = {
  buffer: Buffer;
  wordBoundaries: WordBoundary[];
  durationMs: number;
};

@Injectable()
export class VoiceService {
  private readonly logger = new Logger(VoiceService.name);

  constructor(@Optional() private readonly aiService?: AiService) {}

  /**
   * TTS 前清洗：剥离 markdown 格式符与 emoji，避免把"**"、"#"、表情等"读"出来。
   * 标点与汉字保留。
   */
  private sanitizeForTTS(text: string): string {
    return this.stripMarkdown(text)
      .replace(/\p{Extended_Pictographic}/gu, '') // emoji & pictographs
      .replace(/[\u{FE00}-\u{FE0F}\u{1F3FB}-\u{1F3FF}\u{200D}\u{200B}\u{20E3}]/gu, '') // VS16 / 肤色 / ZWJ / keycap
      .replace(/\s*([，。！？、,.!?])\s*/g, '$1') // 清洗后留下的孤立标点空格
      .replace(/^[，。！？、,.!?～~\s]+/, '') // 开头残标点
      .trim();
  }

  /** markdown → 口语纯文本：只保留该"念"的内容，去掉格式符号 */
  private stripMarkdown(text: string): string {
    return text
      .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1') // 代码块去围栏
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // 图片 → alt 文本
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // 链接 → 链接文字
      .replace(/^\s{0,3}#{1,6}\s+/gm, '') // 标题
      .replace(/^\s{0,3}>\s?/gm, '') // 引用
      .replace(/^\s*[-*+]\s+/gm, '') // 无序列表符
      .replace(/^\s*(\d+)[.)]\s+/gm, '$1、') // 有序列表 → 数字+停顿
      .replace(/^\s*([-*_]\s*){3,}$/gm, '') // 分隔线
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2') // 加粗
      .replace(/(\*|_)(?=\S)([^*_\n]*?\S)\1/g, '$2') // 斜体（不匹配 3 * 4 这类乘号）
      .replace(/~~([\s\S]*?)~~/g, '$1') // 删除线
      .replace(/`([^`\n]*)`/g, '$1') // 行内代码
      .replace(/^[ \t]*\|?[ \t:|-]*-[ \t:|-]*\|?[ \t]*\r?\n?/gm, '') // 表格分隔行
      .replace(/\|/g, ' ') // 表格竖线 → 停顿
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+$/gm, '')
      .replace(/^[ \t]+/gm, '');
  }

  /**
   * 对外暴露"送进 TTS 的文本"：ASR 回环的期望文本必须与真正被念的内容一致，
   * 否则门禁会把清洗规则（去 markdown/emoji）误判成旁白缺字。
   */
  sanitizeForSpeech(text: string): string {
    return this.sanitizeForTTS(text);
  }

  /**
   * 文字转语音 - 使用 Edge-TTS
   * 返回 MP3 音频 Buffer
   *
   * 默认 XiaoyiNeural（少女活泼音色）+ 语速 +12%，比 XiaoxiaoNeural 更亲和轻快。
   */
  async textToSpeech(
    text: string,
    voice: string = 'zh-CN-XiaoyiNeural',
    rate?: string,
    signal?: AbortSignal,
  ): Promise<Buffer> {
    const { buffer } = await this.textToSpeechWithTiming(text, voice, rate, signal);
    return buffer;
  }

  /**
   * 文字转语音 + 词级时间戳。
   *
   * Edge-TTS 的 synthesize() 本来就会把 WordBoundary 收进实例（同一条 websocket
   * 消息流里，不额外发请求），此前全仓只取 toBuffer()，把这部分数据丢了。
   * 时间戳是字幕逐字跟读、以及"念到某个词时图形跟着强调"的唯一同步信号。
   */
  async textToSpeechWithTiming(
    text: string,
    voice: string = 'zh-CN-XiaoyiNeural',
    rate?: string,
    signal?: AbortSignal,
  ): Promise<TtsWithTimingResult> {
    signal?.throwIfAborted();
    const clean = this.sanitizeForTTS(text);
    // 语速参数校验：仅接受 ±N% 形式，非法回落默认 +12%（pitch 不变）
    const safeRate = rate && /^[+-]\d{1,3}%$/.test(rate) ? rate : '+12%';
    // 同文本+音色+语速的合成结果是确定的：落盘缓存让断点重试/重复课程免走网络合成
    const cacheKey = createHash('sha1')
      .update(JSON.stringify([clean, voice, safeRate, '+2Hz']))
      .digest('hex');
    const cached = await this.readTtsCache(cacheKey);
    signal?.throwIfAborted();
    if (cached) return cached;
    // Edge TTS 需 V2 令牌 + 旧端点；1.9.1 内置的是已失效的 V1 + 新端点
    installEdgeTtsV2Patch();
    const tts = new EdgeTTS();
    let buffer: Buffer;
    try {
      await tts.synthesize(clean || '嗯嗯', voice, {
        outputFormat: 'audio-24khz-96kbitrate-mono-mp3',
        rate: safeRate,
        pitch: '+2Hz',
        signal,
      });
      signal?.throwIfAborted();
      buffer = tts.toBuffer();
    } catch (error: any) {
      signal?.throwIfAborted();
      // Edge TTS 依赖外部 WebSocket；失败时留下可诊断日志
      this.logger.error(
        `Edge TTS synthesize failed (voice=${voice}, rate=${safeRate}, len=${clean.length}): ${error?.message || error}`,
      );
      // 服务器出站 WSS 仍可能被网络策略拦截：走 HTTP 兜底，保证先有声音
      if (process.env.TTS_HTTP_FALLBACK === 'false') throw error;
      buffer = await this.synthesizeViaHttpFallback(clean || '嗯嗯', voice, safeRate, signal);
    }
    signal?.throwIfAborted();

    let wordBoundaries: WordBoundary[] = [];
    try {
      const raw = tts.getWordBoundaries();
      if (Array.isArray(raw)) {
        wordBoundaries = raw
          .map((item: any) => ({
            text: String(item?.text ?? ''),
            offset: Number(item?.offset) || 0,
            duration: Number(item?.duration) || 0,
          }))
          .filter((item) => item.text.length > 0);
      }
    } catch (error: any) {
      // 拿不到时间戳不该让配音失败：调用方会回退到按字数估算字幕节奏
      this.logger.warn(`getWordBoundaries unavailable: ${error?.message || 'unknown'}`);
    }

    let durationMs = 0;
    try {
      durationMs = Number(tts.getDuration()) || 0;
    } catch {
      durationMs = 0;
    }

    const result = { buffer, wordBoundaries, durationMs };
    signal?.throwIfAborted();
    await this.writeTtsCache(cacheKey, result);
    return result;
  }

  /**
   * HTTP 兜底配音：Edge TTS 的 WebSocket 被网络策略拦截时使用。
   * 使用无需密钥的翻译 TTS，返回 MP3；无词级时间戳，字幕会退化为按字数估算。
   * 可用 TTS_HTTP_FALLBACK=false 关闭（此时 Edge 失败会直接抛错）。
   */
  private async synthesizeViaHttpFallback(
    text: string,
    voice: string,
    rate: string,
    signal?: AbortSignal,
  ): Promise<Buffer> {
    const lan = voice.startsWith('en-') ? 'en' : 'zh';
    const speed = rate.startsWith('-') ? 2 : rate.startsWith('+1') ? 4 : 3;
    const url =
      'https://fanyi.baidu.com/gettts?lan=' +
      lan +
      '&text=' +
      encodeURIComponent(text) +
      `&spd=${speed}&source=web`;
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 lingxi-tts-fallback' },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      throw new Error(`HTTP TTS fallback status ${response.status}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    // 校验确实是 MP3（ID3 头或 MPEG 帧同步），避免把错误 JSON 当音频返回
    const isMp3 =
      buffer.length > 128 &&
      ((buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) ||
        (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0));
    if (!isMp3) {
      throw new Error(`HTTP TTS fallback returned non-audio (${buffer.length} bytes)`);
    }
    this.logger.warn(
      `Edge TTS unavailable; used HTTP fallback (${buffer.length} bytes, lan=${lan})`,
    );
    return buffer;
  }

  private get ttsCacheDir(): string {
    return process.env.TTS_CACHE_DIR || path.join(process.cwd(), 'storage', 'tts-cache');
  }

  private async readTtsCache(key: string): Promise<TtsWithTimingResult | null> {
    try {
      const [buffer, metaRaw] = await Promise.all([
        fs.readFile(path.join(this.ttsCacheDir, `${key}.mp3`)),
        fs.readFile(path.join(this.ttsCacheDir, `${key}.json`), 'utf-8'),
      ]);
      if (buffer.length === 0) return null;
      const meta = JSON.parse(metaRaw);
      return {
        buffer,
        wordBoundaries: Array.isArray(meta.wordBoundaries) ? meta.wordBoundaries : [],
        durationMs: Number(meta.durationMs) || 0,
      };
    } catch {
      return null;
    }
  }

  private async writeTtsCache(key: string, result: TtsWithTimingResult): Promise<void> {
    try {
      await fs.mkdir(this.ttsCacheDir, { recursive: true });
      await fs.writeFile(path.join(this.ttsCacheDir, `${key}.mp3`), result.buffer);
      await fs.writeFile(
        path.join(this.ttsCacheDir, `${key}.json`),
        JSON.stringify({ wordBoundaries: result.wordBoundaries, durationMs: result.durationMs }),
      );
    } catch (error: any) {
      this.logger.warn(`TTS cache write failed (non-fatal): ${error?.message || 'unknown'}`);
    }
  }

  // ============ 以下保留原有功能，TTS 部分改用 Edge-TTS ============

  async speechToText(_audioUrl: string) {
    return '模拟识别结果：你好';
  }

  async voiceChat(userId: number, audioUrl: string) {
    const text = await this.speechToText(audioUrl);

    // Use AI service when available for smarter responses
    if (this.aiService) {
      try {
        const aiResponse = await this.aiService.chat({
          message: text,
          viewerId: userId,
          viewerType: 'student',
          targetChildId: userId,
        });
        const replyText = aiResponse.reply || '和你聊天真开心！';
        const audioBuffer = await this.textToSpeech(replyText);
        return {
          query: text,
          intent: 'ai',
          reply: replyText,
          suggestions: aiResponse.suggestions || [],
          audioBuffer: audioBuffer.toString('base64'),
          duration: Math.ceil(replyText.length / 3),
        };
      } catch (error) {
        this.logger.warn('AI voice chat failed, falling back to rule-based:', error);
      }
    }

    // Fallback to rule-based intent matching
    const intent = this.parseIntent(text);
    const reply = this.generateReply(intent, text);
    const audioBuffer = await this.textToSpeech(reply.text);
    return {
      query: text,
      intent,
      reply: reply.text,
      suggestions: reply.suggestions,
      audioBuffer: audioBuffer.toString('base64'),
      duration: Math.ceil(reply.text.length / 3),
    };
  }

  /** Story text only (no TTS) — reused by the playStory agent tool. */
  buildStory(theme: string, ageRange: string) {
    const storyLength = ageRange === '3-4' ? '短' : '中';
    const story = this.generateStoryContent(theme, storyLength);
    return { title: story.title, content: story.content, keywords: story.keywords };
  }

  async generateStory(userId: number, theme: string, ageRange: string) {
    const story = this.buildStory(theme, ageRange);
    const audioBuffer = await this.textToSpeech(story.content);
    return {
      title: story.title,
      content: story.content,
      duration: Math.ceil(story.content.length / 3),
      audioBuffer: audioBuffer.toString('base64'),
      keywords: story.keywords,
    };
  }

  async getNurseryRhyme(rhymeId?: string) {
    const rhymes = [
      {
        id: '1',
        title: '小星星',
        content: '一闪一闪亮晶晶，满天都是小星星。挂在天上放光明，好像许多小眼睛。',
        emoji: '⭐',
      },
      {
        id: '2',
        title: '小白船',
        content: '蓝蓝的天空银河里，有只小白船。船上有棵桂花树，白兔在游玩。',
        emoji: '🌙',
      },
      {
        id: '3',
        title: '小燕子',
        content: '小燕子穿花衣，年年春天来这里。我问燕子你为啥来，燕子说这里的春天最美丽。',
        emoji: '🐦',
      },
      {
        id: '4',
        title: '数鸭子',
        content: '门前大桥下，游过一群鸭。快来快来数一数，二四六七八。',
        emoji: '🦆',
      },
      {
        id: '5',
        title: '拔萝卜',
        content: '拔萝卜拔萝卜，嗨哟嗨哟拔不动。老婆婆快来帮我们拔萝卜。',
        emoji: '🥕',
      },
    ];

    if (rhymeId) {
      const rhyme = rhymes.find((r) => r.id === rhymeId);
      if (rhyme) {
        const buf = await this.textToSpeech(rhyme.content);
        return {
          ...rhyme,
          audioBuffer: buf.toString('base64'),
          duration: Math.ceil(rhyme.content.length / 3),
        };
      }
    }

    const selected = await Promise.all(
      rhymes.map(async (r) => {
        const buf = await this.textToSpeech(r.content);
        return {
          ...r,
          audioBuffer: buf.toString('base64'),
          duration: Math.ceil(r.content.length / 3),
        };
      }),
    );
    return selected;
  }

  async voiceQuiz(userId: number, question: string) {
    const quizzes = this.getVoiceQuizzes();
    const matched = quizzes.find(
      (q) => question.includes(q.keywords[0]) || question.includes(q.keywords[1]),
    );

    const reply = matched ? matched.answer : '这个问题真有趣！让我想想怎么回答你...';
    const buf = await this.textToSpeech(reply);
    return {
      question: matched?.question || question,
      answer: reply,
      audioBuffer: buf.toString('base64'),
      duration: Math.ceil(reply.length / 3),
    };
  }

  private parseIntent(text: string): string {
    const intents = [
      { keywords: ['什么', '谁', '哪里', '为什么'], type: 'question' },
      { keywords: ['故事', '讲', '听'], type: 'story' },
      { keywords: ['歌', '唱', '儿歌'], type: 'song' },
      { keywords: ['游戏', '玩'], type: 'game' },
    ];
    for (const intent of intents) {
      if (intent.keywords.some((k) => text.includes(k))) return intent.type;
    }
    return 'chat';
  }

  private generateReply(intent: string, _text: string) {
    const replies: Record<string, { text: string; suggestions: string[] }> = {
      question: {
        text: '你问的问题真棒！让我来告诉你...',
        suggestions: ['给我讲个故事吧', '唱首儿歌', '我们玩游戏'],
      },
      story: {
        text: '好的，我来给你讲一个有趣的故事...',
        suggestions: ['再讲一个', '我想听儿歌', '玩游戏'],
      },
      song: {
        text: '让我为你唱一首好听的儿歌...',
        suggestions: ['小星星', '小白船', '讲故事'],
      },
      game: {
        text: '我们来玩一个有趣的游戏吧！',
        suggestions: ['颜色配对', '数学问答', '找规律'],
      },
      chat: {
        text: '和你聊天真开心！',
        suggestions: ['讲故事', '唱儿歌', '玩游戏'],
      },
    };
    return replies[intent] || replies.chat;
  }

  private generateStoryContent(theme: string, _length: string) {
    const stories: Record<string, { title: string; content: string; keywords: string[] }> = {
      动物: {
        title: '小兔子的冒险',
        content:
          '有一天，小兔子蹦蹦跳跳地去森林里玩。它遇到了小鸟，小鸟说："你好呀！"小兔子说："你好！"它们一起玩耍，成为了好朋友。天黑了，它们依依不舍地告别，约好明天再来玩。',
        keywords: ['兔子', '森林', '朋友'],
      },
      自然: {
        title: '春天的故事',
        content:
          '春天来了，花儿开了，草儿绿了。小燕子从南方飞回来了。小熊从冬眠中醒来，伸了个懒腰，开心地说："春天真好！"',
        keywords: ['春天', '花', '燕子'],
      },
      亲情: {
        title: '妈妈的爱',
        content:
          '小熊醒来，发现妈妈不在身边。它找呀找，看见妈妈在厨房做饭。妈妈说："快来吃早餐啦！"小熊抱住妈妈说："妈妈，我爱你！"',
        keywords: ['妈妈', '爱', '早餐'],
      },
    };
    return stories[theme] || stories['动物'];
  }

  private getVoiceQuizzes() {
    return [
      {
        keywords: ['狗', '小狗'],
        question: '小狗怎么叫？',
        answer: '小狗汪汪叫！',
      },
      {
        keywords: ['猫', '小猫'],
        question: '小猫怎么叫？',
        answer: '小猫喵喵叫！',
      },
      {
        keywords: ['太阳', '白天'],
        question: '什么时候有太阳？',
        answer: '白天有太阳！',
      },
      {
        keywords: ['月亮', '晚上'],
        question: '什么时候有月亮？',
        answer: '晚上有月亮！',
      },
      {
        keywords: ['一加一', '1+1'],
        question: '一加一等于几？',
        answer: '一加一等于二！',
      },
    ];
  }
}
