import {
  validateAuthorSource,
  validateAuthorTaskDir,
  AUTHOR_CONTRACT_TS,
  AUTHOR_GENERATED_LESSON_TSX,
  AUTHOR_INDEX_TS,
  AUTHOR_MOTION_HELPERS_TS,
  AUTHOR_PART_FOCUS_TSX,
  AUTHOR_SAFE_TEXT_TSX,
  AUTHOR_SCIENCE_STAGE_TSX,
  AUTHOR_SCENE_CHROME_TSX,
  buildAuthorRootTsx,
} from '../../src/modules/learning/video/author-contract';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as remotionTsValidator from '../../src/modules/learning/remotion-ts-validator';
import * as ts from 'typescript';

const compileAuthorFunction = (
  declaration: string,
  name: string,
  parameterNames: string[],
): ((...args: unknown[]) => unknown) => {
  const { outputText } = ts.transpileModule(`${declaration}\nreturn ${name};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  });
  return new Function(...parameterNames, outputText) as (...args: unknown[]) => unknown;
};

const VALID_SOURCE = `import React from "react";
import { useCurrentFrame, interpolate, Sequence, Audio, staticFile } from "remotion";
import type { AuthorLessonProps } from "./contract";
import { SceneChrome } from "./scene-chrome";

export const GeneratedLesson: React.FC<AuthorLessonProps> = (props) => {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 30], [0, 1], { extrapolateRight: "clamp" });
  return (
    <div style={{ opacity }}>
      {props.scenes.map((scene, i) => (
        <Sequence key={scene.id} from={i * scene.durationFrames} durationInFrames={scene.durationFrames}>
          {scene.narrationSrc ? <Audio src={staticFile(scene.narrationSrc)} /> : null}
          <SceneChrome
            title={scene.title}
            caption={scene.onScreenText}
            accent={scene.accentColor}
            progress={frame / scene.durationFrames}
          />
        </Sequence>
      ))}
    </div>
  );
};
`;

describe('validateAuthorSource', () => {
  it('accepts a contract-conforming component', () => {
    expect(validateAuthorSource(VALID_SOURCE)).toEqual([]);
  });

  it('requires the fixed GeneratedLesson export', () => {
    const errors = validateAuthorSource(
      VALID_SOURCE.replace('export const GeneratedLesson', 'const Lesson'),
    );
    expect(errors.some((e) => e.includes('GeneratedLesson'))).toBe(true);
  });

  it('requires the AuthorLessonProps type import from ./contract', () => {
    const errors = validateAuthorSource(
      VALID_SOURCE.replace('import type { AuthorLessonProps } from "./contract";', ''),
    );
    expect(errors.some((e) => e.includes('./contract'))).toBe(true);
  });

  it('requires deterministic SceneChrome for title and caption', () => {
    const source = VALID_SOURCE.replace('import { SceneChrome } from "./scene-chrome";', '');
    const errors = validateAuthorSource(source);
    expect(errors.some((error) => error.includes('SceneChrome'))).toBe(true);
  });

  it('requires frame-driven animation', () => {
    const errors = validateAuthorSource(VALID_SOURCE.replace('useCurrentFrame()', '0'));
    expect(errors.some((e) => e.includes('useCurrentFrame'))).toBe(true);
  });

  it.each([
    ['Date.now()', 'const t = Date.now();'],
    ['Math.random()', 'const r = Math.random();'],
    ['setTimeout()', 'setTimeout(() => {}, 100);'],
    ['fetch()', 'fetch("https://example.com");'],
    ['eval()', 'eval("1");'],
    ['require()', 'const fs = require("fs");'],
    ['browser globals', 'const w = window.innerWidth;'],
  ])('rejects %s', (_label, snippet) => {
    const errors = validateAuthorSource(
      VALID_SOURCE.replace(
        'const frame = useCurrentFrame();',
        `const frame = useCurrentFrame();\n  ${snippet}`,
      ),
    );
    expect(errors.some((e) => e.includes('forbidden'))).toBe(true);
  });

  it('does not flag forbidden words inside comments or string literals', () => {
    const source = VALID_SOURCE.replace(
      'const frame = useCurrentFrame();',
      '// window.document 与 localStorage 只是注释里的词\n  const label = "document.title / setTimeout 演示文字";\n  const frame = useCurrentFrame();',
    );
    expect(validateAuthorSource(source)).toEqual([]);
  });

  it('rejects node builtin imports', () => {
    const errors = validateAuthorSource(`import { readFileSync } from "fs";\n${VALID_SOURCE}`);
    expect(errors.some((e) => e.includes('node builtin import'))).toBe(true);
  });

  it('rejects imports outside react / remotion / ./contract / ./motion-helpers', () => {
    const errors = validateAuthorSource(`import { z } from "zod";\n${VALID_SOURCE}`);
    expect(errors.some((e) => e.includes('import not allowed: zod'))).toBe(true);
  });

  it('accepts ./motion-helpers imports', () => {
    const source = VALID_SOURCE.replace(
      'import type { AuthorLessonProps } from "./contract";',
      'import type { AuthorLessonProps } from "./contract";\nimport { focusScale, ageAmplitude } from "./motion-helpers";',
    );
    expect(validateAuthorSource(source)).toEqual([]);
  });

  it('rejects Easing.linear without an exemption comment', () => {
    const source = VALID_SOURCE.replace(
      'const frame = useCurrentFrame();',
      'const frame = useCurrentFrame();\n  const e = Easing.linear;',
    );
    const errors = validateAuthorSource(source);
    expect(errors.some((err) => err.includes('Easing.linear'))).toBe(true);
  });

  it.each([
    ['same line', 'const e = Easing.linear; // linear-ok: 匀速旋转'],
    ['previous line', '// linear-ok: 进度条匀速\n  const e = Easing.linear;'],
  ])('accepts Easing.linear with a linear-ok comment on the %s', (_label, snippet) => {
    const source = VALID_SOURCE.replace(
      'const frame = useCurrentFrame();',
      `const frame = useCurrentFrame();\n  ${snippet}`,
    );
    expect(validateAuthorSource(source)).toEqual([]);
  });

  it('does not flag Easing.linear inside comments or strings', () => {
    const source = VALID_SOURCE.replace(
      'const frame = useCurrentFrame();',
      '// Easing.linear 只是注释\n  const note = "Easing.linear 演示文字";\n  const frame = useCurrentFrame();',
    );
    expect(validateAuthorSource(source)).toEqual([]);
  });

  it('keeps line alignment across multi-line block comments for the linear rule', () => {
    const source = VALID_SOURCE.replace(
      'const frame = useCurrentFrame();',
      '/* 多行\n  块注释 */\n  const e = Easing.linear;',
    );
    const errors = validateAuthorSource(source);
    expect(errors.some((err) => err.includes('Easing.linear at line 9'))).toBe(true);
  });
});

describe('science author contract', () => {
  const scienceSource = `${VALID_SOURCE}
import { ScienceStage, SummaryStage } from "./science-stage";
const stage = <ScienceStage scene={props.scenes[0]} frame={frame} fps={props.fps} />;
const summary = <SummaryStage scene={props.scenes[0]} frame={frame} fps={props.fps} />;
`;

  it('accepts data-driven science stages', () => {
    expect(validateAuthorSource(scienceSource, { domain: 'science' } as any)).toEqual([]);
  });

  it('requires the science stages for science props', () => {
    const errors = validateAuthorSource(VALID_SOURCE, { domain: 'science' } as any);
    expect(errors.some((error) => error.includes('ScienceStage'))).toBe(true);
  });

  it('rejects fixed scene-id routing', () => {
    const source = scienceSource.replace('const stage =', 'if (scene.id === "scene-1") {}\nconst stage =');
    const errors = validateAuthorSource(source, { domain: 'science' } as any);
    expect(errors.some((error) => error.includes('fixed scene-id'))).toBe(true);
  });

  it('provides a contract-valid topic-neutral science starter', () => {
    expect(validateAuthorSource(AUTHOR_GENERATED_LESSON_TSX, { domain: 'science' } as any)).toEqual([]);
    const output = ts.transpileModule(AUTHOR_GENERATED_LESSON_TSX, {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX },
      fileName: 'GeneratedLesson.tsx',
      reportDiagnostics: true,
    });
    expect(output.diagnostics).toEqual([]);
    expect(AUTHOR_GENERATED_LESSON_TSX).toContain('ageGroup={props.ageGroup === "3-4" ? "3-4" : "5-6"}');
    expect(AUTHOR_GENERATED_LESSON_TSX).toContain('index === finalIndex');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('plan.entities.filter((entity) => entity.role === "summary")');
    expect(AUTHOR_GENERATED_LESSON_TSX).not.toContain('withSummaryPoints');
    expect(AUTHOR_GENERATED_LESSON_TSX).not.toMatch(/泡泡糖|小兔|scene-[1-6]/);
  });

it('drives reveal and focus from beats instead of scanning narration text', () => {
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const revealFrame = (plan: ScenePlan, entity: ScenePlanEntity): number =>');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const focusEntity = (plan: ScenePlan, frame: number): ScenePlanEntity | undefined =>');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('typeof entity.enter === "number" ? entity.enter : 8');
    for (const legacy of ['nodeSemantic', 'nodeClauseMatch', 'semanticMotionRange', 'semanticTint', 'clauseStartFrame', 'splitNarration', 'activeBeatIndex']) {
      expect(AUTHOR_SCIENCE_STAGE_TSX).not.toContain(legacy);
    }
  });

  it('dispatches stages by plan mode and layout variant', () => {
    for (const mode of ['process', 'cycle', 'compare', 'flow', 'group']) {
      expect(AUTHOR_SCIENCE_STAGE_TSX).toContain(`plan.mode === "${mode}"`);
    }
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('plan.layout === "group:spotlight"');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('plan.layout === "flow:radial"');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const cameraPush = (plan: ScenePlan, frame: number): number =>');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('beat.motion !== "camera-push"');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('beat.motion === "spring-pop"');
  });

  it('animates only through declared actions and primitive transforms', () => {
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const transformFor = (primitive: TransformPrimitive | undefined, value: number) =>');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('transformFor(action ? action.primitive : undefined, actionProgress(plan, entity, frame))');
    for (const primitive of ['grow', 'shrink', 'stretch', 'compress', 'break', 'split', 'merge', 'flow', 'fall', 'rise', 'rotate', 'pour', 'melt', 'emit', 'bounce']) {
      expect(AUTHOR_SCIENCE_STAGE_TSX).toContain(`case "${primitive}":`);
    }
    const declaration = AUTHOR_SCIENCE_STAGE_TSX.match(
      /const transformFor = \(primitive: TransformPrimitive \| undefined, value: number\) => \{[\s\S]*?\n\};/,
    )?.[0];
    expect(declaration).toBeDefined();
    const transformFor = compileAuthorFunction(declaration!, 'transformFor', [])() as (
      primitive: string,
      value: number,
    ) => { sx: number; sy: number; rot: number; alpha: number; dy: number };
    expect(transformFor('grow', 0).sx).toBeCloseTo(0.55);
    expect(transformFor('grow', 1).sx).toBeCloseTo(1);
    expect(transformFor('shrink', 1).sx).toBeCloseTo(0.58);
    expect(transformFor('rotate', 1).rot).toBe(360);
    expect(transformFor('break', 1).alpha).toBeCloseTo(0.1);
    expect(transformFor(undefined, 1)).toEqual({ sx: 1, sy: 1, dx: 0, dy: 0, rot: 0, alpha: 1 });
  });

  it('renders glyphs from the closed shape family with a labeled fallback', () => {
    for (const shape of ['bubble', 'block', 'granules', 'fruit-round', 'berry-cluster', 'citrus', 'liquid-drop', 'creature', 'plant', 'tool', 'body-mouth', 'sound-wave', 'flow-lines', 'shadow', 'cloud', 'celestial', 'color-band', 'warning', 'no-swallow', 'bin']) {
      expect(AUTHOR_SCIENCE_STAGE_TSX).toContain(`case "${shape}":`);
    }
    expect(AUTHOR_SCIENCE_STAGE_TSX).toMatch(/case "label-card":\s*default:/);
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const ShapeGlyph: React.FC<GlyphProps>');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('shape={entity.shape}');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('tint={entity.tint}');
    expect(AUTHOR_SCIENCE_STAGE_TSX).not.toContain('SemanticIcon');
  });

  it('takes safety banners from plan.cautions instead of re-scanning the narration', () => {
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('plan.cautions.filter');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('<CautionChips plan={plan} frame={frame} fps={fps} />');
    expect(AUTHOR_SCIENCE_STAGE_TSX).not.toContain('不能吞');
  });

  it('measures card labels by pixel width and keeps word cards readable', () => {
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const maxChars = maxWidth ? Math.max(3, Math.floor(maxWidth / (fontSize * 1.04)))');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('<EntityLabel text={display} x={x + cardW / 2} y={labelY} size={size} maxWidth={cardW - 48} />');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const labelY = y + cardH - 24 - metrics.lineHeight * (metrics.lines.length - 1);');
    // 标签压在树冠等纹理背景上时描边不够：统一垫白色圆角底托，字号下限 24
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const fontSize = Math.max(24, Math.min(40, size * 0.155));');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const pillW = widest + fontSize * 1.2;');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('fill="#FFFFFF" opacity={0.94}');
    // 词卡的字必须落在不透明浅底上，tint 只做描边
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('rx={s * 0.2} fill="#FFFFFF" opacity={0.92}');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('fontWeight={800} fill="#203040">{wrap(label, 2, 1)[0] || "知"}');
  });

  it('paints the acted-on subject underneath an action glyph', () => {
    // 动作形（拉长/缩回）必须带主体，否则画面只有箭头，QA 会判"旁白主体不在画面里"
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const baseInner = baseShape && baseShape !== "elastic"');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('<ShapeGlyph shape={baseShape} label={label} tint={baseTint || tint}');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('baseShape={entity.subjectShape} baseTint={entity.subjectTint}');
    // 两个形变态的基线几何必须不同：不靠动画进度，也不靠箭头方向单独区分
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('trend === "contract" ? "scale(0.7 1.12)"');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('trend={trend}');
  });

  it('keeps summary cards plan-backed and stage entities free of summary rows', () => {
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('entity.role !== "summary"');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('plan.entities.filter((entity) => entity.role === "summary")');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('item.entity.sourceId || item.entity.nodeId');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('scene.topic || scene.title || "本课主题"');
    expect(AUTHOR_GENERATED_LESSON_TSX).not.toContain('withSummaryPoints');
  });

  it('keeps a single focus in the process stage', () => {
    // 分步图标高亮时，中央主体的同心虚线圈必须让位：两个虚线焦点同时出现会被 QA 判双焦点
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const subjectFocused = !focus || focus.nodeId === subject.nodeId ? 1 : 0;');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('opacity={(0.35 + 0.45 * progressValue) * subjectFocused}');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('opacity={0.45 * (1 - progressValue) * subjectFocused}');
  });

  it('prefers figure data, degrades to labeled graph cards, and never invents hollow placeholders', () => {
    const figureBranch = AUTHOR_SCIENCE_STAGE_TSX.indexOf('if (scene.figure && scene.figure.shapes && scene.figure.shapes.length) return <FigureStage');
    const planBranch = AUTHOR_SCIENCE_STAGE_TSX.indexOf('const plan = scene.scenePlan || fallbackPlan(scene);');
    expect(figureBranch).toBeGreaterThan(-1);
    expect(figureBranch).toBeLessThan(planBranch);
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('shape: "label-card"');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('degradations: ["plan:missing"]');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('if (scene.characterSrc) return <HeroStage');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('Extended_Pictographic');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('transform="translate(160 220)"');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('cy - r * Math.sin');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('shape.kind === "polygon"');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('shape.kind === "line"');
    expect(AUTHOR_SCIENCE_STAGE_TSX).not.toMatch(/泡泡糖|小兔|scene-[1-6]/);
    expect(AUTHOR_SCIENCE_STAGE_TSX).not.toMatch(/Math\.random|Date\.now|setTimeout|setInterval/);
  });

  it('typechecks the complete generated science project with the real Remotion compiler', async () => {
    const remotionDir = path.resolve(__dirname, '../../../video-remotion');
    const generatedRoot = path.join(remotionDir, '.generated');
    await fs.mkdir(generatedRoot, { recursive: true });
    const taskDir = await fs.mkdtemp(path.join(generatedRoot, 'author-contract-typecheck-'));
    const files = {
      'contract.ts': AUTHOR_CONTRACT_TS,
      'motion-helpers.ts': AUTHOR_MOTION_HELPERS_TS,
      'part-focus.tsx': AUTHOR_PART_FOCUS_TSX,
      'safe-text.tsx': AUTHOR_SAFE_TEXT_TSX,
      'scene-chrome.tsx': AUTHOR_SCENE_CHROME_TSX,
      'science-stage.tsx': AUTHOR_SCIENCE_STAGE_TSX,
      'GeneratedLesson.tsx': AUTHOR_GENERATED_LESSON_TSX,
      'Root.tsx': buildAuthorRootTsx('ContractTypecheck', 300),
      'index.ts': AUTHOR_INDEX_TS,
    };
    try {
      await Promise.all(Object.entries(files).map(([name, source]) => fs.writeFile(path.join(taskDir, name), source, 'utf8')));
      // Generated scenes can use the renderer's existing shared components.
      // The old task-only rootDir rejects this with TS6059 even with noEmit.
      await fs.writeFile(path.join(taskDir, 'shared-import.ts'), "import '../../../src/Root';\n", 'utf8');
      const result = await remotionTsValidator.checkGeneratedFiles(taskDir, remotionDir);
      expect(result.errors).toEqual([]);
      expect(result.passed).toBe(true);
    } finally {
      await fs.rm(taskDir, { recursive: true, force: true });
    }
  }, 90_000);

  it('keeps stage sources syntactically valid and free of nondeterminism', () => {
    for (const [name, source] of [
      ['science-stage', AUTHOR_SCIENCE_STAGE_TSX],
      ['scene-chrome', AUTHOR_SCENE_CHROME_TSX],
    ] as const) {
      const output = ts.transpileModule(source, {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX },
        fileName: `${name}.tsx`,
        reportDiagnostics: true,
      });
      expect(output.diagnostics).toEqual([]);
    }
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('export const ScienceStage');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('export const SummaryStage');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('viewBox="0 0 1920 1080"');
    expect(AUTHOR_SCIENCE_STAGE_TSX).toContain('const fallbackPlan = (scene: AuthorScene): ScenePlan =>');
    expect(AUTHOR_SCIENCE_STAGE_TSX).not.toMatch(/Math.random|Date.now|setTimeout|setInterval/);
    expect(AUTHOR_SCENE_CHROME_TSX).toContain('!title.includes(caption) && !caption.includes(title)');
    expect(AUTHOR_SCENE_CHROME_TSX).toContain('<svg width="1920" height="1080"');
  });
});

describe('AUTHOR_MOTION_HELPERS_TS', () => {
  it('exports the documented primitives and stays within the contract', () => {
    for (const name of [
      'ageAmplitude',
      'clamp01',
      'progress',
      'springEnter',
      'focusScale',
      'staggerEnter',
      'popScale',
      'swellScale',
    ]) {
      expect(AUTHOR_MOTION_HELPERS_TS).toContain(`export const ${name}`);
    }
    expect(AUTHOR_MOTION_HELPERS_TS).not.toMatch(
      /Math\.random|Date\.now|setTimeout|setInterval|require\s*\(/,
    );
    expect(AUTHOR_MOTION_HELPERS_TS).toContain('from "remotion"');
    expect(AUTHOR_MOTION_HELPERS_TS).not.toMatch(/from\s+["'](?!\.\/|react|remotion)/);
  });
});

describe('validateAuthorTaskDir', () => {
  afterEach(() => jest.restoreAllMocks());

  it('forwards the cancellation signal to TypeScript validation', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'author-contract-'));
    const check = jest
      .spyOn(remotionTsValidator, 'checkGeneratedFiles')
      .mockResolvedValue({ passed: true, errors: [], rawOutput: '' });
    const controller = new AbortController();

    try {
      await fs.writeFile(path.join(dir, 'GeneratedLesson.tsx'), VALID_SOURCE, 'utf8');
      await expect(validateAuthorTaskDir(dir, dir, controller.signal)).resolves.toEqual({
        ok: true,
        errors: [],
      });
      expect(check).toHaveBeenCalledWith(dir, dir, controller.signal);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('uses task props to enforce the science author contract', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'author-contract-science-'));
    jest
      .spyOn(remotionTsValidator, 'checkGeneratedFiles')
      .mockResolvedValue({ passed: true, errors: [], rawOutput: '' });
    try {
      await fs.writeFile(path.join(dir, 'GeneratedLesson.tsx'), VALID_SOURCE, 'utf8');
      await fs.writeFile(path.join(dir, 'props.json'), JSON.stringify({ domain: 'science' }), 'utf8');
      const result = await validateAuthorTaskDir(dir, dir);
      expect(result.ok).toBe(false);
      expect(result.errors.some((error) => error.includes('ScienceStage'))).toBe(true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('throws a deadline-compatible error when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      validateAuthorTaskDir('missing-task', 'missing-remotion', controller.signal),
    ).rejects.toMatchObject({ name: 'VideoTaskDeadlineError' });
  });

  it('reports a missing GeneratedLesson.tsx without running tsc', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'author-contract-'));
    try {
      const result = await validateAuthorTaskDir(dir, dir);
      expect(result.ok).toBe(false);
      expect(result.errors).toEqual(['GeneratedLesson.tsx not written yet']);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
