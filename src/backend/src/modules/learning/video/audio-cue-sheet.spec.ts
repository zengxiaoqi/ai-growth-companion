import { buildAudioCueSheet, buildFilmLevelCueSheet, sceneSlotFrames } from './audio-cue-sheet';

describe('audio cue sheet', () => {
  const scene = (overrides: Record<string, any> = {}) => ({
    id: 'scene-1',
    narration: '看，这是五角星。',
    durationFrames: 300,
    ...overrides,
  });

  it('场景占位与模板同口径：不低于 90 帧，缺省 180 帧', () => {
    expect(sceneSlotFrames({ durationFrames: 300 })).toBe(300);
    expect(sceneSlotFrames({ durationFrames: 40 })).toBe(90);
    expect(sceneSlotFrames({})).toBe(180);
    expect(sceneSlotFrames(undefined)).toBe(180);
  });

  it('场景起点按占位帧累加，首场景不出转场声', () => {
    const sheet = buildAudioCueSheet({
      scenes: [scene(), scene({ id: 'scene-2', durationFrames: 200 }), scene({ id: 'scene-3' })],
      durationFrames: 800,
    });
    expect(sheet.scenes.map((s) => s.startFrame)).toEqual([0, 300, 500]);
    expect(sheet.durationFrames).toBe(800);
    expect(sheet.cues.filter((cue) => cue.kind === 'scene')).toEqual([
      { frame: 300, kind: 'scene', key: '' },
      { frame: 500, kind: 'scene', key: '' },
    ]);
  });

  it('拍点与动作锚点换算成成片帧，并按帧排序去重', () => {
    const sheet = buildAudioCueSheet({
      scenes: [
        scene({
          choreography: {
            beats: [
              { startFrame: 30, motion: 'focus-ring' },
              { startFrame: 120, motion: 'swell' },
            ],
          },
          sceneGraph: { nodes: [{ id: 'cloud', swell: 'grow' }] },
          actionAnchors: { cloud: { start: 90, end: 150, matched: '云', page: 0 } },
        }),
        scene({
          id: 'scene-2',
          durationFrames: 200,
          scenePlan: {
            beats: [{ frameSpan: [10, 60], motion: 'trace-on' }],
            actions: [{ nodeId: 'ice', primitive: 'melt', frameSpan: [40, 120] }],
          },
        }),
      ],
      durationFrames: 500,
    });

    expect(sheet.cues).toEqual([
      { frame: 30, kind: 'beat', key: 'focus-ring' },
      { frame: 90, kind: 'action', key: 'grow' },
      { frame: 120, kind: 'beat', key: 'swell' },
      { frame: 300, kind: 'scene', key: '' },
      { frame: 310, kind: 'beat', key: 'trace-on' },
      { frame: 340, kind: 'action', key: 'melt' },
    ]);
    expect(sheet.unmappedKeys).toEqual([]);
  });

  it('同一帧同一键只出一条 cue', () => {
    const sheet = buildAudioCueSheet({
      scenes: [
        scene({
          choreography: { beats: [{ startFrame: 60, motion: 'orbit' }] },
          scenePlan: { beats: [{ frameSpan: [60, 120], motion: 'orbit' }], actions: [] },
        }),
      ],
      durationFrames: 300,
    });
    expect(sheet.cues).toEqual([{ frame: 60, kind: 'beat', key: 'orbit' }]);
  });

  it('封闭集之外的键只记录不出声', () => {
    const sheet = buildAudioCueSheet({
      scenes: [
        scene({
          choreography: { beats: [{ startFrame: 10, motion: 'sparkle' }] },
          scenePlan: { beats: [], actions: [{ nodeId: 'x', primitive: 'teleport', frameSpan: [20, 40] }] },
        }),
      ],
      durationFrames: 300,
    });
    expect(sheet.cues).toEqual([]);
    expect(sheet.unmappedKeys).toEqual(['action:teleport', 'beat:sparkle']);
  });

  it('越界的帧不出 cue：场景内超出占位、或超出成片总长', () => {
    const sheet = buildAudioCueSheet({
      scenes: [
        scene({
          durationFrames: 120,
          choreography: { beats: [{ startFrame: 120, motion: 'focus-ring' }, { startFrame: -5, motion: 'swell' }] },
        }),
      ],
      durationFrames: 120,
    });
    expect(sheet.cues).toEqual([]);
  });

  it('anchorSigns=false 时不下发锚点动作（与模板同一开关）', () => {
    const base = {
      sceneGraph: { nodes: [{ id: 'cloud', swell: 'shrink' }] },
      actionAnchors: { cloud: { start: 45, end: 90, matched: '云', page: 0 } },
    };
    expect(buildAudioCueSheet({ scenes: [scene(base)], durationFrames: 300 }).cues).toEqual([
      { frame: 45, kind: 'action', key: 'shrink' },
    ]);
    expect(
      buildAudioCueSheet({ scenes: [scene({ ...base, anchorSigns: false })], durationFrames: 300 }).cues,
    ).toEqual([]);
  });

  it('没有 swell 的节点动作不对应原语，不出声', () => {
    const sheet = buildAudioCueSheet({
      scenes: [
        scene({
          sceneGraph: { nodes: [{ id: 'cloud' }] },
          actionAnchors: { cloud: { start: 45, end: 90, matched: '云', page: 0 } },
        }),
      ],
      durationFrames: 300,
    });
    expect(sheet.cues).toEqual([]);
  });

  it('字幕页与配音帧数原样带出，供 readcheck 使用', () => {
    const sheet = buildAudioCueSheet(
      {
        scenes: [
          scene({
            subtitlePages: [
              { tokens: ['看', '，'], starts: [0, 3] },
              { tokens: [], starts: [] },
            ],
          }),
        ],
        durationFrames: 300,
      },
      { speechFrames: [280] },
    );
    expect(sheet.scenes[0].subtitlePages).toEqual([{ tokens: ['看', '，'], starts: [0, 3] }]);
    expect(sheet.scenes[0].speechFrames).toBe(280);
  });

  it('旁白按送进 TTS 的同一套归一化：折行压成单空格，对象取文本字段', () => {
    const sheet = buildAudioCueSheet({
      scenes: [
        scene({ narration: '小熊说：\n  你好！' }),
        scene({ id: 'scene-2', narration: { text: '小兔笑了。' } }),
        scene({ id: 'scene-3', narration: { options: ['x'] } }),
      ],
      durationFrames: 900,
    });
    expect(sheet.scenes[0].narration).toBe('小熊说： 你好！');
    expect(sheet.scenes[1].narration).toBe('小兔笑了。');
    expect(sheet.scenes[2].narration).toBe('');
  });

  it('整片级 cue 表只给时长：没有旁白、没有字幕页、没有拍点', () => {
    const sheet = buildFilmLevelCueSheet({ fps: 25, durationFrames: 1234 });
    expect(sheet.fps).toBe(25);
    expect(sheet.durationFrames).toBe(1234);
    expect(sheet.scenes).toEqual([
      {
        sceneId: 'film',
        startFrame: 0,
        durationFrames: 1234,
        narration: '',
        speechFrames: 0,
        subtitlePages: [],
      },
    ]);
    expect(sheet.cues).toEqual([]);
    expect(sheet.unmappedKeys).toEqual([]);
  });

  it('整片级 cue 表不拿猜的时长：非正数 fps 退回 30，零帧至少 1 帧', () => {
    const sheet = buildFilmLevelCueSheet({ fps: 0, durationFrames: 0 });
    expect(sheet.fps).toBe(30);
    expect(sheet.durationFrames).toBe(1);
  });
});
