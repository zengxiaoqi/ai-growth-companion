import { DeterministicGatesService, VideoDeterministicGateError } from './deterministic-gates.service';
import { buildAudioCueSheet } from './video/audio-cue-sheet';

const sheet = () =>
  buildAudioCueSheet(
    {
      durationFrames: 300,
      scenes: [{ id: 'scene-1', narration: '看，这是五角星。', durationFrames: 300 }],
    },
    { fps: 30, speechFrames: [120] },
  );

const voiceStub = { sanitizeForSpeech: (text: string) => text.trim() } as any;

const audioStackStub = (overrides: Record<string, any> = {}) =>
  ({
    isConfigured: false,
    isWorkerConfigured: true,
    runAsrCheck: jest.fn(async () => ({
      ran: true,
      passed: true,
      mismatches: 0,
      model: 'small',
      lang: 'zh',
      threshold: 0.92,
      lines: [],
    })),
    ...overrides,
  }) as any;

const withModes = async (modes: Record<string, string>, run: () => Promise<void>) => {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(modes)) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }
  try {
    await run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

describe('deterministic gates', () => {
  it('声音栈被配置关掉时，响度/落点不适用而不是失败', async () => {
    const service = new DeterministicGatesService(voiceStub, audioStackStub());
    await withModes({ VIDEO_CUECHECK: 'warn', VIDEO_LOUDNESS_CHECK: 'warn' }, async () => {
      const evidence = await service.run({
        cueSheet: sheet(),
        staging: null,
        filmPath: 'unused.mp4',
        audio: { applied: false, reason: 'disabled' },
      });
      expect(evidence.failed).toEqual([]);
      expect(evidence.skipped.sort()).toEqual(['cuecheck', 'loudness']);
      expect(evidence.blocking).toEqual([]);
    });
  });

  it('声音栈降级时，响度/落点算失败（成片真的没有母带）', async () => {
    const service = new DeterministicGatesService(voiceStub, audioStackStub());
    await withModes({ VIDEO_CUECHECK: 'warn', VIDEO_LOUDNESS_CHECK: 'warn' }, async () => {
      const evidence = await service.run({
        cueSheet: sheet(),
        staging: null,
        filmPath: 'unused.mp4',
        audio: { applied: false, reason: 'worker unreachable', degradedTo: 'no-audio-stack' },
      });
      expect(evidence.failed.sort()).toEqual(['cuecheck', 'loudness']);
      expect(evidence.skipped).toEqual([]);
      expect(evidence.cuecheck?.reason).toBe('audio-stack-degraded');
    });
  });

  it('block 模式下降级会拦下任务，并带着证据', async () => {
    const service = new DeterministicGatesService(voiceStub, audioStackStub());
    await withModes({ VIDEO_LOUDNESS_CHECK: 'block' }, async () => {
      await expect(
        service.run({
          cueSheet: sheet(),
          staging: null,
          filmPath: 'unused.mp4',
          audio: { applied: false, reason: 'worker unreachable', degradedTo: 'no-audio-stack' },
        }),
      ).rejects.toBeInstanceOf(VideoDeterministicGateError);
    });
  });

  it('旁白回环只看 worker 是否可达，不被声音栈开关连坐', async () => {
    const stack = audioStackStub();
    const service = new DeterministicGatesService(voiceStub, stack);
    await withModes({ VIDEO_ASR_CHECK: 'warn' }, async () => {
      const evidence = await service.run({
        cueSheet: sheet(),
        staging: { filmRel: 'staging/x/film.mp4' } as any,
        filmPath: 'unused.mp4',
        audio: { applied: false, reason: 'disabled' },
      });
      expect(evidence.failed).toEqual([]);
      expect(evidence.asr?.ran).toBe(true);
      expect(stack.runAsrCheck).toHaveBeenCalledTimes(1);
      const lines = stack.runAsrCheck.mock.calls[0][0].lines;
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ lineId: 's1', sceneId: 'scene-1', startSec: 0, durationSec: 10 });
    });
  });

  it('worker 不可达时旁白回环算失败，不静默通过', async () => {
    const service = new DeterministicGatesService(
      voiceStub,
      audioStackStub({ isWorkerConfigured: false }),
    );
    await withModes({ VIDEO_ASR_CHECK: 'warn' }, async () => {
      const evidence = await service.run({
        cueSheet: sheet(),
        staging: null,
        filmPath: 'unused.mp4',
        audio: { applied: false, reason: 'disabled' },
      });
      expect(evidence.failed).toEqual(['asr']);
      expect(evidence.asr?.ran).toBe(false);
    });
  });

  it('引擎没给 cue 表时，字幕与旁白回环记不适用，既不算通过也不算失败', async () => {
    const stack = audioStackStub();
    const service = new DeterministicGatesService(voiceStub, stack);
    await withModes({ VIDEO_READCHECK: 'warn', VIDEO_ASR_CHECK: 'warn' }, async () => {
      const evidence = await service.run({
        cueSheet: undefined,
        staging: { filmRel: 'staging/x/film.mp4' } as any,
        filmPath: 'unused.mp4',
        audio: { applied: false, reason: 'disabled' },
      });
      expect(evidence.failed).toEqual([]);
      expect(evidence.skipped.sort()).toEqual(['asr', 'readcheck']);
      expect(evidence.readcheck).toMatchObject({ ran: false, skipped: true, reason: 'no-cue-sheet' });
      expect(evidence.asr).toMatchObject({ ran: false, skipped: true, reason: 'no-narration' });
      expect(stack.runAsrCheck).not.toHaveBeenCalled();
    });
  });

  it('有旁白但一页字幕都没量到时记不适用，不能算通过', async () => {
    const service = new DeterministicGatesService(voiceStub, audioStackStub());
    await withModes({ VIDEO_READCHECK: 'warn' }, async () => {
      const evidence = await service.run({
        cueSheet: sheet(),
        staging: null,
        filmPath: 'unused.mp4',
        audio: { applied: false, reason: 'disabled' },
      });
      expect(evidence.failed).toEqual([]);
      expect(evidence.skipped).toEqual(['readcheck']);
      expect(evidence.readcheck).toMatchObject({
        ran: false,
        skipped: true,
        reason: 'no-subtitle-timeline',
        scenesWithoutSubtitles: ['scene-1'],
      });
    });
  });

  it('声音栈应用了但一个 cue 都没有时，落点记不适用而不是通过', async () => {
    const service = new DeterministicGatesService(voiceStub, audioStackStub());
    await withModes({ VIDEO_CUECHECK: 'warn' }, async () => {
      const evidence = await service.run({
        cueSheet: sheet(),
        staging: null,
        filmPath: 'unused.mp4',
        audio: {
          applied: true,
          result: { cueSummary: { total: 0, measured: 0 }, cues: [] },
        },
      });
      expect(evidence.failed).toEqual([]);
      expect(evidence.skipped).toEqual(['cuecheck']);
      expect(evidence.cuecheck).toMatchObject({ ran: false, skipped: true, reason: 'no-cues' });
    });
  });
});
