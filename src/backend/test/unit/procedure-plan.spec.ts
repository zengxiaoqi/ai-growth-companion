import * as fs from 'fs';
import * as path from 'path';
import {
  buildProcedurePlan,
  isProcedureCourse,
  normalizeProcedureSteps,
} from '../../src/modules/learning/procedure-plan';

const contentDir = path.resolve(__dirname, '../../../content');

function readCourse(relativePath: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(contentDir, relativePath), 'utf-8'));
}

describe('procedure plan', () => {
  it('extracts the folded-paper steps from art_103', () => {
    const plan = buildProcedurePlan(readCourse('5-6-years/17-craft.json'));

    expect(plan.source).toBe('explicit');
    expect(plan.field).toBe('steps');
    expect(plan.topicTitle).toBe('折纸飞机');
    expect(plan.steps.map((step) => step.label)).toEqual([
      '准备正方形纸',
      '对折成三角形',
      '两边向中线折',
      '翻过来折翅膀',
    ]);
  });

  it('falls through to the next field when a higher-priority field is too short', () => {
    const plan = buildProcedurePlan({
      content: [
        { type: 'practice', title: '短步骤', steps: ['只一步', '两步'] },
        { type: 'game', title: '完整任务', tasks: ['剪一剪', '贴一贴', '画一画'] },
      ],
    });

    expect(plan.field).toBe('tasks');
    expect(plan.topicTitle).toBe('完整任务');
    expect(plan.steps.length).toBe(3);
  });

  it('normalizes object entries, dedupes and truncates long labels', () => {
    const labels = normalizeProcedureSteps([
      { name: '相同步骤' },
      '相同步骤',
      { title: '这是一个特别特别长的步骤名称用于截断验证' },
      '',
      { unknown: 'no-label-key' },
      '最后一个',
    ]);

    expect(labels[0]).toBe('相同步骤');
    expect(labels[1].endsWith('…')).toBe(true);
    expect(labels[1].length).toBeLessThanOrEqual(17);
    expect(labels).toContain('最后一个');
    expect(labels.filter((label) => label === '相同步骤')).toHaveLength(1);
  });

  it('returns no plan when fewer than three steps exist', () => {
    const plan = buildProcedurePlan(readCourse('5-6-years/14-experiment.json'));

    expect(plan.source).toBeNull();
    expect(plan.steps).toEqual([]);
  });

  it('marks hands-on art/science courses as procedure courses', () => {
    expect(isProcedureCourse(readCourse('5-6-years/17-craft.json'), 'art')).toBe(true);
    expect(isProcedureCourse(readCourse('5-6-years/14-experiment.json'), 'science')).toBe(true);
    expect(isProcedureCourse(readCourse('3-4-years/01-colors.json'), 'language')).toBe(false);
  });
});