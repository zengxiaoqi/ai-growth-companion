import { Injectable, Logger } from '@nestjs/common';
import { LlmClientService } from '../../agent-framework/llm/llm-client.service';
import { extractJsonObject } from '../../agent-framework/core';
import { normalizeSceneGraph } from './video/scene-graph';
import {
  describeChoreographyGrammar,
  sanitizeBeats,
  splitSentences,
  type Beat,
} from './video/choreography';
import { auditSceneContract, isTimeOfDay, stripPunctuation } from './video/scene-contract';
import { auditNarrationStaging } from './video/narration-staging';
import { isVenueId } from './video/scene-venue';
import { VENUE_IDS } from './video/stage-pure/venue-ids';
import type { VisualQaVerdict } from './visual-qa.service';

type RepairableScene = {
  title?: string;
  narration?: string;
  onScreenText?: string;
  beats?: Beat[];
  sceneGraph?: unknown;
  figure?: { labels?: Array<{ text?: string }> };
  backgroundStyle?: string;
  accentColor?: string;
  durationSec?: number;
  setting?: { timeOfDay?: string; venue?: string };
  props?: unknown[];
  performance?: unknown;
  interaction?: unknown;
  track?: unknown;
  animationTemplate?: { id?: string; params?: Record<string, any>; templateReason?: string };
};

type ScenePatch = {
  index: number;
  narration?: string;
  venue?: string;
  beats?: unknown;
  backgroundStyle?: string;
  accentColor?: string;
};

const ACCENT_RE = /^#[0-9a-fA-F]{6}$/;
const VENUE_LABEL = VENUE_IDS.filter((id) => id !== 'night').join(' | ');

/**
 * 确定性路径的修复：QA 不达标时，把 verdict 回喂一次 LLM，只允许改
 * beats / backgroundStyle / accentColor（参数），以及在有"图文不符"证据时
 * 改 narration / setting.venue（台词与场地）。
 *
 * 为什么台词也能修：画面是声明的事实（props / performance / 模板 / venue），
 * 旁白却可以自由发挥。模型写了声明无法兑现的句子（手拉手、张开手接住），
 * 只改参数永远救不回来——必须让旁白回到"本幕演得出"的范围，或把场地改成
 * 旁白描述的地方。旁白改写有硬校验（引用片段逐字保留、契约问题不得增加），
 * 是否采纳仍由重渲后的 QA 决定（shouldAdoptRepair）。
 */
@Injectable()
export class VideoParamRepairService {
  private readonly logger = new Logger(VideoParamRepairService.name);

  constructor(private readonly llmClient: LlmClientService) {}

  async repair(
    storyboard: { scenes?: RepairableScene[] },
    verdict: VisualQaVerdict,
    ageGroup: string,
  ): Promise<{ scenes: RepairableScene[] } | null> {
    const scenes = storyboard?.scenes;
    if (!Array.isArray(scenes) || scenes.length === 0) return null;

    // 参数轮只能改 beats / backgroundStyle / accentColor；asset/code 问题必须交给
    // 创作引擎。主体缺失、模板错误和布局问题也无法靠这三类参数修复，
    // 若放行会消耗一次完整渲染预算却注定仍然过不了门禁。
    const paramIssues = verdict.issues.filter(
      (i) =>
        (i.severity === 'blocker' || i.severity === 'major') &&
        i.fixTarget === 'dsl' &&
        this.isParamRepairable(i),
    );
    // 图文不符类问题：画面是事实、旁白是自由文本，只能改旁白或场地去对齐。
    const narrationIndexes = this.narrationTargetIndexes(scenes, verdict);
    // 场地只对"场景与旁白不符"的幕开放：其他幕的场地是声明，不能被顺手改掉
    const venueIndexes = this.venueTargetIndexes(scenes, verdict);
    const narrationIssues = verdict.issues.filter(
      (i) =>
        (i.severity === 'blocker' || i.severity === 'major') &&
        this.isNarrationRepairable(i),
    );
    const issues = [...paramIssues, ...narrationIssues].filter(
      (issue, index, list) =>
        list.findIndex((other) => other === issue) === index,
    );
    if (issues.length === 0) return null;

    const patched = await this.llmPatch(scenes, issues, ageGroup);
    const next = scenes.map((s) => ({ ...s }));
    let changed = false;

    for (const patch of patched) {
      const scene = next[patch.index];
      if (!scene) continue;

      if (typeof patch.narration === 'string' && narrationIndexes.has(patch.index)) {
        const narration = this.acceptNarration(scene, patch.narration);
        if (narration) {
          scene.narration = narration;
          changed = true;
        }
      }

      if (typeof patch.venue === 'string' && venueIndexes.has(patch.index)) {
        const venue = patch.venue.trim().toLowerCase();
        const setting =
          scene.setting && typeof scene.setting === 'object' ? scene.setting : undefined;
        // 场地只改已有 v2 setting 的场景：没有 timeOfDay 的分镜不能凭空造一个
        if (
          setting &&
          isTimeOfDay(setting.timeOfDay) &&
          isVenueId(venue) &&
          venue !== 'night' &&
          setting.venue !== venue
        ) {
          scene.setting = { ...setting, venue };
          changed = true;
        }
      }

      if (patch.beats !== undefined) {
        // 旁白可能刚刚被改写：beats 的句位必须按新旁白重新结算
        const beats = sanitizeBeats(
          patch.beats,
          {
            narration: scene.narration || '',
            graph: normalizeSceneGraph(scene.sceneGraph),
            figureLabels: (scene.figure?.labels || [])
              .map((l) => l.text || '')
              .filter(Boolean)
              .slice(0, 12),
          },
          ageGroup,
        );
        if (beats.length) {
          scene.beats = beats;
          changed = true;
        }
      }
      if (
        patch.backgroundStyle === 'neutral' ||
        patch.backgroundStyle === 'environment' ||
        patch.backgroundStyle === 'plain'
      ) {
        // plain 是纯白底（SceneBackground 里就是一块 #fff），把环境背景改成
        // plain 等于把画面里的天空、草地、树全删掉。质检抱怨"背景不合适"时
        // 这样"修"只会让画面更空——实测一轮修参后整片视频变白底，比修之前差。
        // 素材对不上应该换 neutral（有主题柔光）或保留环境，不能一删了之。
        const isDowngrade =
          scene.backgroundStyle === 'environment' && patch.backgroundStyle === 'plain';
        if (!isDowngrade && scene.backgroundStyle !== patch.backgroundStyle) {
          scene.backgroundStyle = patch.backgroundStyle;
          changed = true;
        }
      }
      if (typeof patch.accentColor === 'string' && ACCENT_RE.test(patch.accentColor)) {
        if (scene.accentColor !== patch.accentColor) {
          scene.accentColor = patch.accentColor;
          changed = true;
        }
      }
    }

    // 兜底网：有关系图却没被任何拍点名的节点，补一拍 focus-ring。
    // "主体未成为视觉焦点"是 QA 最常见的 blocker，这条不依赖 LLM 是否听话。
    // sanitizeBeats 按 sentenceIndex 去重，所以每个补拍必须占不同的句位。
    for (const scene of next) {
      const graph = normalizeSceneGraph(scene.sceneGraph);
      if (!graph || !Array.isArray(scene.beats) || scene.beats.length === 0) continue;
      const covered = new Set<string>();
      for (const b of scene.beats) {
        for (const name of [b.focus, ...(b.reveal || [])]) {
          const node = graph.nodes.find(
            (n) => n.id === name || n.label === name || n.subject === name,
          );
          if (node) covered.add(node.id);
        }
      }
      const missing = graph.nodes.filter((n) => !covered.has(n.id));
      if (missing.length === 0) continue;

      const sentences = splitSentences(scene.narration || '');
      const used = new Set(scene.beats.map((b) => b.sentenceIndex));
      const extra: Beat[] = [];
      const overflow: string[] = [];
      for (const n of missing) {
        const names = [n.label, n.subject, n.id];
        let idx = sentences.findIndex(
          (s, i) => !used.has(i) && names.some((nm) => nm && s.includes(nm)),
        );
        if (idx < 0) idx = sentences.findIndex((_, i) => !used.has(i));
        if (idx >= 0) {
          used.add(idx);
          extra.push({ sentenceIndex: idx, focus: n.id, motion: 'focus-ring' });
        } else {
          overflow.push(n.id);
        }
      }
      const combined = scene.beats.map((b) => ({ ...b }));
      let oi = 0;
      const revealCap = ageGroup === '3-4' ? 1 : 6;
      for (const b of combined) {
        if (oi >= overflow.length) break;
        const cur = b.reveal || [];
        if (cur.length < revealCap) b.reveal = [...cur, overflow[oi++]];
      }
      scene.beats = sanitizeBeats(
        [...combined, ...extra],
        { narration: scene.narration || '', graph },
        ageGroup,
      );
      changed = true;
    }

    if (!changed) return null;
    this.logger.log(
      `[ParamRepair] patched ${patched.length} scene(s) from ${issues.length} actionable issue(s) ` +
        `(narration targets: ${[...narrationIndexes].map((i) => `scene-${i + 1}`).join(', ') || '-'})`,
    );
    return { scenes: next };
  }

  /**
   * 旁白改写的硬校验。旁白是自由文本，但不是可以随便改的装饰：
   *  - 所有声明引用的 quote 必须逐字保留，否则"画面按声明、旁白按新词"重新错位；
   *  - 契约问题（数字绑定、片段、场地合法性）不得增加，也不得出现新问题类型；
   *  - 旁白–演出闭合问题同样不得增加：新旁白不能点名本幕没声明的角色/动作/承载，
   *    也不能把别人那一幕的台词搬过来（实测修复轮把拍球幕的旁白写进了总结幕）；
   *  - 长度与中文含量兜底，防止模型返回占位文本。
   * 通过校验也不代表采纳——重渲后的 QA 才是裁判。
   */
  private acceptNarration(scene: RepairableScene, raw: string): string | null {
    const narration = raw.replace(/\s+/g, ' ').trim();
    const current = String(scene.narration || '').trim();
    if (!narration || narration === current) return null;
    // 与 buildDynamicSceneProps 的截断上限一致：超长会在渲染时被静默切掉，引用就会断
    if (narration.length < 10 || narration.length > 260) return null;
    if ((narration.match(/[\u4e00-\u9fa5]/g) || []).length < 8) return null;

    const stripped = stripPunctuation(narration);
    const quotesPreserved = this.declaredQuotes(scene).every((quote) =>
      stripped.includes(stripPunctuation(quote)),
    );
    if (!quotesPreserved) return null;

    const templateId = scene.animationTemplate?.id;
    const params = scene.animationTemplate?.params;
    const before = auditSceneContract(scene, current, templateId, params);
    const after = auditSceneContract(scene, narration, templateId, params);
    const beforeStaging = auditNarrationStaging(scene, current);
    const afterStaging = auditNarrationStaging(scene, narration);
    const beforeCount = before.problems.length + beforeStaging.length;
    const afterProblems = [...after.problems, ...afterStaging];
    if (afterProblems.length > beforeCount) return null;
    const beforeCodes = new Set(
      [...before.problems, ...beforeStaging].map((problem) => problem.code),
    );
    if (afterProblems.some((problem) => !beforeCodes.has(problem.code))) return null;
    return narration;
  }

  /** 这一幕旁白里必须逐字保留的引用片段（数字绑定的证据） */
  private declaredQuotes(scene: RepairableScene): string[] {
    const quotes: string[] = [];
    const push = (value: unknown) => {
      if (typeof value === 'string' && value.trim()) quotes.push(value.trim());
    };
    const actorsOf = (value: unknown) => {
      if (!Array.isArray(value)) return;
      for (const actor of value) push((actor as Record<string, any>)?.quote);
    };
    for (const prop of Array.isArray(scene.props) ? scene.props : []) {
      push((prop as Record<string, any>)?.quote);
      push((prop as Record<string, any>)?.state?.quote);
    }
    push((scene.track as Record<string, any>)?.quote);
    const performance = scene.performance as Record<string, any> | undefined;
    actorsOf(performance?.actors);
    for (const action of Array.isArray(performance?.actions) ? performance.actions : []) {
      actorsOf((action as Record<string, any>)?.actors);
    }
    const interaction = scene.interaction as Record<string, any> | undefined;
    actorsOf(interaction?.actors);
    if (scene.animationTemplate?.id === 'action.track') {
      push(scene.animationTemplate?.params?.quote);
    }
    return quotes;
  }

  /** QA 判为"场景与旁白不符"的场景序号：只有这些幕允许改 setting.venue */
  private venueTargetIndexes(
    scenes: RepairableScene[],
    verdict: VisualQaVerdict,
  ): Set<number> {
    const byId = new Map<string, number>();
    scenes.forEach((scene, index) => {
      byId.set(`scene-${index + 1}`, index);
      if (scene.title) byId.set(String(scene.title), index);
    });
    const indexes = new Set<number>();
    for (const issue of verdict.issues) {
      if (issue.severity !== 'blocker' && issue.severity !== 'major') continue;
      const text = `${issue.issue} ${issue.fixHint}`;
      if (!/(场景|场地|背景|环境|室内|户外|室外)/.test(text)) continue;
      if (!/(不符|不一致|对不上|错误|不搭|不匹配|错位)/.test(text)) continue;
      const index = byId.get(issue.sceneId);
      if (index !== undefined) indexes.add(index);
    }
    return indexes;
  }

  /** QA 判为"图文不符"的场景序号：只有这些幕允许改写旁白 */
  private narrationTargetIndexes(
    scenes: RepairableScene[],
    verdict: VisualQaVerdict,
  ): Set<number> {
    const byId = new Map<string, number>();
    scenes.forEach((scene, index) => {
      byId.set(`scene-${index + 1}`, index);
      if (scene.title) byId.set(String(scene.title), index);
    });
    const indexes = new Set<number>();
    for (const issue of verdict.issues) {
      if (issue.severity !== 'blocker' && issue.severity !== 'major') continue;
      if (!this.isNarrationRepairable(issue)) continue;
      const index = byId.get(issue.sceneId);
      if (index !== undefined) indexes.add(index);
    }
    return indexes;
  }

  private isParamRepairable(issue: VisualQaVerdict['issues'][number]): boolean {
    if (issue.fixTarget !== 'dsl') return false;
    const text = `${issue.issue} ${issue.fixHint}`.toLowerCase();
    return !/(主体.{0,8}(?:缺失|缺席|未出现|没有|不见了)|(?:没有|无|缺少).{0,8}(?:任何|所需|对应)?(?:主体|角色|图标|图形示意)|(?:替换|重排|增加).{0,4}分镜|(?:纯|通用).{0,6}(?:装饰|流程|图标|卡片)|(?:标题|文字|字幕).{0,6}(?:溢出|截断|裁切|不完整)|主体缺失|缺少主体|没有主体|主体未出现|角色缺失|缺少角色|图标缺失|模板错误|模板不兼容|模板选错|图文不符|图文严重|布局问题|布局错误|文字溢出|元素溢出|遮挡|重叠|错位|代码|组件|missing\s+(subject|character|icon)|no\s+(subject|renderable)|(layout|text|element)\s+(overflow|overlap|occlusion)|(occlusion|occluded|overlapping|overlap|misaligned)|template\s+(error|mismatch|incompatible)|(code|component)\s+(error|issue|fix))/i.test(
      text,
    );
  }

  /**
   * 图文不符类：旁白讲到的东西画面没有，或旁白与动作/场景对不上。
   * 只认"旁白 × 画面"同时出现且带不符/缺失语义的句子，避免把纯参数问题
   * （焦点弱、节奏慢）也引到旁白改写上。
   */
  private isNarrationRepairable(issue: VisualQaVerdict['issues'][number]): boolean {
    if (issue.fixTarget !== 'dsl' && issue.fixTarget !== 'asset') return false;
    const text = `${issue.issue} ${issue.fixHint}`;
    if (!/(图文|画面|镜头|场景|背景)/.test(text)) return false;
    if (!/(旁白|台词|文案|对话|字幕|所述|说)/.test(text)) return false;
    return /(不符|不一致|对不上|缺失|缺少|没有|未|不见|无法对应|没能|无法体现|消失)/.test(text);
  }

  private async llmPatch(
    scenes: RepairableScene[],
    issues: VisualQaVerdict['issues'],
    ageGroup: string,
  ): Promise<ScenePatch[]> {
    const dsl = scenes.map((s, index) => ({
      index,
      title: s.title,
      narration: s.narration,
      onScreenText: s.onScreenText,
      setting: s.setting,
      props: s.props,
      performance: s.performance,
      interaction: s.interaction,
      track: s.track,
      template: s.animationTemplate?.id,
      templateReason: s.animationTemplate?.templateReason,
      beats: s.beats,
      sceneGraph: s.sceneGraph,
      figureLabels: (s.figure?.labels || []).map((l) => l.text),
      backgroundStyle: s.backgroundStyle,
      accentColor: s.accentColor,
      durationSec: s.durationSec,
    }));
    const prompt = [
      '以下教学视频分镜的视觉质检未达标。你的修复只能改分镜里"怎么说、怎么演"的文本参数。',
      '允许字段：narration（旁白）、venue（场地）、beats、backgroundStyle、accentColor。',
      '禁止改 sceneGraph 节点、figure 几何、props、performance、模板——这些是渲染事实，',
      '改了它们而不改渲染器只会让声明更假。',
      '',
      '## 旁白改写（仅针对质检指出"旁白说了画面没有的东西 / 旁白与动作或场景不符"的场景）',
      '- 只保留本幕演得出的内容：performance.actions 的动词、声明的 props、选中的模板。',
      '- 不得新增画面里没有的物件、角色或动作；不得写渲染器没有的关系——手拉手、拥抱、',
      '  张开手接住、喂、分享这类动作没有对应动词，写进旁白就是新一轮图文不符。',
      '- 演员表是事实：旁白只能点名 performance.actors 里已有的角色；只有第一个有骨架的',
      '  演员在演，其余人站着——不要给配角派动作，也不要写"一个人"却在画面里有好几个人。',
      '  一幕手里只有一个道具，"拿着/抱着"必须指向本幕承载的道具。',
      '- 场景的演员表和动作不能被旁白改写：不要用别的场景的内容来填这一幕。',
      '- 情绪用演得出的方式表达：并肩站、挥手、欢呼、坐下、说一句话。',
      '- 一幕只有一个对话气泡（最后一条 speak）：第二个说话人写进旁白做转述，',
      '  例如 小兔说："谢谢你"，不要让两个角色各说一句。',
      '- 所有 quote 引用的旁白原文片段必须逐字保留（道具数量/群像数量/编号轨道/模板理由）。',
      '- 保留这一幕的教学点，40-80 字、2-3 句。无关场景不要输出 narration。',
      '',
      '## 场地',
      `- 质检说"场景与旁白不符"且确实是地方不对时，在 venue 里填合法场地：${VENUE_LABEL}。`,
      '- 不写 venue=night：夜晚只由 setting.timeOfDay 表达，不要改 timeOfDay。',
      '- 如果场地本身应保留，就改旁白去适配它（例如把"草地上"改成"房间里"）。',
      '',
      '## 参数',
      'backgroundStyle 三选一：environment=有天空/地面的场景，neutral=带主题柔光的抽象底，plain=纯白。',
      '若该幕发生在公园、森林等具体地方，保持 environment；只有内容确实"不发生在任何地方"才用 plain。',
      'plain 会把背景整个抹掉，用它来"减少干扰"会让画面变空，属于错误修法。',
      '',
      '## 质检问题（blocker/major）',
      ...issues.map(
        (i) =>
          `- [${i.severity}] ${i.sceneId}: ${i.issue} | 修复建议: ${i.fixHint} (${i.fixTarget})`,
      ),
      '',
      '## 当前分镜 DSL',
      JSON.stringify(dsl),
      '',
      describeChoreographyGrammar(ageGroup),
      '',
      '输出严格 JSON：{"scenes":[{"index":0,"narration":"...","venue":"meadow","beats":[...],"backgroundStyle":"neutral","accentColor":"#RRGGBB"}]}',
      '只输出需要改的场景、只输出改动的字段；beats 必须覆盖该场景关系图的每个节点（focus 或 reveal）。',
    ].join('\n');

    try {
      // 走流式：这只改文本参数，输出不大，但它是 QA 不通过后的
      // 唯一补救轮。非流式一旦撞上 300s 就被整份丢弃，等于白白放行一个 52 分的片子。
      const raw = await this.llmClient.generateStreaming(prompt, undefined, {
        temperature: 0.2,
        maxTokens: 6000,
      });
      const parsed = extractJsonObject(raw) as { scenes?: unknown } | null;
      if (!parsed || !Array.isArray(parsed.scenes)) return [];
      const out: ScenePatch[] = [];
      for (const entry of parsed.scenes) {
        if (!entry || typeof entry !== 'object') continue;
        const e = entry as Record<string, unknown>;
        const index = Number(e.index);
        if (!Number.isInteger(index) || index < 0 || index >= scenes.length) continue;
        out.push({
          index,
          narration: typeof e.narration === 'string' ? e.narration : undefined,
          venue: typeof e.venue === 'string' ? e.venue : undefined,
          beats: e.beats,
          backgroundStyle: typeof e.backgroundStyle === 'string' ? e.backgroundStyle : undefined,
          accentColor: typeof e.accentColor === 'string' ? e.accentColor : undefined,
        });
      }
      return out;
    } catch (error: any) {
      // 修复调用失败不覆盖原片：保留原片进入终检，qaScore 照记
      this.logger.warn(`[ParamRepair] LLM patch failed: ${error?.message || error}`);
      return [];
    }
  }
}
