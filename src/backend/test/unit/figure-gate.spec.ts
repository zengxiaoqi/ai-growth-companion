/**
 * 生成期画板闸门：修不好的 figure 在这里摘掉，而不是留给预检把整片判死。
 *
 * 摘掉后必须留下可归因的痕迹（generationNotes.figureDropped），否则成片里
 * 少一张图没人知道是模型画错还是渲染丢了。
 */

import { dropUnrenderableFigures } from '../../src/modules/learning/video/figure-gate';

const rainbow = () => ({
  shapes: [
    { kind: 'arc', cx: 800, cy: 640, r: 490, from: 4, to: 176, stroke: '#E5484D', width: 34 },
    { kind: 'arc', cx: 800, cy: 640, r: 410, from: 4, to: 176, stroke: '#FFC53D', width: 34 },
    { kind: 'circle', cx: 800, cy: 300, r: 120, fill: '#3E63DD' },
  ],
  labels: [{ text: '彩虹', x: 800, y: 560 }],
});

describe('dropUnrenderableFigures', () => {
  it('合格的画板保留并归一化', () => {
    const scenes: any[] = [{ title: '彩虹', figure: rainbow() }];
    const dropped = dropUnrenderableFigures(scenes);
    expect(dropped).toEqual([]);
    expect(scenes[0].figure.shapes.length).toBe(3);
    expect(scenes[0].generationNotes).toBeUndefined();
  });

  it('几何被拒的画板摘掉，并在 generationNotes 留因', () => {
    const scenes: any[] = [
      { title: '空画板', figure: { shapes: [] }, sceneGraph: { relation: 'chain', nodes: [] } },
    ];
    const dropped = dropUnrenderableFigures(scenes);
    expect(dropped).toEqual([{ sceneIndex: 0, title: '空画板', reason: 'empty' }]);
    expect(scenes[0].figure).toBeUndefined();
    // 同幕的其它可画结构不能被连累
    expect(scenes[0].sceneGraph).toBeTruthy();
    expect(scenes[0].generationNotes.figureDropped).toEqual(['figure dropped (empty)']);
  });

  it('几何合理但贴出安全区的画板同样摘掉，拒因为 safe-area', () => {
    const scenes: any[] = [
      { figure: { ...rainbow(), labels: [{ text: '彩虹', x: 0, y: 560 }] } },
    ];
    const dropped = dropUnrenderableFigures(scenes);
    expect(dropped).toEqual([{ sceneIndex: 0, reason: 'safe-area' }]);
    expect(scenes[0].figure).toBeUndefined();
    expect(scenes[0].generationNotes.figureDropped).toEqual(['figure dropped (safe-area)']);
  });

  it('追加而不是覆盖既有诊断；没有画板的幕不碰', () => {
    const scenes: any[] = [
      {
        figure: { shapes: [] },
        generationNotes: { figureDropped: ['figure dropped (coverage)'], subjectGaps: ['篮子'] },
      },
      { sceneGraph: { relation: 'chain', nodes: [] } },
    ];
    dropUnrenderableFigures(scenes);
    expect(scenes[0].generationNotes).toEqual({
      figureDropped: ['figure dropped (coverage)', 'figure dropped (empty)'],
      subjectGaps: ['篮子'],
    });
    expect(scenes[1].generationNotes).toBeUndefined();
  });

  it('多幕同时被拒时逐幕归因', () => {
    const scenes: any[] = [
      { title: 'A', figure: { shapes: [] } },
      { title: 'B', figure: rainbow() },
      { title: 'C', figure: { ...rainbow(), labels: [{ text: '彩虹', x: 0, y: 560 }] } },
    ];
    const dropped = dropUnrenderableFigures(scenes);
    expect(dropped.map((item) => [item.sceneIndex, item.reason])).toEqual([
      [0, 'empty'],
      [2, 'safe-area'],
    ]);
    expect(scenes[1].figure).toBeTruthy();
  });
});
