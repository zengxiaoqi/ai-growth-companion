import { sanitizeSceneDocument } from './lesson-scene';

export const ART_WHITEBOARD_TEMPLATE_ID = 'art.whiteboard-demo';
export const ART_WHITEBOARD_RENDERER_VERSION = 'art-whiteboard-v6';

export type ArtWhiteboardDrawingKind =
  'rainbow' | 'flower' | 'house' | 'tree' | 'fish' | 'cat' | 'sun' | 'butterfly' | 'generic';

const DEFAULT_COLORS = ['#FF6B6B', '#4DABF7', '#FFD43B', '#6BCB77'];

const DRAWING_STEPS: Record<ArtWhiteboardDrawingKind, string[]> = {
  rainbow: ['画一条大弧线', '从外到内添上弧线', '给彩虹涂上颜色', '添上两朵白云'],
  flower: ['画一条长长的花茎', '添上两片叶子', '画一圈花瓣', '点出圆圆的花心'],
  house: ['画一个方方的房子', '添上三角形的屋顶', '画门和窗户', '种下门前的小树'],
  tree: ['画粗粗的树干', '添上向两边伸展的树枝', '画一团树冠', '挂上红红的苹果'],
  fish: ['画一个椭圆的身体', '添上三角形的尾巴', '画上鱼鳍和鳞片', '点出眼睛和气泡'],
  cat: ['画一个圆圆的脑袋', '添上两只尖耳朵', '画眼睛、鼻子和嘴巴', '添上胡须'],
  sun: ['画一个圆圆的太阳', '向四周添上光芒', '画出开心的表情', '给太阳涂上颜色'],
  butterfly: ['画细细的身体', '画两对大翅膀', '给翅膀点上花纹', '添上触角'],
  generic: ['观察主题的样子', '用简单的线条画轮廓', '添上主要的细节', '涂上喜欢的颜色'],
};

function toText(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function templateId(scene: Record<string, any>): string {
  return toText(
    scene?.visual?.templateId,
    toText(scene?.animationTemplate?.id, toText(scene?.animationTemplate)),
  );
}

function isArtWhiteboardDemo(scene: Record<string, any>): boolean {
  return (
    templateId(scene) === ART_WHITEBOARD_TEMPLATE_ID || scene?.sceneRole === 'art-whiteboard-demo'
  );
}

function isArtExplanation(scene: Record<string, any>): boolean {
  return scene?.sceneRole === 'art-explanation';
}

export function inferArtWhiteboardKind(text: string): ArtWhiteboardDrawingKind {
  if (/蝴蝶/.test(text)) return 'butterfly';
  if (/鱼|鲸|鲨/.test(text)) return 'fish';
  if (/猫/.test(text)) return 'cat';
  if (/花|玫瑰/.test(text)) return 'flower';
  if (/树|苹果|果实/.test(text)) return 'tree';
  if (/房|屋|城堡|家/.test(text)) return 'house';
  if (/太阳/.test(text)) return 'sun';
  if (/彩虹/.test(text)) return 'rainbow';
  return 'generic';
}

export function buildArtWhiteboardParams(
  text: string,
  subject = '可爱的小作品',
): Record<string, any> {
  const drawingKind = inferArtWhiteboardKind(text);
  return {
    subject,
    drawingKind,
    steps: DRAWING_STEPS[drawingKind],
    colors: DEFAULT_COLORS,
    lineColor: '#3B3228',
    paper: '#F7F1E3',
  };
}

function resolveColors(pack: Record<string, any>): string[] {
  const authored = Array.isArray(pack?.modules?.drawing?.suggestedColors)
    ? pack.modules.drawing.suggestedColors
    : [];
  const colors = authored
    .map((value: unknown) => toText(value))
    .filter((value: string) => /^#[0-9a-f]{6}$/i.test(value));
  return colors.length > 0 ? colors.slice(0, 4) : DEFAULT_COLORS;
}

function sceneText(scene: Record<string, any>): string {
  return [
    scene?.title,
    scene?.scene,
    scene?.shot,
    scene?.narration,
    scene?.visualDescription,
    scene?.visualPrompt,
    scene?.imagePrompt,
    scene?.onScreenText,
    scene?.caption,
  ]
    .map((value) => toText(value))
    .join(' ');
}

function hasDrawingIntent(
  pack: Record<string, any>,
  scenes: Record<string, any>[],
  shots: Record<string, any>[],
): boolean {
  const topic = toText(pack?.topic, toText(pack?.title));
  if (/音乐|唱歌|乐器|节奏|舞蹈/.test(topic) && !/画画|绘画|简笔画|涂色|手工|画/.test(topic)) {
    return false;
  }
  const text = [topic, ...scenes.map(sceneText), ...shots.map(sceneText)].join(' ');
  return /画画|绘画|简笔画|涂色|描线|手工|折纸|剪纸|粘贴|印章|画|颜色|色彩|调色|混色|彩虹|花朵|大树|小鱼|小猫|太阳|蝴蝶|房子|美术/.test(
    text,
  );
}

function sourceText(pack: Record<string, any>, source: Record<string, any>): string {
  const drawing = pack?.modules?.drawing || {};
  return [pack?.topic, pack?.title, sceneText(source), drawing?.prompt, drawing?.reference].join(
    ' ',
  );
}

function normalizeDrawingSubject(subject: string): string {
  const normalized = subject
    .replace(/^(?:(?:学习|练习|试着|尝试|一起|来)?(?:画画|绘画|简笔画|涂色|一?画))+[\s:：-]*/, '')
    .trim();
  return normalized || '可爱的小作品';
}

function buildNarration(subject: string, steps: string[]): string {
  return [
    `今天我们来画${subject}。`,
    `先${steps[0]}。`,
    `再${steps[1]}。`,
    `然后${steps[2]}。`,
    `最后${steps[3]}。`,
    `看一看，${subject}画好了！`,
  ].join('');
}

function buildDemo(
  pack: Record<string, any>,
  source: Record<string, any>,
): { scene: Record<string, any>; shot: Record<string, any> } {
  const subject = toText(pack?.topic, toText(pack?.title, '可爱的小作品')).slice(0, 14);
  const drawingSubject = normalizeDrawingSubject(subject);
  const sourceDescription = sourceText(pack, source);
  const params: Record<string, any> = {
    ...buildArtWhiteboardParams(sourceDescription, subject),
    colors: resolveColors(pack),
  };
  const kind = params.drawingKind as ArtWhiteboardDrawingKind;
  const steps = params.steps as string[];
  const title = `白板示范：画${drawingSubject}`;
  const narration = buildNarration(drawingSubject, steps);
  const visualPrompt = `A clean children's whiteboard showing a step-by-step ${kind} drawing of ${drawingSubject}, bold outlines, bright crayon colors, no text`;
  const shared = {
    title,
    scene: title,
    shot: title,
    narration,
    visualDescription: visualPrompt,
    visualPrompt,
    imagePrompt: visualPrompt,
    onScreenText: `一起画${drawingSubject}`,
    caption: `一起画${drawingSubject}`,
    durationSec: 18,
    sceneRole: 'art-whiteboard-demo',
  };

  return {
    scene: {
      ...shared,
      id: 'art-whiteboard-demo',
      animationTemplate: { id: ART_WHITEBOARD_TEMPLATE_ID, params },
      animationParams: params,
      visual: {
        templateId: ART_WHITEBOARD_TEMPLATE_ID,
        templateParams: params,
        background: { type: 'indoor', themeColor: params.paper, accentColor: '#E67E22' },
        items: steps.map((label) => ({ label })),
      },
    },
    shot: {
      ...shared,
      animationTemplate: { id: ART_WHITEBOARD_TEMPLATE_ID, params },
      animationParams: params,
    },
  };
}

function makeStaticExplanation(scene: Record<string, any>, steps: string[]): Record<string, any> {
  const next: Record<string, any> = { ...scene, sceneRole: 'art-explanation' };
  delete next.animationTemplate;
  delete next.animationParams;
  const visual = { ...(next.visual || {}) };
  delete visual.templateId;
  delete visual.templateParams;
  next.visual = {
    ...visual,
    background: {
      ...(visual.background || {}),
      type: 'indoor',
      themeColor: '#FFF8F0',
      accentColor: '#E67E22',
    },
    items: steps.map((label) => ({ label })),
  };
  return next;
}

function buildWatchDocument(
  scenes: Record<string, any>[],
  existing?: Record<string, any>,
): Record<string, any> | null {
  const document = sanitizeSceneDocument(
    {
      ...(existing || {}),
      stepType: 'watch',
      mode: 'playback',
      scenes,
    },
    'watch',
    'playback',
  );
  return document ? { ...document, scenes: document.scenes } : null;
}

export function ensureArtWhiteboardDemo(pack: Record<string, any>): Record<string, any> {
  if (!pack || typeof pack !== 'object' || pack.domain !== 'art') return pack;

  const scenes = Array.isArray(pack.visualStory?.scenes) ? pack.visualStory.scenes : [];
  const shots = Array.isArray(pack.videoLesson?.shots) ? pack.videoLesson.shots : [];
  if (scenes.length === 0 && shots.length === 0) return pack;
  if (!hasDrawingIntent(pack, scenes, shots)) return pack;

  const nextScenes = scenes.filter((scene: Record<string, any>) => !isArtWhiteboardDemo(scene));
  const nextShots = shots.filter((shot: Record<string, any>) => !isArtWhiteboardDemo(shot));

  if (nextScenes.length === 0) {
    nextScenes.push(
      ...nextShots.map((shot: Record<string, any>, index: number) => ({
        ...shot,
        scene: toText(shot.title, toText(shot.shot, `场景${index + 1}`)),
      })),
    );
  }
  if (nextShots.length === 0) {
    nextShots.push(
      ...nextScenes.map((scene: Record<string, any>, index: number) => ({
        ...scene,
        shot: toText(scene.title, toText(scene.scene, `场景${index + 1}`)),
      })),
    );
  }
  while (nextScenes.length < nextShots.length) {
    const index = nextScenes.length;
    const shot = nextShots[index];
    nextScenes.push({
      ...shot,
      scene: toText(shot.title, toText(shot.shot, `场景${index + 1}`)),
    });
  }
  while (nextShots.length < nextScenes.length) {
    const index = nextShots.length;
    const scene = nextScenes[index];
    nextShots.push({
      ...scene,
      shot: toText(scene.title, toText(scene.scene, `场景${index + 1}`)),
    });
  }

  const explanationIndex = nextScenes.findIndex(isArtExplanation);
  const artIndex = nextScenes.findIndex((scene: Record<string, any>) =>
    templateId(scene).startsWith('art.'),
  );
  const insertAt = explanationIndex >= 0 ? explanationIndex : artIndex >= 0 ? artIndex : 0;
  const source = nextScenes[insertAt] || nextShots[insertAt] || {};
  const demo = buildDemo(pack, source);
  const steps = demo.scene.animationTemplate.params.steps as string[];

  nextScenes[insertAt] = makeStaticExplanation(nextScenes[insertAt] || source, steps);
  nextShots[insertAt] = makeStaticExplanation(nextShots[insertAt] || nextScenes[insertAt], steps);
  nextScenes.splice(insertAt + 1, 0, demo.scene);
  nextShots.splice(insertAt + 1, 0, demo.shot);

  const hasWatch = Object.prototype.hasOwnProperty.call(pack, 'watch');
  const hasWatchScene = Object.prototype.hasOwnProperty.call(pack, 'watchScene');
  const watchDocument =
    hasWatch || hasWatchScene
      ? buildWatchDocument(nextScenes, hasWatch ? pack.watch?.scene : pack.watchScene)
      : null;

  return {
    ...pack,
    ...(watchDocument && hasWatch
      ? { watch: { ...(pack.watch || {}), scene: watchDocument } }
      : {}),
    ...(watchDocument && hasWatchScene ? { watchScene: watchDocument } : {}),
    visualStory: { ...(pack.visualStory || {}), scenes: nextScenes },
    videoLesson: {
      ...(pack.videoLesson || {}),
      shots: nextShots,
      durationSec: nextShots.reduce(
        (sum: number, shot: Record<string, any>) => sum + (Number(shot?.durationSec) || 12),
        0,
      ),
    },
  };
}
