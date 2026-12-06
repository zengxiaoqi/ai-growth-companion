/**
 * 可画性判定：这一幕声明的主体，选择一个渲染结构后能不能真的画出来。
 *
 * 数据全部来自渲染端同步产物（`sync:three-stage`）：
 *  - `art-manifest`：内置道具的名字 → id；
 *  - `svg-item-labels`：story-scene 的 SVG 词表能画哪些物品；
 *  - 动物配置：角色/动物字形。
 *
 * 这里不维护任何主题词表，也不认识具体课程；新增素材只改渲染端数据，
 * 仲裁与预检自动变准。
 */

import { ANIMAL_EMOJI_MAP, ANIMAL_SUBJECTS } from '../animal-subjects.config';
import { builtinPropIdFor } from './stage-pure/art-manifest';
import { SVG_ITEM_LABELS } from './stage-pure/svg-item-labels';

export type ArtSubject = { id?: string; label?: string };

const ANIMAL_IDS = new Set(ANIMAL_SUBJECTS.map((subject) => subject.id));
const SVG_LABELS = SVG_ITEM_LABELS.filter(Boolean).sort((a, b) => b.length - a.length);

const textOf = (value: unknown): string => String(value ?? '').trim();

/** 名字对应的动物 id：先按 id，再按配置里的关键词（含中文单字） */
export function animalIdOf(value: unknown): string | null {
  const text = textOf(value).toLowerCase();
  if (!text) return null;
  if (ANIMAL_IDS.has(text) || ANIMAL_EMOJI_MAP[text]) return text;
  for (const subject of ANIMAL_SUBJECTS) {
    if (subject.keywords.some((keyword) => keyword && text.includes(keyword.toLowerCase()))) {
      return subject.id;
    }
  }
  return null;
}

/** 角色有没有可辨识形象（动物字形/矢量角色）。
 * 不拿通用 emoji 词表兜底：名字里恰好含「雨/鱼」这类单字时，
 * 词表会把「小雨」误判成能画成雨滴，而 story-scene 实际只会画带字灰圆。
 */
export function drawableCharacter(member: ArtSubject): boolean {
  return !!(animalIdOf(member.id) || animalIdOf(member.label));
}

/** 物品能不能被 SVG 词表或内置道具画出来 */
export function drawableItem(value: unknown): boolean {
  const text = textOf(value);
  if (!text) return false;
  if (builtinPropIdFor(text)) return true;
  if (animalIdOf(text)) return true;
  return SVG_LABELS.some((label) => text.includes(label));
}

export function undrawableCharacters(members: ArtSubject[] | undefined): ArtSubject[] {
  return (members || []).filter((member) => !drawableCharacter(member));
}

export function undrawableItems(labels: string[] | undefined): string[] {
  return (labels || []).filter((label) => textOf(label) && !drawableItem(label));
}
