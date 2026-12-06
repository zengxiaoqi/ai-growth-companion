import {
  speechBubbleVisibleAt,
  speechBubbleWindow,
  type SubtitlePageCue,
} from '../../../video-remotion/src/character/speech-window';

/**
 * 气泡时间窗：气泡是旁白某一句的视图，只在这句被念到的区间里显示。
 * 这里用真实 subtitlePages 的形状（token = 字 + 尾随标点，starts = 场景内相对帧）。
 */

/** "小熊把积木递给小兔，小兔开心地说谢谢你陪我搭积木。"（长句，逗号后换屏） */
const PAGES: SubtitlePageCue[] = [
  {
    tokens: ['小', '熊', '把', '积', '木', '递', '给', '小', '兔，', '小', '兔', '开', '心', '地', '说'],
    starts: [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 75],
  },
  {
    tokens: ['谢', '谢', '你', '陪', '我', '搭', '积', '木。'],
    starts: [96, 102, 108, 114, 120, 126, 132, 138],
  },
];

describe('speechBubbleWindow', () => {
  it('台词整句落在第一屏：窗口从首字发音帧到该屏收尾（下一屏首帧）', () => {
    const window = speechBubbleWindow(PAGES, '递给小兔', 180);
    expect(window).toEqual({ kind: 'timed', from: 25, until: 96, page: 0 });
  });

  it('台词在最后一屏：收尾是场景末帧', () => {
    const window = speechBubbleWindow(PAGES, '谢谢你陪我搭积木', 180);
    expect(window).toEqual({ kind: 'timed', from: 96, until: 180, page: 1 });
  });

  it('台词跨屏：窗口起于首字、收于最后一个字所在屏的收尾', () => {
    const window = speechBubbleWindow(PAGES, '说谢谢你', 180);
    expect(window.kind).toBe('timed');
    if (window.kind !== 'timed') return;
    expect(window.from).toBe(75);
    expect(window.until).toBe(180);
    expect(window.page).toBe(0);
  });

  it('标点与空白不参与对齐：台词带引号/逗号也能对上旁白原文', () => {
    const window = speechBubbleWindow(PAGES, '“谢谢你，陪我！”', 180);
    expect(window).toEqual({ kind: 'timed', from: 96, until: 180, page: 1 });
  });

  it('旁白里没有的台词：ungrounded（渲染层不画，生成期回喂重写）', () => {
    expect(speechBubbleWindow(PAGES, '我们来比赛谁搭得高吧', 180)).toEqual({
      kind: 'ungrounded',
    });
  });

  it('没有词边界（旧任务/无配音）：untimed，由调用方按旧比例回退', () => {
    expect(speechBubbleWindow(undefined, '谢谢你陪我搭积木', 180)).toEqual({
      kind: 'untimed',
    });
    expect(speechBubbleWindow([], '谢谢你陪我搭积木', 180)).toEqual({ kind: 'untimed' });
  });

  it('台词全是标点或空白：untimed，不判成编造', () => {
    expect(speechBubbleWindow(PAGES, '……', 180)).toEqual({ kind: 'untimed' });
    expect(speechBubbleWindow(PAGES, '', 180)).toEqual({ kind: 'untimed' });
  });

  it('字幕页没有可念的字：untimed', () => {
    const empty: SubtitlePageCue[] = [{ tokens: ['……'], starts: [0] }];
    expect(speechBubbleWindow(empty, '谢谢', 180)).toEqual({ kind: 'untimed' });
  });
});

describe('speechBubbleVisibleAt', () => {
  const timed = { kind: 'timed' as const, from: 66, until: 132, page: 1 };

  it('窗口内可见，窗口外不可见，收尾帧本身已消失', () => {
    expect(speechBubbleVisibleAt(timed, 65)).toBe(false);
    expect(speechBubbleVisibleAt(timed, 66)).toBe(true);
    expect(speechBubbleVisibleAt(timed, 131)).toBe(true);
    expect(speechBubbleVisibleAt(timed, 132)).toBe(false);
  });

  it('untimed 交给调用方自己的回退条件：这里恒为可见', () => {
    expect(speechBubbleVisibleAt({ kind: 'untimed' }, 0)).toBe(true);
    expect(speechBubbleVisibleAt({ kind: 'untimed' }, 999)).toBe(true);
  });
});
