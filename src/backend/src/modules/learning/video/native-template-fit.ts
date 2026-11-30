/**
 * 原生"知识模板"能不能用在本幕：引用核对 + 能力核对，两项都过才保留。
 *
 * 旧版用一张主题正则表（`TEMPLATE_TOPIC_PATTERNS`、`MATH_DOMAIN_TOPIC`、
 * `SOCIAL_DOMAIN_TOPIC`）判断"这节课讲的是不是这个"，等于让主题词表决定
 * 模板选择；旁白换了说法就误让位，词表外的新主题永远配不上。现在改成两个
 * 确定性检查：
 *
 *  1. 引用真实：`templateReason` 必须是本幕旁白的原文片段（去标点 ≥4 字）。
 *     它证明"模板引用的那句话真的存在"，不解释语义。
 *  2. 能力匹配：
 *     - 固定内容模板：引用里必须出现模板实际画在画面上的某个文字标签
 *       （`renderedLabels`，组件导出的同一个常量），否则无法确定性核对；
 *     - 参数化模板：引用里必须出现某个参数里的主体文字；
 *     - 本幕声明的契约语义必须被模板 `consumes` 覆盖。
 *
 * 不通过时**只让这一幕换渲染路径**，不让整个任务失败。`templateReason`
 * 缺失的灰度行为由 `TEMPLATE_REASON_REQUIRED` 决定：off（默认）保留模板并
 * 标记 `unverified`，on 则让位。
 *
 * 纯函数，无 Nest 依赖；能力与标签来自 `stage-pure/contract-capabilities.ts`，
 * 由 sync:three-stage 从渲染端同步，保证校验和实际渲染是同一份数据。
 */

import { capabilityOf, missingCapabilities } from './stage-pure/contract-capabilities';
import type { DeclaredSemantics } from './stage-pure/contract-capabilities';
import { stripPunctuation } from './scene-contract';

export type TemplateFitReason =
  | 'missing-reason'
  | 'unquoted'
  | 'label-mismatch'
  | 'semantics-unconsumed'
  | 'unknown-template';

export type TemplateFitResult =
  | { fit: true; reason?: undefined; unverified?: boolean; detail?: string }
  | { fit: false; reason: TemplateFitReason; detail: string; missing?: string[] };

export type TemplateFitInput = {
  templateReason?: string;
  narration?: string;
  params?: Record<string, any>;
  declaredSemantics?: DeclaredSemantics;
  /** 覆盖环境变量，便于单测 */
  requireReason?: boolean;
};

export function isTemplateReasonRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.TEMPLATE_REASON_REQUIRED || '').toLowerCase() === 'on';
}

const PARAM_META_KEYS = new Set([
  'id',
  'kind',
  'mode',
  'theme',
  'quote',
  'reason',
  'templateReason',
  'bgType',
  'mood',
  'layout',
  'style',
  'color',
  'accentColor',
  'bgColor',
]);

/** 参数里"主体文字"：字符串值、字符串数组、或对象里的 label/text/name */
export function subjectTextsOf(params: Record<string, any> | undefined): string[] {
  const out: string[] = [];
  const visit = (value: unknown, key: string, depth: number) => {
    // { subjects: [{ name }] } 的主体在深度 3，嵌套分组在深度 4；
    // 深度 2 的旧上限会把最常见的参数形状整段跳过，等于从不核对主体。
    if (depth > 4 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      const text = value.trim();
      if (!PARAM_META_KEYS.has(key) && text.length >= 2 && !/^[#\d.%+-]+$/.test(text)) out.push(text);
      return;
    }
    if (Array.isArray(value)) {
      value.slice(0, 12).forEach((item) => visit(item, key, depth + 1));
      return;
    }
    if (typeof value === 'object') {
      const record = value as Record<string, any>;
      for (const subKey of ['label', 'text', 'name', 'title']) {
        if (record[subKey] !== undefined) visit(record[subKey], key, depth + 1);
      }
      for (const [subKey, subValue] of Object.entries(record)) {
        if (['label', 'text', 'name', 'title'].includes(subKey)) continue;
        visit(subValue, subKey, depth + 1);
      }
    }
  };
  visit(params, '', 0);
  return [...new Set(out)];
}

/**
 * 判断一幕能否保留原生模板。
 *
 * `narration` 缺省时只做能力核对；需要内容核对时必须提供旁白。
 */
export function checkTemplateFit(templateId: string, input: TemplateFitInput): TemplateFitResult {
  const capability = capabilityOf(templateId);
  if (!capability) {
    return {
      fit: false,
      reason: 'unknown-template',
      detail: `${templateId} has no registered renderer capability`,
    };
  }

  const missing = missingCapabilities(capability, input.declaredSemantics);
  if (missing.length > 0) {
    return {
      fit: false,
      reason: 'semantics-unconsumed',
      detail: `${templateId} does not consume declared semantics: ${missing.join(', ')}`,
      missing,
    };
  }

  const reason = String(input.templateReason || '').trim();
  const requireReason = input.requireReason ?? isTemplateReasonRequired();
  if (!reason) {
    if (requireReason) {
      return {
        fit: false,
        reason: 'missing-reason',
        detail: `${templateId} needs templateReason (a narration fragment)`,
      };
    }
    return { fit: true, unverified: true, detail: 'templateReason absent; content check skipped' };
  }

  const narration = input.narration;
  if (narration !== undefined) {
    const said = stripPunctuation(narration);
    const quoted = stripPunctuation(reason);
    if (quoted.length < 4 || !said.includes(quoted)) {
      return {
        fit: false,
        reason: 'unquoted',
        detail: `templateReason "${reason}" is not a narration fragment (>=4 chars after punctuation strip)`,
      };
    }
  }

  const said = stripPunctuation(reason);
  if (capability.subjectSource === 'fixed') {
    const labels = capability.renderedLabels || [];
    if (labels.length === 0) {
      return {
        fit: false,
        reason: 'label-mismatch',
        detail: `${templateId} draws no text labels; cannot verify what it shows`,
      };
    }
    if (!labels.some((label) => said.includes(stripPunctuation(label)))) {
      return {
        fit: false,
        reason: 'label-mismatch',
        detail: `templateReason mentions none of ${templateId} labels: ${labels.join(' / ')}`,
      };
    }
    return { fit: true };
  }

  // 参数化模板：主体来自参数，引用里要出现至少一个主体文字
  const subjects = subjectTextsOf(input.params);
  if (subjects.length === 0) {
    return {
      fit: false,
      reason: 'label-mismatch',
      detail: `${templateId} has no subject text in params to verify`,
    };
  }
  if (!subjects.some((subject) => said.includes(stripPunctuation(subject)))) {
    return {
      fit: false,
      reason: 'label-mismatch',
      detail: `templateReason mentions none of ${templateId} param subjects`,
    };
  }
  return { fit: true };
}