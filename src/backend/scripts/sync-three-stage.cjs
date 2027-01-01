/**
 * 把"舞台/角色"源码同步成后端可以直接内联进任务目录的字符串常量。
 *
 * 为什么需要这一步：
 * 生成的分镜 TSX 是"字符串产物"（DynamicRemotionFile.content），后端不能 import
 * 一个 .tsx 文件，只能在渲染时把源码原样写进 .generated/remotion-tasks/task-<id>/。
 * 而组件本身必须在 Remotion 工程里可类型检查、可预览。两边共用一份源码、
 * 由脚本转成 JSON 字符串常量（用 JSON.stringify 避免手写转义），改完跑一次即可。
 *
 * 为什么是"一组文件"而不是一个文件：
 * 姿态解算（character/pose.ts）被 3D 舞台和 2D 角色共用，任何一个渲染器要用它，
 * 任务目录里就得有它。所以同步的单位是"渲染层的一组源码"，不是单个组件。
 * 写入位置与源目录结构一致（character/、three/），相对 import 才不会失效。
 *
 * 用法：node scripts/sync-three-stage.cjs  （backend 目录下 npm run sync:three-stage）
 */
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const remotionSrc = path.join(repoRoot, 'src', 'video-remotion', 'src');

/** 按依赖顺序排列：被依赖的放前面，便于人工阅读产物 */
/** stage/ 目录下需要同步的文件（纯 TS 的 5 个同时会拷贝给后端做校验，见文件末尾） */
const PURE_STAGE_FILES = [
  'camera.ts',
  'reveal.ts',
  'themes.ts',
  'emoji-lexicon.ts',
  'action-params.ts',
  // 场景契约的渲染端能力表与模板标签：后端仲裁/校验必须与渲染端读同一份数据
  'scene-labels.ts',
  'contract-capabilities.ts',
  // 素材清单：名字 → 内置道具 id。后端仲裁/预检与渲染端共用，不许各写一份
  'art-manifest.ts',
  // 时段变换与数量布局：纯函数，后端测试直接 import，渲染端也使用
  'time-of-day.ts',
  'count-layout.ts',
];
const STAGE_FILES = [...PURE_STAGE_FILES, 'SceneCaption.tsx', 'ParallaxBackground.tsx'];

const SOURCES = [
  ['character/motion-clips.ts', path.join(remotionSrc, 'character', 'motion-clips.ts')],
  ['character/pose.ts', path.join(remotionSrc, 'character', 'pose.ts')],
  // 取景定律与布景注册表：两个渲染器都要 import，必须在角色/舞台之前写进任务目录
  ['character/stage-layout.ts', path.join(remotionSrc, 'character', 'stage-layout.ts')],
  ['character/setpiece.ts', path.join(remotionSrc, 'character', 'setpiece.ts')],
  // 场地配方（数据）与装饰资产（组件）。world 依赖配方、WorldLayer 依赖两者，
  // 少同步一个，任务目录里就会在 import 处炸——而且只在线上出片时才炸。
  ['character/venue-recipes.ts', path.join(remotionSrc, 'character', 'venue-recipes.ts')],
  // 场地层：整节课共用的世界 + 镜头。渲染器依赖它，必须排在它们之前
  ['character/world.ts', path.join(remotionSrc, 'character', 'world.ts')],
  ['character/venue-assets.tsx', path.join(remotionSrc, 'character', 'venue-assets.tsx')],
  ['character/WorldLayer.tsx', path.join(remotionSrc, 'character', 'WorldLayer.tsx')],
  // 道具：几何数据（prop-art.ts）与渲染器（prop-glyph.tsx）分开同步。
  // 数据层被后端单测直接 import，所以必须是 .ts；渲染器只有模板用。
  ['character/prop-art.ts', path.join(remotionSrc, 'character', 'prop-art.ts')],
  ['character/prop-glyph.tsx', path.join(remotionSrc, 'character', 'prop-glyph.tsx')],
  ['character/Puppet2D.tsx', path.join(remotionSrc, 'character', 'Puppet2D.tsx')],
  // 名条布局仲裁：Puppet2D 直接 import，漏同步会在出片时才炸
  ['character/name-tag.ts', path.join(remotionSrc, 'character', 'name-tag.ts')],
  // 气泡时间窗：模板里的各个舞台直接 import（旁白字幕时间轴 → 可见窗口）
  ['character/speech-window.ts', path.join(remotionSrc, 'character', 'speech-window.ts')],
  // 幕内逐句焦点：表演舞台按分镜 beats 强调"这一句在讲谁"，模板直接 import
  ['character/beat-focus.ts', path.join(remotionSrc, 'character', 'beat-focus.ts')],
  // 配色描边规则：肢体可读性依赖它，同样由 Puppet2D 直接 import
  ['character/contrast.ts', path.join(remotionSrc, 'character', 'contrast.ts')],
  ['three/ThreeActionStage.tsx', path.join(remotionSrc, 'three', 'ThreeActionStage.tsx')],
  ['theme/animations.ts', path.join(remotionSrc, 'theme', 'animations.ts')],
  ['theme/colors.ts', path.join(remotionSrc, 'theme', 'colors.ts')],
  ['theme/fonts.ts', path.join(remotionSrc, 'theme', 'fonts.ts')],
  ['data/topic-video.ts', path.join(remotionSrc, 'data', 'topic-video.ts')],
  ['components/BackgroundBubbles.tsx', path.join(remotionSrc, 'components', 'BackgroundBubbles.tsx')],
  // 共享字幕条：SlideScene 与 Blender 帧序列合成共用，漏同步会让任务目录缺 import
  ['components/SubtitleBar.tsx', path.join(remotionSrc, 'components', 'SubtitleBar.tsx')],
  ['utils/animation-helpers.ts', path.join(remotionSrc, 'utils', 'animation-helpers.ts')],
  ['scenes/animated/math/CountingObjectsScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'math', 'CountingObjectsScene.tsx')],
  ['scenes/animated/math/ShapeBuilderScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'math', 'ShapeBuilderScene.tsx')],
  ['scenes/animated/math/NumberLineScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'math', 'NumberLineScene.tsx')],
  ['scenes/animated/math/AbacusScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'math', 'AbacusScene.tsx')],
  ['scenes/animated/language/CharacterStrokeScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'language', 'CharacterStrokeScene.tsx')],
  ['scenes/animated/language/WordRevealScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'language', 'WordRevealScene.tsx')],
  ['scenes/animated/language/StorySceneScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'language', 'StorySceneScene.tsx')],
  ['scenes/animated/language/WhiteboardStoryScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'language', 'WhiteboardStoryScene.tsx')],
  ['scenes/animated/science/SeasonsCycleScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'science', 'SeasonsCycleScene.tsx')],
  ['scenes/animated/science/WaterCycleScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'science', 'WaterCycleScene.tsx')],
  ['scenes/animated/science/RainbowScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'science', 'RainbowScene.tsx')],
  ['scenes/animated/science/LightRefractionScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'science', 'LightRefractionScene.tsx')],
  ['scenes/animated/science/PlantGrowthScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'science', 'PlantGrowthScene.tsx')],
  ['scenes/animated/science/ScienceConceptCardScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'science', 'ScienceConceptCardScene.tsx')],
  ['scenes/animated/science/DayNightCycleScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'science', 'DayNightCycleScene.tsx')],
  ['scenes/animated/art/ColorMixingScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'art', 'ColorMixingScene.tsx')],
  ['scenes/animated/art/DrawingStepsScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'art', 'DrawingStepsScene.tsx')],
  ['scenes/animated/art/ArtWhiteboardDemoScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'art', 'ArtWhiteboardDemoScene.tsx')],
  ['scenes/animated/art/ArtExplanationCardScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'art', 'ArtExplanationCardScene.tsx')],
  ['scenes/animated/social/EmotionFacesScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'social', 'EmotionFacesScene.tsx')],
  ['scenes/animated/social/DailyRoutineScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'social', 'DailyRoutineScene.tsx')],
  ['scenes/animated/TeachingWhiteboardScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'TeachingWhiteboardScene.tsx')],
  ['scenes/puppet-motion.ts', path.join(remotionSrc, 'scenes', 'puppet-motion.ts')],
  ['scenes/SlideScene.tsx', path.join(remotionSrc, 'scenes', 'SlideScene.tsx')],
  // 教学动作场景（action.*）：2.5D 视差舞台 + 九种布局。依赖 stage/*，必须排在 Router 之前
  ...STAGE_FILES.map((f) => [`stage/${f}`, path.join(remotionSrc, 'stage', f)]),
  ['scenes/animated/action/ActionScene.tsx', path.join(remotionSrc, 'scenes', 'animated', 'action', 'ActionScene.tsx')],
  ['scenes/animated/AnimatedSceneRouter.tsx', path.join(remotionSrc, 'scenes', 'animated', 'AnimatedSceneRouter.tsx')],
];

const targetPath = path.join(
  __dirname,
  '..',
  'src',
  'modules',
  'learning',
  'video',
  'stage-template.ts',
);

const files = [];
for (const [taskPath, sourcePath] of SOURCES) {
  if (!fs.existsSync(sourcePath)) {
    // 2D 角色还没落地时不阻塞 3D 的同步；真正需要它时后端会因为缺文件而报错，
    // 这里只提示，不静默跳过（否则线上会出现"import 找不到模块"的难查故障）。
    console.warn(`[sync-stage] skip (missing): ${path.relative(repoRoot, sourcePath)}`);
    continue;
  }
  // 换行统一成 LF 再嵌入：源文件在磁盘上是什么换行取决于谁用什么编辑器存过
  // （Windows 上是 CRLF），而生成物是要提交的。不统一的话，某个文件被编辑器
  // 存一次就会让这里多出"整行都变了"的 diff——实际内容一个字没改，review 时
  // 只能靠人眼分辨，最后没人敢看。
  files.push({
    path: taskPath,
    content: fs.readFileSync(sourcePath, 'utf-8').replace(/\r\n/g, '\n'),
  });
}

if (files.length === 0) {
  console.error('[sync-stage] no source files found');
  process.exit(1);
}

/**
 * 相对 import 必须能在同一批文件里解析到。
 *
 * 生成目录只有这里列出的文件：某个组件 import 了一个没进清单的模块时，本地
 * typecheck 一切正常（工程里有这个文件），只有线上出片才在 tsc 阶段炸——任务
 * 86 的 `./name-tag` 就是这么漏的。这里按任务目录的路径解析，缺一个就停。
 */
const syncedPaths = new Set(files.map((file) => file.path));
const missingImports = [];
for (const file of files) {
  const dir = path.posix.dirname(file.path);
  const specs = [
    ...file.content.matchAll(/from\s+['"](\.[^'"]+)['"]/g),
    ...file.content.matchAll(/import\s+['"](\.[^'"]+)['"]/g),
  ].map((match) => match[1]);
  for (const spec of specs) {
    const base = path.posix.normalize(path.posix.join(dir, spec));
    const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`];
    if (candidates.some((candidate) => syncedPaths.has(candidate))) continue;
    missingImports.push(`${file.path} → ${spec}`);
  }
}
if (missingImports.length) {
  console.error('[sync-stage] relative imports not in the synced file set:');
  for (const item of [...new Set(missingImports)]) console.error(`  - ${item}`);
  process.exit(1);
}

const header = [
  '/**',
  ' * 渲染层源码常量（自动生成，请勿手改）。',
  ' *',
  ' * 来源：src/video-remotion/src/character、three、scenes、theme、data、components、utils',
  ' * 重生成：cd src/backend && npm run sync:three-stage',
  ' *',
  ' * 生成任务目录时由 video-generation-agent.service.ts 逐个写入（路径与源目录一致），',
  ' * 模板只负责 import。用 JSON 字符串字面量而不是模板字符串：源码里的反引号、',
  ' * ${}、反斜杠都不用再转义。',
  ' */',
  '',
  'export type StageTemplateFile = { path: string; content: string };',
  '',
  '',
].join('\n');

const body = `export const STAGE_TEMPLATE_FILES: StageTemplateFile[] = ${JSON.stringify(files, null, 2)};\n`;

fs.writeFileSync(targetPath, header + body, 'utf-8');

// 旧文件（单文件常量）如果还在，删掉避免两处常量漂移
const legacy = path.join(__dirname, '..', 'src', 'modules', 'learning', 'video', 'three-stage-template.ts');
if (fs.existsSync(legacy)) {
  fs.unlinkSync(legacy);
  console.log(`[sync-stage] removed legacy ${path.relative(repoRoot, legacy)}`);
}

// 纯 TS 的舞台契约（镜头/揭示节拍/主题/参数归一化）同步一份给后端：
// 分镜校验要用同一份 normalizeActionParams，才能保证"后端放行 == 渲染端能画"。
const purePath = path.join(__dirname, '..', 'src', 'modules', 'learning', 'video', 'stage-pure');
fs.mkdirSync(purePath, { recursive: true });
for (const name of PURE_STAGE_FILES) {
  const src = fs.readFileSync(path.join(remotionSrc, 'stage', name), 'utf-8').replace(/\r\n/g, '\n');
  const banner =
    '/* eslint-disable */\n' +
    '// 自动生成，请勿手改。来源：src/video-remotion/src/stage/' + name + '\n' +
    '// 重生成：cd src/backend && npm run sync:three-stage\n';
  fs.writeFileSync(path.join(purePath, name), banner + src, 'utf-8');
}
console.log(`[sync-stage] wrote ${PURE_STAGE_FILES.length} pure stage files → video/stage-pure/`);

const total = files.reduce((sum, f) => sum + Buffer.byteLength(f.content, 'utf-8'), 0);
console.log(
  `[sync-stage] wrote ${path.relative(repoRoot, targetPath)} — ${files.length} files, ${(total / 1024).toFixed(1)} KB`,
);

/**
 * 内置道具标记同步给后端。
 *
 * 后端要在装配期给内置道具光栅化出 alpha 网格（方案 §6.2），就必须拿到
 * 渲染层的 markup 事实源。用 TypeScript AST 取对象字面量，而不是正则/求值：
 * 正则会被改一行注释就错位，求值等于把仓库源码当代码执行。
 */
function extractBuiltinPropArt(propArtPath) {
  const ts = require('typescript');
  const source = ts.createSourceFile(
    propArtPath,
    fs.readFileSync(propArtPath, 'utf-8'),
    ts.ScriptTarget.Latest,
    true,
  );
  let canvas = 0;
  let markup = null;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (node.name.text === 'PROP_BUILTIN_CANVAS' && node.initializer && ts.isNumericLiteral(node.initializer)) {
        canvas = Number(node.initializer.text);
      }
      if (
        node.name.text === 'PROP_BUILTIN_MARKUP' &&
        node.initializer &&
        ts.isObjectLiteralExpression(node.initializer)
      ) {
        markup = {};
        for (const prop of node.initializer.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          const key = prop.name.getText(source).replace(/^['"]|['"]$/g, '');
          const init = prop.initializer;
          if (!ts.isStringLiteral(init) && !ts.isNoSubstitutionTemplateLiteral(init)) {
            throw new Error(`[sync-stage] PROP_BUILTIN_MARKUP.${key} is not a string literal`);
          }
          markup[key] = init.text;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!markup || !Object.keys(markup).length || !canvas) {
    throw new Error('[sync-stage] PROP_BUILTIN_MARKUP/PROP_BUILTIN_CANVAS not found in prop-art.ts');
  }
  return { canvas, markup };
}

const builtinArt = extractBuiltinPropArt(path.join(remotionSrc, 'character', 'prop-art.ts'));

/**
 * 素材清单与 prop-art 必须描述同一批道具：清单里的 id 多一个（画不出）或少一个
 * （后端误判不可画）都会让仲裁与实际渲染脱节。放在同步时核对而不是运行期，
 * 是因为它是"两份数据是否同源"的问题，出一次就应该在提交前炸掉。
 */
function extractArtManifestIds(manifestPath) {
  const ts = require('typescript');
  const source = ts.createSourceFile(
    manifestPath,
    fs.readFileSync(manifestPath, 'utf-8'),
    ts.ScriptTarget.Latest,
    true,
  );
  let ids = null;
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'BUILTIN_PROP_IDS' &&
      node.initializer
    ) {
      // `[...] as const` 的 initializer 是 AsExpression，先剥掉断言
      const init = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (ts.isArrayLiteralExpression(init)) {
        ids = init.elements.filter((el) => ts.isStringLiteral(el)).map((el) => el.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!ids) throw new Error('[sync-stage] BUILTIN_PROP_IDS not found in art-manifest.ts');
  return ids;
}

const manifestIds = extractArtManifestIds(path.join(remotionSrc, 'stage', 'art-manifest.ts'));
const markupIds = Object.keys(builtinArt.markup);
const missingInManifest = markupIds.filter((id) => !manifestIds.includes(id));
const missingInArt = manifestIds.filter((id) => !markupIds.includes(id));
if (missingInManifest.length || missingInArt.length) {
  throw new Error(
    '[sync-stage] art-manifest BUILTIN_PROP_IDS drifted from prop-art PROP_BUILTIN_MARKUP: ' +
      `missingInManifest=[${missingInManifest.join(',')}] missingInArt=[${missingInArt.join(',')}]`,
  );
}

const builtinPath = path.join(purePath, 'prop-builtin-markup.ts');
fs.writeFileSync(
  builtinPath,
  [
    '/* eslint-disable */',
    '// 自动生成，请勿手改。来源：src/video-remotion/src/character/prop-art.ts',
    '// 重生成：cd src/backend && npm run sync:three-stage',
    `export const PROP_BUILTIN_CANVAS = ${builtinArt.canvas};`,
    `export const PROP_BUILTIN_MARKUP: Record<string, string> = ${JSON.stringify(builtinArt.markup, null, 2)};`,
    '',
  ].join('\n'),
  'utf-8',
);
console.log(
  `[sync-stage] wrote ${path.relative(repoRoot, builtinPath)} — ${Object.keys(builtinArt.markup).length} builtin props`,
);

/**
 * SVG 物品词表的标签同步给后端。
 *
 * 后端判断"story-scene 画不画得出这个词"必须用渲染端同一份词表，
 * 否则会出现"后端以为能画、实际画灰圆"（任务 75 的积木/滑梯）或反向误让位。
 */
function extractSvgItemLabels(filePath) {
  const ts = require('typescript');
  const source = ts.createSourceFile(
    filePath,
    fs.readFileSync(filePath, 'utf-8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const labels = [];
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'SVG_ITEM_MAP' &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const prop of node.initializer.properties) {
        if (!ts.isPropertyAssignment(prop) || !ts.isObjectLiteralExpression(prop.initializer)) continue;
        const labelProp = prop.initializer.properties.find(
          (p) => ts.isPropertyAssignment(p) && p.name.getText(source).replace(/^['"]|['"]$/g, '') === 'label',
        );
        if (labelProp && ts.isStringLiteral(labelProp.initializer) && labelProp.initializer.text) {
          labels.push(labelProp.initializer.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!labels.length) throw new Error('[sync-stage] SVG_ITEM_MAP labels not found in animation-helpers.ts');
  return [...new Set(labels)];
}

/**
 * 场地 id 同步给后端。
 *
 * 契约现在允许分镜声明 `setting.venue`；后端必须在生成期拒绝未注册的场地，
 * 而"注册了哪些场地"只有渲染端配方表知道。与道具/SVG 词表同一原则：
 * 两份清单各自维护，迟早一份多一个、一份少一个。
 */
function extractVenueIds(filePath) {
  const ts = require('typescript');
  const source = ts.createSourceFile(
    filePath,
    fs.readFileSync(filePath, 'utf-8'),
    ts.ScriptTarget.Latest,
    true,
  );
  let ids = null;
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'BUILTIN_VENUES' &&
      node.initializer
    ) {
      const init = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (ts.isArrayLiteralExpression(init)) {
        ids = init.elements.filter((el) => ts.isStringLiteral(el)).map((el) => el.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!ids || !ids.length) throw new Error('[sync-stage] BUILTIN_VENUES not found in venue-recipes.ts');
  return ids;
}

const venueIds = extractVenueIds(path.join(remotionSrc, 'character', 'venue-recipes.ts'));
const venueIdsPath = path.join(purePath, 'venue-ids.ts');
fs.writeFileSync(
  venueIdsPath,
  [
    '/* eslint-disable */',
    '// 自动生成，请勿手改。来源：src/video-remotion/src/character/venue-recipes.ts',
    '// 重生成：cd src/backend && npm run sync:three-stage',
    `export const VENUE_IDS: readonly string[] = ${JSON.stringify(venueIds, null, 2)};`,
    '',
  ].join('\n'),
  'utf-8',
);
console.log(
  `[sync-stage] wrote ${path.relative(repoRoot, venueIdsPath)} — ${venueIds.length} venues`,
);

const svgLabels = extractSvgItemLabels(path.join(remotionSrc, 'utils', 'animation-helpers.ts'));
const svgLabelsPath = path.join(purePath, 'svg-item-labels.ts');
fs.writeFileSync(
  svgLabelsPath,
  [
    '/* eslint-disable */',
    '// 自动生成，请勿手改。来源：src/video-remotion/src/utils/animation-helpers.ts',
    '// 重生成：cd src/backend && npm run sync:three-stage',
    `export const SVG_ITEM_LABELS: readonly string[] = ${JSON.stringify(svgLabels, null, 2)};`,
    '',
  ].join('\n'),
  'utf-8',
);
console.log(
  `[sync-stage] wrote ${path.relative(repoRoot, svgLabelsPath)} — ${svgLabels.length} svg item labels`,
);
