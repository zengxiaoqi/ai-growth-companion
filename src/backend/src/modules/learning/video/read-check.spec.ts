import { buildAudioCueSheet } from './audio-cue-sheet';
import { readCheck } from './read-check';

const sheetOf = (scenes: Array<Record<string, any>>, durationFrames: number, speechFrames?: number[]) =>
  buildAudioCueSheet({ scenes, durationFrames }, { fps: 30, speechFrames });

describe('read check', () => {
  it('停留够长时通过', () => {
    const sheet = sheetOf(
      [
        {
          id: 'scene-1',
          narration: '看，这是五角星。',
          durationFrames: 300,
          subtitlePages: [
            { tokens: ['看', '，', '这', '是', '五', '角', '星', '。'], starts: [0, 3, 6, 9, 12, 15, 18, 21] },
          ],
        },
      ],
      300,
      [120],
    );
    const result = readCheck(sheet);
    expect(result.passed).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('闪屏被拦：一屏 20 个字只停了 2 秒', () => {
    const tokens = Array.from({ length: 20 }, (_, i) => `字${i}`);
    const sheet = sheetOf(
      [
        {
          id: 'scene-1',
          narration: '很长的句子',
          durationFrames: 300,
          subtitlePages: [
            { tokens, starts: tokens.map((_, i) => i * 3) },
            { tokens: ['尾'], starts: [60] },
          ],
        },
      ],
      300,
      [120],
    );
    const result = readCheck(sheet);
    expect(result.passed).toBe(false);
    expect(result.violations[0].pageIndex).toBe(0);
    // 20 字 ÷ 4.5 字/秒 + 1.5 秒 ≈ 5.9 秒 > 2 秒
    expect(result.violations[0].requiredFrames).toBeGreaterThan(170);
    // 下一屏在第 54 帧露出（首字第 60 帧 - 6 帧预读），量的是渲染出来的窗口
    expect(result.violations[0].actualFrames).toBe(54);
  });

  it('话没说完字先走被拦：末屏在语音收尾前就结束', () => {
    // 末屏从第 60 帧开始，场景在第 90 帧结束，语音却到第 90 帧才念完
    const sheet = sheetOf(
      [
        {
          id: 'scene-1',
          narration: '一二三',
          durationFrames: 90,
          subtitlePages: [{ tokens: ['一', '二', '三'], starts: [60, 70, 80] }],
        },
      ],
      90,
      [90],
    );
    const result = readCheck(sheet);
    expect(result.passed).toBe(false);
    // 语音 20 帧 + 一个字 0.22 秒 + 0.6 秒尾巴 > 30 帧
    expect(result.violations[0].shortfallFrames).toBeGreaterThan(0);
  });

  it('标点与空白不计入要念的字', () => {
    const sheet = sheetOf(
      [
        {
          id: 'scene-1',
          narration: '看，这是五角星。',
          durationFrames: 300,
          subtitlePages: [
            { tokens: ['看', '，', '这', '是', '五', '角', '星', '。'], starts: [0, 3, 6, 9, 12, 15, 18, 21] },
          ],
        },
      ],
      300,
      [120],
    );
    expect(readCheck(sheet).pages[0].chars).toBe(6);
  });

  it('有旁白但没有逐字时间轴：记录为无法验证，不算通过也不谎报', () => {
    const sheet = sheetOf(
      [{ id: 'scene-1', narration: '看，这是五角星。', durationFrames: 300 }],
      300,
      [0],
    );
    const result = readCheck(sheet);
    expect(result.scenesWithoutSubtitles).toEqual(['scene-1']);
    expect(result.pages).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('没有旁白的场景不参与检查', () => {
    const sheet = sheetOf([{ id: 'scene-1', narration: '  ', durationFrames: 300 }], 300);
    expect(readCheck(sheet).pages).toEqual([]);
    expect(readCheck(sheet).scenesWithoutSubtitles).toEqual([]);
  });

  it('多场景逐屏累计：前一屏的停留按下一屏起点计', () => {
    const sheet = sheetOf(
      [
        {
          id: 'scene-1',
          narration: '第一幕。',
          durationFrames: 240,
          subtitlePages: [
            { tokens: ['第', '一', '幕', '。'], starts: [0, 10, 20, 30] },
            { tokens: ['尾'], starts: [200] },
          ],
        },
        {
          id: 'scene-2',
          narration: '第二幕。',
          durationFrames: 240,
          subtitlePages: [{ tokens: ['第', '二', '幕', '。'], starts: [0, 10, 20, 30] }],
        },
      ],
      480,
      [120, 120],
    );
    const pages = readCheck(sheet).pages;
    expect(pages.map((page) => page.sceneId)).toEqual(['scene-1', 'scene-1', 'scene-2']);
    expect(pages[0].actualFrames).toBe(194);
    expect(pages[1].actualFrames).toBe(46);
    expect(pages[2].actualFrames).toBe(240);
  });

  it('量的是渲染出来的窗口：后端下发的 displayStart 优先于"首字发音帧"', () => {
    const sheet = sheetOf(
      [
        {
          id: 'scene-1',
          narration: '第一句。第二句。',
          durationFrames: 300,
          subtitlePages: [
            { tokens: ['第', '一', '句', '。'], starts: [0, 10, 20, 30], displayStart: 0 },
            { tokens: ['第', '二', '句', '。'], starts: [100, 110, 120, 130], displayStart: 60 },
          ],
        },
      ],
      300,
      [120],
    );
    const pages = readCheck(sheet).pages;
    // 下一屏第 60 帧就露出，而不是等它的第一个字（第 100 帧）
    expect(pages[0].actualFrames).toBe(60);
    expect(pages[1].actualFrames).toBe(240);
  });

  it('没有 displayStart 时按模板的换页口径推导：首屏从 0 起，其余提前 6 帧露出', () => {
    const sheet = sheetOf(
      [
        {
          id: 'scene-1',
          narration: '第一句。第二句。',
          durationFrames: 300,
          subtitlePages: [
            { tokens: ['第', '一', '句', '。'], starts: [30, 40, 50, 60] },
            { tokens: ['第', '二', '句', '。'], starts: [100, 110, 120, 130] },
          ],
        },
      ],
      300,
      [120],
    );
    const pages = readCheck(sheet).pages;
    // 首屏露出帧固定为 0（不是 30 - 6），第二屏是 100 - 6
    expect(pages[0].actualFrames).toBe(94);
    expect(pages[1].actualFrames).toBe(206);
  });
});
