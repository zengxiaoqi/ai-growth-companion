/**
 * 演员群像闸门：count/quote 声明不成立时摘掉声明、保留幕。
 *
 * 与画板闸门同一失败策略——数量写坏只影响"这一幕画几个"，
 * 不能让整节课出不了片。任一路径（工具、课程包、缓存分镜）进入渲染前
 * 都过 dropInvalidEnsembles，因此这里钉住的是最终进入渲染的原始 scene。
 */

import {
  auditEnsemble,
  dropInvalidEnsembles,
  ensembleViolations,
} from '../../src/modules/learning/video/ensemble-contract';

const sceneOf = (
  actors: Array<Record<string, unknown>>,
  verb: string,
  narration: string,
) => ({
  narration,
  performance: { actors, actions: [{ verb }] },
});

describe('auditEnsemble', () => {
  it('合法群像没有违约项', () => {
    const scene = sceneOf(
      [{ id: 'rabbit', label: '小兔', role: 'helper', count: 3, quote: '三只小兔' }],
      'walk',
      '森林里来了三只小兔。',
    );
    expect(ensembleViolations(scene, scene.narration, '5-6')).toEqual([]);
  });

  it('quote 没绑定数量：actor-count-quote', () => {
    const scene = sceneOf(
      [{ id: 'rabbit', label: '小兔', role: 'helper', count: 3, quote: '森林里' }],
      'walk',
      '森林里来了三只小兔。',
    );
    expect(ensembleViolations(scene, scene.narration, '5-6')).toContain('actor-count-quote:rabbit=3');
  });

  it('非群像动词：actor-count-verb', () => {
    const scene = sceneOf(
      [{ id: 'rabbit', label: '小兔', role: 'helper', count: 3, quote: '三只小兔' }],
      'handover',
      '森林里来了三只小兔。',
    );
    expect(ensembleViolations(scene, scene.narration, '5-6')).toContain('actor-count-verb:handover');
  });

  it('越界 count：actor-count-invalid', () => {
    const scene = sceneOf(
      [{ id: 'rabbit', label: '小兔', role: 'helper', count: 7, quote: '七只小兔' }],
      'walk',
      '森林里来了七只小兔。',
    );
    expect(ensembleViolations(scene, scene.narration, '5-6')).toContain('actor-count-invalid:rabbit=7');
  });

  it('一幕两个群像主体：第二个被摘掉', () => {
    const scene = sceneOf(
      [
        { id: 'rabbit', label: '小兔', role: 'helper', count: 3, quote: '三只小兔' },
        { id: 'bear', label: '小熊', role: 'helper', count: 2, quote: '两只小熊' },
      ],
      'walk',
      '三只小兔和两只小熊一起走。',
    );
    const audit = auditEnsemble(scene, scene.narration, '5-6');
    expect(audit.drops.map((drop) => drop.actor)).toEqual(['bear']);
  });

  it('总人数超过年龄上限：群像声明被摘掉', () => {
    const scene = sceneOf(
      [
        { id: 'rabbit', label: '小兔', role: 'helper', count: 4, quote: '四只小兔' },
        { id: 'bear', label: '小熊', role: 'helper' },
      ],
      'walk',
      '四只小兔和小熊一起走。',
    );
    const audit = auditEnsemble(scene, scene.narration, '3-4');
    expect(audit.drops.map((drop) => drop.actor)).toEqual(['rabbit']);
    expect(audit.drops[0].reason).toBe('actor-count-total:5>4');
  });
});

describe('dropInvalidEnsembles', () => {
  it('删除 count/quote，写 generationNotes，并保留幕的其它内容', () => {
    const bad = sceneOf(
      [{ id: 'rabbit', label: '小兔', role: 'helper', count: 3, quote: '森林里' }],
      'walk',
      '森林里来了三只小兔。',
    );
    const good = sceneOf(
      [{ id: 'bear', label: '小熊', role: 'helper', count: 2, quote: '两只小熊' }],
      'walk',
      '两只小熊来了。',
    );
    const dropped = dropInvalidEnsembles([bad, good], '5-6');

    expect(dropped).toHaveLength(1);
    expect(dropped[0].sceneIndex).toBe(0);
    const repaired = bad.performance.actors[0] as Record<string, unknown>;
    expect(repaired.count).toBeUndefined();
    expect(repaired.quote).toBeUndefined();
    expect(repaired.label).toBe('小兔');
    expect((bad as any).generationNotes.actorCountDropped).toEqual([
      'actor count dropped (actor-count-quote:rabbit=3)',
    ]);
    // 合法声明原样保留
    const intact = good.performance.actors[0] as Record<string, unknown>;
    expect(intact.count).toBe(2);
    expect(intact.quote).toBe('两只小熊');
  });

  it('没有群像声明的分镜不产生任何改动', () => {
    const scene = sceneOf([{ id: 'bear', label: '小熊', role: 'helper' }], 'walk', '小熊走过来。');
    expect(dropInvalidEnsembles([scene], '5-6')).toEqual([]);
    expect((scene as any).generationNotes).toBeUndefined();
  });
});
