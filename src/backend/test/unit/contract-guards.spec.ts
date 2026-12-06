/**
 * 方案 §0.4 的守卫测试。
 *
 * 1. 新契约模块里不能出现中文字面量。契约是"声明 + 核对"的机制，一旦代码里
 *    开始出现具体物品/主题的名字，就会有人顺着它写词表，回到 v1 的老路。
 *    只扫描本方案新增的模块；提示词文件（scene-contract-prompt.ts）按 §0.1
 *    明确豁免——提示词文本不受这条约束。
 * 2. 历史词表冻结。`emoji-lexicon`、`prop-lexicon`、`scene-venue` 的关键词表、
 *    `visual-keywords.config` 只有老分镜路径会读；条目增加意味着有人在往新链路
 *    里塞词表。快照一旦变化，必须显式确认"这次增加是合理的"再更新数字。
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { PROP_KEYWORDS, PROP_LABELS } from '../../src/modules/learning/video/prop-lexicon';
import {
  HABITAT_TO_VENUE,
  INDOOR_KEYWORDS,
  INSTITUTION_KEYWORDS,
} from '../../src/modules/learning/video/scene-venue';
import {
  ACTION_KEYWORDS,
  ENVIRONMENT_TAG_KEYWORDS,
  HABITAT_KEYWORDS,
} from '../../src/modules/learning/visual-keywords.config';

const repoRoot = join(__dirname, '../../../..');
const backendRoot = join(repoRoot, 'src/backend');

/** 本方案新增的契约模块（提示词文件除外，见 §0.1） */
const GUARDED_MODULES = [
  join(backendRoot, 'src/modules/learning/video/scene-contract.ts'),
  join(backendRoot, 'src/modules/learning/video/scene-contract-mode.ts'),
  join(backendRoot, 'src/modules/learning/video/prop-geometry.ts'),
  join(backendRoot, 'src/modules/learning/video/native-template-fit.ts'),
  join(backendRoot, 'src/modules/learning/video/subject-gap.ts'),
  join(backendRoot, 'src/modules/learning/video/subject-gap-repair.ts'),
  join(backendRoot, 'src/modules/learning/video/stage-pure/contract-capabilities.ts'),
  join(repoRoot, 'src/video-remotion/src/stage/contract-capabilities.ts'),
];

/** 数字书写语法（§0.1 第 2 条）：这是唯一允许出现在代码里的汉字集合 */
const NUMERAL_SYNTAX = /[零〇一二两三四五六七八九十第]/g;

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n');
}

describe('§0.4 新模块零中文字面量', () => {
  it.each(GUARDED_MODULES)('%s', (file) => {
    const code = stripComments(readFileSync(file, 'utf8')).replace(NUMERAL_SYNTAX, '');
    const offenders = code
      .split('\n')
      .map((line, index) => ({ line: index + 1, text: line.trim() }))
      .filter((entry) => /\p{Script=Han}/u.test(entry.text));
    expect(offenders).toEqual([]);
  });
});

describe('§0.4 历史词表冻结（条目增加必须显式确认）', () => {
  it('prop-lexicon 的标签与关键词表', () => {
    expect(Object.keys(PROP_LABELS)).toHaveLength(10);
    expect(Object.keys(PROP_KEYWORDS)).toHaveLength(10);
    expect(
      Object.values(PROP_KEYWORDS).reduce((sum, keywords) => sum + keywords.length, 0),
    ).toBe(25);
  });

  it('scene-venue 的场地与室内关键词表', () => {
    expect(Object.keys(HABITAT_TO_VENUE)).toHaveLength(4);
    // 20 = 21 里移出「幼儿园」：机构名室内外都有，归 INSTITUTION_KEYWORDS 兜底
    expect(INDOOR_KEYWORDS).toHaveLength(20);
    expect(INSTITUTION_KEYWORDS).toEqual(['幼儿园', 'kindergarten']);
  });

  it('visual-keywords.config 的动作/环境/场景关键词表', () => {
    expect(ACTION_KEYWORDS).toHaveLength(9);
    expect(HABITAT_KEYWORDS).toHaveLength(4);
    expect(ENVIRONMENT_TAG_KEYWORDS).toHaveLength(20);
    const total = (mappings: Array<{ keywords?: string[] }>) =>
      mappings.reduce((sum, mapping) => sum + (mapping.keywords || []).length, 0);
    expect(total(ACTION_KEYWORDS)).toBe(49);
    expect(total(HABITAT_KEYWORDS)).toBe(17);
    expect(total(ENVIRONMENT_TAG_KEYWORDS)).toBe(87);
  });

  it('emoji-lexicon 的名词表', () => {
    // 表本身没有导出（只暴露 lookupEmoji），从源码数条目。
    const source = readFileSync(
      join(backendRoot, 'src/modules/learning/video/stage-pure/emoji-lexicon.ts'),
      'utf8',
    );
    const block = source.slice(
      source.indexOf('const LEXICON'),
      source.indexOf('const SORTED_KEYS'),
    );
    const entries = block.match(/[\u4e00-\u9fa5]+:\s*"/g) || [];
    // 174：2026-12-05 确认 +虎/兔/猴/狮 四个单字别名（与多字词指向同一 emoji）
    expect(entries).toHaveLength(174);
  });
});