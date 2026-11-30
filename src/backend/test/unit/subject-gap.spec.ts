import {
  declaredSubjectLabels,
  findSubjectGaps,
  normalizeSubjectQuotes,
} from '../../src/modules/learning/video/subject-gap';

describe('subject-gap', () => {
  const narration = '小熊拿着苹果，小猴在滑梯旁边看。';

  it('主体清单只保留旁白里逐字出现的片段，去重并限长', () => {
    expect(
      normalizeSubjectQuotes(['小熊', '苹果', '苹果', '香蕉', '小熊拿着苹果小猴在滑梯旁边看'], narration),
    ).toEqual(['小熊', '苹果']);
    expect(normalizeSubjectQuotes('not-a-list', narration)).toEqual([]);
    expect(normalizeSubjectQuotes([{ quote: '滑梯' }], narration)).toEqual(['滑梯']);
  });

  it('声明来源覆盖 props / 角色 / 图节点 / 画板标签 / 模板参数', () => {
    const labels = declaredSubjectLabels({
      props: [{ name: '苹果' }, 'not-object-string'],
      performance: { actors: [{ id: 'bear', label: '小熊' }] },
      sceneGraph: { nodes: [{ label: '滑梯', subject: '滑梯' }] },
      figure: { labels: [{ text: '数轴' }], shapes: [{ kind: 'subjectIcon', subject: '蝴蝶' }] },
      animationTemplate: { id: 'x', params: { characters: ['小猴'], speech: '你好' } },
    });
    expect(labels).toEqual(
      expect.arrayContaining(['苹果', '小熊', '滑梯', '数轴', '蝴蝶', '小猴', '你好']),
    );
  });

  it('包含关系任一方向都算已覆盖；没被任何声明承载的才是缺口', () => {
    const scene = {
      props: [{ name: '红苹果' }],
      performance: { actors: [{ label: '小熊' }] },
    };
    expect(findSubjectGaps(scene, ['苹果', '小熊乐乐', '小猴', '滑梯'])).toEqual(['小猴', '滑梯']);
  });

  it('没有任何声明时，所有主体都是缺口；没有主体时没有缺口', () => {
    expect(findSubjectGaps({}, ['小熊'])).toEqual(['小熊']);
    expect(findSubjectGaps({ props: [{ name: '苹果' }] }, [])).toEqual([]);
  });
});
