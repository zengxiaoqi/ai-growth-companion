import { VoiceService } from '../../src/modules/voice/voice.service';
import { EdgeTTS } from '@andresaya/edge-tts';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

// Mock EdgeTTS
jest.mock('@andresaya/edge-tts', () => ({
  EdgeTTS: jest.fn().mockImplementation(() => ({
    synthesize: jest.fn().mockResolvedValue(undefined),
    toBuffer: jest.fn().mockReturnValue(Buffer.from('mock-audio-data')),
  })),
}));

describe('VoiceService', () => {
  let service: VoiceService;
  let cacheDir: string;

  beforeEach(async () => {
    // 每个用例独立缓存目录：磁盘缓存跨用例会命中，污染 EdgeTTS 调用计数断言
    cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tts-cache-'));
    process.env.TTS_CACHE_DIR = cacheDir;
    service = new VoiceService();
    jest.clearAllMocks();
  });

  afterEach(async () => {
    delete process.env.TTS_CACHE_DIR;
    await fs.rm(cacheDir, { recursive: true, force: true });
  });

  describe('textToSpeech', () => {
    it('should convert text to speech and return a Buffer', async () => {
      const result = await service.textToSpeech('你好世界');

      expect(Buffer.isBuffer(result)).toBe(true);
      expect(result.length).toBeGreaterThan(0);
    });

    it('should use default voice when not specified', async () => {
      await service.textToSpeech('测试');
      const instance = (EdgeTTS as unknown as jest.Mock).mock.results[0].value;

      expect(instance.synthesize).toHaveBeenCalledWith(
        '测试',
        'zh-CN-XiaoyiNeural',
        expect.objectContaining({ outputFormat: expect.any(String) }),
      );
    });

    it('should accept custom voice parameter', async () => {
      await service.textToSpeech('你好', 'zh-CN-YunxiNeural');
      const instance = (EdgeTTS as unknown as jest.Mock).mock.results[0].value;

      expect(instance.synthesize).toHaveBeenCalledWith(
        '你好',
        'zh-CN-YunxiNeural',
        expect.any(Object),
      );
    });

    it('defaults rate to +12% when not specified', async () => {
      await service.textToSpeech('测试');
      const instance = (EdgeTTS as unknown as jest.Mock).mock.results[0].value;
      expect(instance.synthesize).toHaveBeenCalledWith(
        '测试',
        'zh-CN-XiaoyiNeural',
        expect.objectContaining({ rate: '+12%' }),
      );
    });

    it.each(['-10%', '+0%', '+12%'])('passes a valid rate %s through', async (rate) => {
      await service.textToSpeech('Hello', 'en-US-AriaNeural', rate);
      const instance = (EdgeTTS as unknown as jest.Mock).mock.results[0].value;
      expect(instance.synthesize).toHaveBeenCalledWith(
        'Hello',
        'en-US-AriaNeural',
        expect.objectContaining({ rate }),
      );
    });

    it.each(['fast', '12%', '+1234%', '+%', 'abc%'])('falls back to +12% for invalid rate %s', async (rate) => {
      await service.textToSpeech('Hello', 'en-US-AriaNeural', rate);
      const instance = (EdgeTTS as unknown as jest.Mock).mock.results[0].value;
      expect(instance.synthesize).toHaveBeenCalledWith(
        'Hello',
        'en-US-AriaNeural',
        expect.objectContaining({ rate: '+12%' }),
      );
    });
  });

  describe('TTS disk cache (checkpoint resume)', () => {
    it('reuses cached audio for identical text/voice/rate without re-synthesizing', async () => {
      const first = await service.textToSpeechWithTiming('缓存测试');
      const second = await service.textToSpeechWithTiming('缓存测试');

      expect((EdgeTTS as unknown as jest.Mock).mock.calls.length).toBe(1);
      expect(second.buffer.equals(first.buffer)).toBe(true);
      expect(second.durationMs).toBe(first.durationMs);
    });

    it('synthesizes again when the voice differs', async () => {
      await service.textToSpeechWithTiming('缓存测试', 'zh-CN-XiaoyiNeural');
      await service.textToSpeechWithTiming('缓存测试', 'zh-CN-YunxiNeural');

      expect((EdgeTTS as unknown as jest.Mock).mock.calls.length).toBe(2);
    });

    it('survives a service restart (new instance reads the same disk cache)', async () => {
      const first = await service.textToSpeechWithTiming('重启后继续');
      const restarted = new VoiceService();
      const second = await restarted.textToSpeechWithTiming('重启后继续');

      expect((EdgeTTS as unknown as jest.Mock).mock.calls.length).toBe(1);
      expect(second.buffer.equals(first.buffer)).toBe(true);
    });
  });

  describe('cancellation propagation', () => {
    let fetchSpy: jest.SpyInstance;

    beforeEach(() => {
      process.env.TTS_HTTP_FALLBACK = 'true';
      jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);
      jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      fetchSpy?.mockRestore();
      delete process.env.TTS_HTTP_FALLBACK;
    });

    it('forwards the caller signal to Edge TTS synthesize', async () => {
      const controller = new AbortController();

      await service.textToSpeech('取消信号测试', undefined, undefined, controller.signal);

      const instance = (EdgeTTS as unknown as jest.Mock).mock.results[0].value;
      expect(instance.synthesize.mock.calls[0][2].signal).toBe(controller.signal);
    });

    it('does not synthesize or fetch when already aborted', async () => {
      const controller = new AbortController();
      controller.abort();
      fetchSpy = jest.spyOn(globalThis, 'fetch');

      await expect(
        service.textToSpeech('预先取消', undefined, undefined, controller.signal),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(EdgeTTS).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('passes a combined caller/timeout signal to the HTTP fallback fetch', async () => {
      const controller = new AbortController();
      const instance = { synthesize: jest.fn(), toBuffer: jest.fn(), getWordBoundaries: jest.fn() };
      instance.synthesize.mockRejectedValue(new Error('Edge unavailable'));
      (EdgeTTS as unknown as jest.Mock).mockImplementationOnce(() => instance);
      let notifyFetch!: () => void;
      const fetchStarted = new Promise<void>((resolve) => {
        notifyFetch = resolve;
      });
      fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(
        (_url, options) => {
          notifyFetch();
          return new Promise((_resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
          });
        },
      );

      const pending = service.textToSpeech('HTTP 兜底取消', undefined, undefined, controller.signal);
      await fetchStarted;
      const requestSignal = fetchSpy.mock.calls[0][1].signal as AbortSignal;
      expect(requestSignal).not.toBe(controller.signal);
      expect(requestSignal.aborted).toBe(false);
      const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      controller.abort();
      await rejected;
      expect(requestSignal.aborted).toBe(true);
    });

    it('does not enter HTTP fallback when Edge fails after cancellation', async () => {
      const controller = new AbortController();
      const instance = {
        synthesize: jest.fn(async () => {
          controller.abort();
          throw new Error('Edge aborted');
        }),
        toBuffer: jest.fn(),
      };
      (EdgeTTS as unknown as jest.Mock).mockImplementationOnce(() => instance);
      fetchSpy = jest.spyOn(globalThis, 'fetch');

      await expect(
        service.textToSpeech('失败后取消', undefined, undefined, controller.signal),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(instance.synthesize).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('speechToText', () => {
    it('should return mock recognition result', async () => {
      const result = await service.speechToText('http://example.com/audio.wav');
      expect(result).toBe('模拟识别结果：你好');
    });

    it('should handle empty audio URL', async () => {
      const result = await service.speechToText('');
      expect(result).toBe('模拟识别结果：你好');
    });
  });

  describe('voiceChat', () => {
    it('should process voice chat and return structured response', async () => {
      const result = await service.voiceChat(1, 'http://example.com/voice.wav');

      expect(result).toHaveProperty('query');
      expect(result).toHaveProperty('intent');
      expect(result).toHaveProperty('reply');
      expect(result).toHaveProperty('suggestions');
      expect(result).toHaveProperty('audioBuffer');
      expect(result).toHaveProperty('duration');
      expect(typeof result.audioBuffer).toBe('string');
      expect(result.duration).toBeGreaterThan(0);
    });

    it('should detect question intent', async () => {
      // speechToText returns '模拟识别结果：你好', but voiceChat uses simulated results.
      // The parseIntent private method checks keywords in the text.
      // Let's test via voiceChat which calls speechToText internally.
      const result = await service.voiceChat(1, 'dummy');
      // Default intent should be 'chat' since '你好' doesn't match intent keywords
      expect(result.intent).toBe('chat');
    });

    describe('AI integration path', () => {
      let mockAiService: any;

      beforeEach(() => {
        jest.clearAllMocks();
        mockAiService = {
          chat: jest.fn().mockResolvedValue({
            reply: '你好小朋友！今天想学什么呀？',
            suggestions: ['学数学', '听故事', '唱歌谣'],
          }),
        };
      });

      it('should use AI chat when aiService is available', async () => {
        const aiService = new VoiceService(mockAiService);
        const result = await aiService.voiceChat(1, 'http://example.com/voice.wav');

        expect(mockAiService.chat).toHaveBeenCalledWith({
          message: '模拟识别结果：你好',
          viewerId: 1,
          viewerType: 'student',
          targetChildId: 1,
        });
        expect(result.intent).toBe('ai');
        expect(result.reply).toBe('你好小朋友！今天想学什么呀？');
        expect(result.suggestions).toEqual(['学数学', '听故事', '唱歌谣']);
        expect(result.audioBuffer).toBeTruthy();
        expect(typeof result.audioBuffer).toBe('string');
      });

      it('should fallback to rule-based when AI call fails', async () => {
        mockAiService.chat.mockRejectedValue(new Error('AI service down'));
        const aiService = new VoiceService(mockAiService);

        const result = await aiService.voiceChat(1, 'http://example.com/voice.wav');

        // Should have fallen back to rule-based, so intent is NOT 'ai'
        expect(result.intent).not.toBe('ai');
        expect(result.reply).toBe('和你聊天真开心！');
        expect(result.audioBuffer).toBeTruthy();
      });
    });
  });

  describe('generateStory', () => {
    it('should generate a story with audio for a given theme', async () => {
      const result = await service.generateStory(1, '动物', '3-4');

      expect(result).toHaveProperty('title', '小兔子的冒险');
      expect(result).toHaveProperty('content');
      expect(result).toHaveProperty('audioBuffer');
      expect(result).toHaveProperty('keywords');
      expect(result.audioBuffer).toBeTruthy();
      expect(result.duration).toBeGreaterThan(0);
    });

    it('should generate shorter story for age 3-4', async () => {
      const result = await service.generateStory(1, '亲情', '3-4');
      expect(result.title).toBe('妈妈的爱');
    });

    it('should generate medium story for age 5-6', async () => {
      const result = await service.generateStory(1, '自然', '5-6');
      expect(result.title).toBe('春天的故事');
    });

    it('should fallback to 动物 theme for unknown theme', async () => {
      const result = await service.generateStory(1, '未知主题', '3-4');
      expect(result.title).toBe('小兔子的冒险');
    });
  });

  describe('getNurseryRhyme', () => {
    it('should return all rhymes when no rhymeId specified', async () => {
      const result = (await service.getNurseryRhyme()) as any[];

      expect(Array.isArray(result)).toBe(true);
      expect(result.length).toBe(5);
      result.forEach((rhyme: any) => {
        expect(rhyme).toHaveProperty('id');
        expect(rhyme).toHaveProperty('title');
        expect(rhyme).toHaveProperty('content');
        expect(rhyme).toHaveProperty('emoji');
        expect(rhyme).toHaveProperty('audioBuffer');
        expect(rhyme).toHaveProperty('duration');
      });
    });

    it('should return specific rhyme when rhymeId provided', async () => {
      const result = (await service.getNurseryRhyme('1')) as any;

      expect(result.id).toBe('1');
      expect(result.title).toBe('小星星');
    });

    it('should return second rhyme by id', async () => {
      const result = (await service.getNurseryRhyme('3')) as any;

      expect(result.id).toBe('3');
      expect(result.title).toBe('小燕子');
    });
  });

  describe('sanitizeForTTS markdown stripping', () => {
    const sanitize = (text: string) =>
      (service as unknown as { sanitizeForTTS(t: string): string }).sanitizeForTTS(text);

    it('strips headings, bold and bullet markers', () => {
      expect(sanitize('## 今日学习\n**数学**很重要\n- 加法\n- 减法')).toBe(
        '今日学习\n数学很重要\n加法\n减法',
      );
    });

    it('keeps link labels, image alt and inline code content', () => {
      expect(sanitize('看[文档](https://a.b)和![图](https://c.d)，用`print`输出')).toBe(
        '看文档和图，用print输出',
      );
    });

    it('converts ordered list markers to spoken pauses', () => {
      expect(sanitize('1. 苹果\n2. 香蕉')).toBe('1、苹果\n2、香蕉');
    });

    it('drops code fences but keeps code text', () => {
      expect(sanitize('```js\nconsole.log(1)\n```')).toBe('console.log(1)');
    });

    it('drops table separator rows and pipes', () => {
      expect(sanitize('| 名字 | 分数 |\n| --- | --- |\n| 小明 | 5 |')).toBe('名字 分数\n小明 5');
    });

    it('keeps multiplication stars intact', () => {
      expect(sanitize('3 * 4 = 12')).toBe('3 * 4 = 12');
    });

    it('strips blockquote markers and horizontal rules', () => {
      expect(sanitize('> 提示\n---\n内容')).toBe('提示\n\n内容');
    });

    it('still strips emoji', () => {
      expect(sanitize('真棒🌟继续加油')).toBe('真棒继续加油');
    });

    it('leaves plain spoken text untouched', () => {
      expect(sanitize('你好呀！今天开心吗？')).toBe('你好呀！今天开心吗？');
    });
  });

  describe('voiceQuiz', () => {
    it('should match dog keyword and return answer', async () => {
      const result = await service.voiceQuiz(1, '小狗怎么叫');

      expect(result.answer).toBe('小狗汪汪叫！');
      expect(result.audioBuffer).toBeTruthy();
    });

    it('should match cat keyword and return answer', async () => {
      const result = await service.voiceQuiz(1, '猫是怎么叫的');

      expect(result.answer).toBe('小猫喵喵叫！');
    });

    it('should match math question', async () => {
      const result = await service.voiceQuiz(1, '1+1等于几');

      expect(result.answer).toBe('一加一等于二！');
    });

    it('should return default reply for unmatched question', async () => {
      const result = await service.voiceQuiz(1, '天空为什么是蓝色的');

      expect(result.answer).toBe('这个问题真有趣！让我想想怎么回答你...');
    });

    it('should return question in result', async () => {
      const result = await service.voiceQuiz(1, '小狗');

      expect(result.question).toBe('小狗怎么叫？');
    });
  });
});
