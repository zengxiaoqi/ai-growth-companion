/**
 * 舞台主体（stage subjects）：这一幕声明的命名主体，在画面上必须是"主体尺寸"。
 *
 * 为什么单独抽一层：
 *
 * 以前"没上台的演员"只有两个去处——有程序化骨架的进 `guests`（Puppet2D/3D 画
 * 全身，站到动作旁边），没骨架的一律进 `bystanders`，而 `bystanders` 在渲染端
 * 是一个 **右下角白色小药丸**（30px 图标 + 16px 名字）。于是一节讲海星的课，
 * 海星（有矢量图、有 emoji、AssetGen 也跑过）在成片里只能是右下角一个带"海星"
 * 二字的小图标：声明解析了、素材也解析了，最后被**呈现层**降级成了角落提示。
 *
 * 这不是某一种动物的特例，而是"没有骨架 ≠ 不是主体"这条判断缺失：
 * 海星、贝壳、水母、消防车、苹果……任何非四足骨架的命名主体都落在同一分支。
 * 所以这里按**通用规则**决定谁必须占据画面：
 *
 *   - 这一幕的表演者（puppet / 3D / 矢量舞台）→ 由各自的舞台按景别画；
 *   - 声明演员表里其余**有骨架**的 → `guests`，站到动作旁边；
 *   - 其余**画得出来**的（有素材、有字形、有明确占位）→ **舞台主体**，按主体尺寸
 *     摆在表演者左右两侧，带原名名牌；
 *   - 画不出来的人名（老师、小朋友这类没有形象的）→ 才退回角落名条。
 *
 * 这条规则只看"有没有可辨识形象"，不认识任何具体主题；新增主体只改素材。
 */

/** 画面尺寸。与 Remotion composition 一致，取景常量也和渲染层同一组数字 */
export const STAGE_CANVAS = { width: 1920, height: 1080 } as const;

/**
 * 主体图形最小占画面高度的比例。
 *
 * 0.28 是"主体"与"图标"的分界：低于它，观众读到的是装饰而不是被讲解的对象。
 * 渲染端按它算缩放，不按某个主题写死像素。
 */
export const STAGE_SUBJECT_MIN_HEIGHT_RATIO = 0.28;

/** 主体脚下那条线（与 character/stage-layout 的 STAGE.groundY 同值，避免主体悬空） */
export const STAGE_SUBJECT_GROUND_Y = 856;

/** 主体图形的设计框高度（渲染端 ActorFigure 的圆形头像框 320 + 名牌约 84） */
export const STAGE_SUBJECT_FIGURE_PX = 320;
export const STAGE_SUBJECT_NAME_PLATE_PX = 84;
export const STAGE_SUBJECT_BOX_PX = STAGE_SUBJECT_FIGURE_PX + STAGE_SUBJECT_NAME_PLATE_PX;

/**
 * 主体槽位：表演者在画面中部（各舞台都在 360~1500 之间），主体摆在两侧边缘，
 * 与主角并排而不是叠在他身上。第一个在右、第二个在左——与"说话时角色偏右、
 * 气泡挂左"的既有构图互补，不会把嘴边的气泡挤掉。
 */
export const STAGE_SUBJECT_SLOTS: ReadonlyArray<{
  position: 'right' | 'left';
  /** 槽位中心 x（画面坐标） */
  x: number;
}> = [
  { position: 'right', x: 1680 },
  { position: 'left', x: 240 },
];

/** 主体最多同时出现几个：超过两个就只留名条，避免把主角挤没 */
export const STAGE_SUBJECT_MAX = STAGE_SUBJECT_SLOTS.length;

export type StageCastMember = {
  id?: string;
  label: string;
  /** 已解析的素材（库命中 / AssetGen 生成 / 带原名的显式占位） */
  assetSrc?: string;
};

export type StageSubjectSlot = {
  position: 'right' | 'left';
  /** 槽位中心 x */
  x: number;
  /** 图形高度（像素）。**保证 >= STAGE_SUBJECT_MIN_HEIGHT_RATIO × 画面高度** */
  heightPx: number;
  /** 顶边 y（底边钉在 STAGE_SUBJECT_GROUND_Y） */
  top: number;
  /** 相对设计框的缩放 */
  scale: number;
};

export type StageSubjectPlacement = StageSubjectSlot & {
  id?: string;
  label: string;
  assetSrc?: string;
};

/**
 * 按序摆槽位。
 *
 * 缩放只允许放大：设计框 404px 已经是 37% 画面高，画面上再缩小就退回"图标"了。
 * 高度按"图形框（不含名牌）"计，名牌不虚报主体尺寸。
 */
export function stageSubjectLayout(count: number): StageSubjectSlot[] {
  const total = Math.max(0, Math.min(STAGE_SUBJECT_MAX, Math.floor(count) || 0));
  const minHeightPx = STAGE_SUBJECT_MIN_HEIGHT_RATIO * STAGE_CANVAS.height;
  const scale = Math.max(1, minHeightPx / STAGE_SUBJECT_FIGURE_PX);
  const heightPx = Math.round(STAGE_SUBJECT_FIGURE_PX * scale);
  return Array.from({ length: total }, (_, index) => {
    const slot = STAGE_SUBJECT_SLOTS[index];
    return {
      position: slot.position,
      x: slot.x,
      heightPx,
      scale,
      top: STAGE_SUBJECT_GROUND_Y - Math.round(STAGE_SUBJECT_BOX_PX * scale),
    };
  });
}

export type StageSubjectSplit = {
  /** 必须按主体尺寸上台的命名主体 */
  subjects: StageSubjectPlacement[];
  /** 只有名字、没有形象的主体：保留名条，不假装画得出来 */
  bystanders: StageCastMember[];
};

/**
 * 把"这一幕点名的角色"分成三类：已上台 / 主体 / 名条。
 *
 * @param cast       本幕主角（演出演员表 + 画面描述里点名的动物）
 * @param drawnIds   已经被某个舞台画出来的 actorId（表演者、双人副手）
 * @param guestIds   已经交给舞台当配角的 actorId（由舞台画全身，不能再叠一份主体）
 * @param depictable 有没有可辨识形象（素材 / 字形 / 明确占位）
 */
export function splitStageSubjects(params: {
  cast: StageCastMember[];
  drawnIds: string[];
  guestIds?: string[];
  depictable: (member: StageCastMember) => boolean;
}): StageSubjectSplit {
  const drawn = new Set(params.drawnIds.map((id) => String(id || '').toLowerCase()));
  const guests = new Set((params.guestIds || []).map((id) => String(id || '').toLowerCase()));
  const pending: StageCastMember[] = [];
  const bystanders: StageCastMember[] = [];
  for (const member of params.cast) {
    const id = String(member?.id || '').toLowerCase();
    const label = String(member?.label || '').trim();
    if (!label) continue;
    if (id && (drawn.has(id) || guests.has(id))) continue;
    if (!params.depictable(member)) {
      bystanders.push({ id: member.id, label, ...(member.assetSrc ? { assetSrc: member.assetSrc } : {}) });
      continue;
    }
    if (pending.some((item) => (item.id || item.label) === (member.id || label))) continue;
    pending.push({ id: member.id, label, ...(member.assetSrc ? { assetSrc: member.assetSrc } : {}) });
  }

  const placements = stageSubjectLayout(pending.length);
  const subjects = placements.map((placement, index) => ({
    ...placement,
    id: pending[index].id,
    label: pending[index].label,
    ...(pending[index].assetSrc ? { assetSrc: pending[index].assetSrc } : {}),
  }));
  // 超出槽位的主体退回名条：宁可小一点，也不能叠在主角身上看不清
  for (const member of pending.slice(STAGE_SUBJECT_MAX)) bystanders.push(member);
  return { subjects, bystanders };
}
