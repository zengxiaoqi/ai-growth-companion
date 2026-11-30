import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { FONT_FAMILY } from "../../../theme/fonts";
import type { TeachingSlide } from "../../../data/topic-video";
import { ParallaxBackground } from "../../../stage/ParallaxBackground";
import { cameraAt } from "../../../stage/camera";
import { buildRevealFrames } from "../../../stage/reveal";
import { resolveTheme } from "../../../stage/themes";
import { applyTimeOfDay } from "../../../stage/time-of-day";
import { countLayout } from "../../../stage/count-layout";
import {
  normalizeActionParams,
  type ActionMode,
  type ActionParams,
  type ActionStep,
  type ActionSubject,
} from "../../../stage/action-params";

/**
 * 教学动作通用场景：9 个 action.* 模板共用一个组件，只有布局不同。
 *
 * 画面 = 2.5D 视差背景（5 层，随镜头以不同速度平移）+ 主体/卡片（弹入、待机浮动、
 * 地面投影）。字幕不在这里画：TopicVideo 的 SubtitleBar 与动态课程的 SubtitleTrack
 * 各自负责（后者按 TTS 词边界逐字点亮）。所有出现时刻来自 buildRevealFrames：
 * 有 TTS 词边界就对齐"讲到它的那句话"，没有就在时长内均匀铺开。
 *
 * 确定性：不使用 Math.random / Date.now；同一份 props 逐帧一致。
 */

type SceneProps = { data: TeachingSlide; width: number; height: number };

const EMOJI_FONT =
  '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif';

type Ctx = {
  W: number;
  H: number;
  frame: number;
  fps: number;
  duration: number;
  accent: string;
  ink: string;
  gy: number;
  params: ActionParams;
  reveals: number[];
};

/* ----------------------------- 基础积木 ----------------------------- */

const popScale = (frame: number, at: number, fps: number): number => {
  if (frame < at) return 0;
  return spring({ frame: frame - at, fps, config: { damping: 11, stiffness: 150, mass: 0.8 } });
};

const Glyph: React.FC<{ subject: { name: string; emoji: string }; size: number; accent: string }> = ({
  subject,
  size,
  accent,
}) =>
  subject.emoji ? (
    <span
      style={{
        fontSize: size,
        // emoji 字形比 font-size 高约 20%：固定盒高并垂直居中，下方标签才不会压住字形
        height: size * 1.2,
        lineHeight: `${size * 1.2}px`,
        fontFamily: EMOJI_FONT,
        display: "block",
        textAlign: "center",
      }}
    >
      {subject.emoji}
    </span>
  ) : (
    // 查不到 emoji：画首字徽章，保证画面上永远有"这个东西"而不是空白或问号
    <span
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: "50%",
        background: accent,
        color: "#FFFFFF",
        fontSize: size * 0.5,
        fontWeight: 900,
        fontFamily: FONT_FAMILY,
      }}
    >
      {subject.name.slice(0, 1)}
    </span>
  );



/** 弹入 + 待机浮动的定位容器。(x, y) 是容器中心，px。 */
const Pop: React.FC<{
  ctx: Ctx;
  at: number;
  x: number;
  y: number;
  bob?: number;
  seed?: number;
  children: React.ReactNode;
}> = ({ ctx, at, x, y, bob = 0, seed = 0, children }) => {
  const s = popScale(ctx.frame, at, ctx.fps);
  if (s <= 0.001) return null;
  const dy = bob ? Math.sin((ctx.frame + seed * 13) / 17) * bob : 0;
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y + dy,
        transform: `translate(-50%, -50%) scale(${s})`,
        transformOrigin: "center bottom",
      }}
    >
      {children}
    </div>
  );
};

const Shadow: React.FC<{ ctx: Ctx; at: number; x: number; y: number; w: number }> = ({
  ctx,
  at,
  x,
  y,
  w,
}) => {
  const s = Math.min(1, popScale(ctx.frame, at, ctx.fps));
  if (s <= 0.001) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        width: w * s,
        height: w * 0.16 * s,
        borderRadius: "50%",
        background: "rgba(30,40,60,0.18)",
        transform: "translate(-50%, -50%)",
      }}
    />
  );
};

const Chip: React.FC<{
  ctx: Ctx;
  text: string;
  size: number;
  color?: string;
  bg?: string;
  maxWidth?: number;
  weight?: number;
}> = ({ ctx, text, size, color, bg = "rgba(255,255,255,0.92)", maxWidth, weight = 800 }) => (
  <div
    style={{
      fontFamily: FONT_FAMILY,
      fontSize: size,
      fontWeight: weight,
      color: color ?? ctx.ink,
      background: bg,
      padding: `${size * 0.28}px ${size * 0.7}px`,
      borderRadius: size,
      boxShadow: "0 6px 18px rgba(40,60,90,0.16)",
      lineHeight: 1.25,
      textAlign: "center",
      maxWidth,
      whiteSpace: "pre-wrap",
    }}
  >
    {text}
  </div>
);

const Card: React.FC<{
  ctx: Ctx;
  w: number;
  h: number;
  active?: boolean;
  dim?: boolean;
  ring?: string;
  children: React.ReactNode;
}> = ({ ctx, w, h, active, dim, ring, children }) => (
  <div
    style={{
      width: w,
      height: h,
      borderRadius: ctx.H * 0.03,
      background: "rgba(255,255,255,0.95)",
      boxShadow: active ? "0 12px 32px rgba(40,60,90,0.28)" : "0 8px 22px rgba(40,60,90,0.16)",
      border: `${Math.max(3, ctx.H * 0.005)}px solid ${ring ?? (active ? ctx.accent : "rgba(255,255,255,0.0)")}`,
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: ctx.H * 0.012,
      opacity: dim ? 0.45 : 1,
      boxSizing: "border-box",
      padding: ctx.H * 0.012,
      overflow: "hidden",
    }}
  >
    {children}
  </div>
);

const CardText: React.FC<{ ctx: Ctx; text: string; size: number }> = ({ ctx, text, size }) => (
  <div
    style={{
      fontFamily: FONT_FAMILY,
      fontSize: size,
      fontWeight: 800,
      color: ctx.ink,
      textAlign: "center",
      lineHeight: 1.25,
      wordBreak: "break-all",
    }}
  >
    {text}
  </div>
);

const stepGlyph = (s: ActionStep): ActionSubject => ({ name: s.text, emoji: s.emoji });

/* ----------------------------- 九种布局 ----------------------------- */

const ShowLayout: React.FC<{ ctx: Ctx }> = ({ ctx }) => {
  const { W, H, params, reveals } = ctx;
  const main = params.subjects[0];
  const size = H * 0.4;
  const cy = ctx.gy - size * 0.5;
  const slots: Array<[number, number]> = [
    [0.2, 0.34],
    [0.8, 0.34],
    [0.16, 0.56],
    [0.84, 0.56],
  ];
  return (
    <>
      <Shadow ctx={ctx} at={reveals[0]} x={W / 2} y={ctx.gy} w={size * 0.9} />
      <Pop ctx={ctx} at={reveals[0]} x={W / 2} y={cy} bob={H * 0.008}>
        <Glyph subject={main} size={size} accent={ctx.accent} />
      </Pop>
      <svg width={W} height={H} style={{ position: "absolute", left: 0, top: 0 }}>
        {params.features.map((_, i) => {
          const at = reveals[i + 1];
          const p = interpolate(ctx.frame - at, [0, 14], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          });
          const [sx, sy] = slots[i % slots.length];
          return (
            <line
              key={i}
              x1={sx * W}
              y1={sy * H}
              x2={sx * W + (W / 2 - sx * W) * 0.82 * p}
              y2={sy * H + (cy - sy * H) * 0.82 * p}
              stroke={ctx.accent}
              strokeWidth={Math.max(3, H * 0.005)}
              strokeLinecap="round"
              strokeDasharray={`${H * 0.012} ${H * 0.012}`}
              opacity={p * 0.8}
            />
          );
        })}
      </svg>
      {params.features.map((f, i) => {
        const [sx, sy] = slots[i % slots.length];
        return (
          <Pop key={i} ctx={ctx} at={reveals[i + 1]} x={sx * W} y={sy * H} bob={H * 0.006} seed={i}>
            <Chip ctx={ctx} text={f} size={H * 0.045} maxWidth={W * 0.3} />
          </Pop>
        );
      })}
    </>
  );
};

const CompareLayout: React.FC<{ ctx: Ctx }> = ({ ctx }) => {
  const { W, H, params, reveals } = ctx;
  const [left, right] = params.subjects;
  const xs = [W * 0.27, W * 0.73];
  const base = H * 0.3;
  const cy = H * 0.4;
  const subs = [left, right];
  return (
    <>
      {subs.map((s, i) => {
        const size = base * params.sizes[i];
        return (
          <React.Fragment key={i}>
            <Shadow ctx={ctx} at={reveals[i]} x={xs[i]} y={cy + base * 0.55} w={size * 0.9} />
            <Pop ctx={ctx} at={reveals[i]} x={xs[i]} y={cy + (base - size) * 0.5} bob={H * 0.007} seed={i}>
              <Glyph subject={s} size={size} accent={ctx.accent} />
            </Pop>
            <Pop ctx={ctx} at={reveals[i] + 4} x={xs[i]} y={cy - base * 0.72}>
              <Chip ctx={ctx} text={s.name} size={H * 0.042} />
            </Pop>
          </React.Fragment>
        );
      })}
      <Pop ctx={ctx} at={reveals[1] + 8} x={W / 2} y={cy}>
        <div
          style={{
            width: H * 0.11,
            height: H * 0.11,
            borderRadius: "50%",
            background: ctx.accent,
            color: "#fff",
            fontFamily: FONT_FAMILY,
            fontWeight: 900,
            fontSize: H * 0.05,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            boxShadow: "0 8px 20px rgba(0,0,0,0.2)",
          }}
        >
          VS
        </div>
      </Pop>
      {params.rows.map((row, i) => {
        const y = H * 0.67 + i * H * 0.085;
        const at = reveals[2 + i] ?? reveals[reveals.length - 1];
        return (
          <React.Fragment key={i}>
            <Pop ctx={ctx} at={at} x={xs[0]} y={y}>
              <Chip ctx={ctx} text={row.left} size={H * 0.04} maxWidth={W * 0.34} />
            </Pop>
            <Pop ctx={ctx} at={at} x={W / 2} y={y}>
              <Chip
                ctx={ctx}
                text={row.label || "比一比"}
                size={H * 0.032}
                color="#FFFFFF"
                bg={ctx.accent}
              />
            </Pop>
            <Pop ctx={ctx} at={at} x={xs[1]} y={y}>
              <Chip ctx={ctx} text={row.right} size={H * 0.04} maxWidth={W * 0.34} />
            </Pop>
          </React.Fragment>
        );
      })}
    </>
  );
};

const CountLayout: React.FC<{ ctx: Ctx }> = ({ ctx }) => {
  const { W, H, params, reveals } = ctx;
  const n = params.count;
  const subject = params.subjects[0];
  const layout = countLayout(n);
  // 可用区域：屏幕坐标由这里投影，槽位本身只描述"第几个在格子的哪里"
  const area = { x: W * 0.1, y: H * 0.3, w: W * 0.8, h: H * 0.44 };
  const cell = Math.min(area.w / layout.cols, area.h / layout.rows);
  const size = Math.min(H * 0.2, cell * 0.78);
  const shown = reveals.filter((r) => ctx.frame >= r).length;
  const lastAt = reveals[reveals.length - 1] ?? 0;
  const done = ctx.frame >= lastAt + 18;
  const unit = params.unit || "个";
  return (
    <>
      {Array.from({ length: n }, (_, i) => {
        const slot = layout.slots[i];
        const x = area.x + slot.x * area.w;
        const y = area.y + slot.y * area.h;
        return (
          <React.Fragment key={i}>
            <Shadow ctx={ctx} at={reveals[i]} x={x} y={y + size * 0.52} w={size * 0.8} />
            <Pop ctx={ctx} at={reveals[i]} x={x} y={y} bob={H * 0.005} seed={i}>
              <Glyph subject={subject} size={size} accent={ctx.accent} />
            </Pop>
          </React.Fragment>
        );
      })}
      <div
        style={{
          position: "absolute",
          right: W * 0.06,
          top: H * 0.12,
          width: H * 0.17,
          height: H * 0.17,
          borderRadius: "50%",
          background: ctx.accent,
          color: "#FFFFFF",
          fontFamily: FONT_FAMILY,
          fontWeight: 900,
          fontSize: H * 0.1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          boxShadow: "0 10px 26px rgba(0,0,0,0.22)",
          transform: `scale(${1 + (done ? 0.08 : 0) * Math.sin(ctx.frame / 5)})`,
        }}
      >
        {shown}
      </div>
      {done && (
        <Pop ctx={ctx} at={lastAt + 18} x={W / 2} y={H * 0.8}>
          <Chip
            ctx={ctx}
            text={`一共 ${n} ${unit}${subject.name}`}
            size={H * 0.055}
            color="#FFFFFF"
            bg={ctx.accent}
          />
        </Pop>
      )}
    </>
  );
};

const ClassifyLayout: React.FC<{ ctx: Ctx }> = ({ ctx }) => {
  const { W, H, params, reveals, frame } = ctx;
  const binX = [W * 0.27, W * 0.73];
  const binW = W * 0.4;
  const binH = H * 0.3;
  const binY = H * 0.66;
  // 交错展示：先 A 组第 1 个、B 组第 1 个……孩子看到的是"一个一个分过去"
  const maxLen = Math.max(...params.groups.map((g) => g.items.length));
  const order: Array<{ g: number; s: number; item: ActionSubject }> = [];
  for (let s = 0; s < maxLen; s += 1) {
    params.groups.forEach((g, gi) => {
      if (g.items[s]) order.push({ g: gi, s, item: g.items[s] });
    });
  }
  const total = order.length;
  const itemReveals = buildRevealFrames(total, ctx.duration, undefined, { tail: 90 });
  const size = H * 0.13;
  return (
    <>
      {params.groups.map((g, gi) => (
        <React.Fragment key={gi}>
          <div
            style={{
              position: "absolute",
              left: binX[gi] - binW / 2,
              top: binY - binH / 2,
              width: binW,
              height: binH,
              borderRadius: H * 0.035,
              background: gi === 0 ? "rgba(255,214,102,0.85)" : "rgba(130,200,255,0.85)",
              border: `${Math.max(4, H * 0.006)}px dashed rgba(255,255,255,0.95)`,
              boxShadow: "0 10px 26px rgba(40,60,90,0.18)",
              boxSizing: "border-box",
            }}
          />
          <Pop ctx={ctx} at={4} x={binX[gi]} y={binY - binH / 2 - H * 0.002}>
            <Chip ctx={ctx} text={g.label} size={H * 0.05} color="#FFFFFF" bg={ctx.accent} />
          </Pop>
        </React.Fragment>
      ))}
      {order.map((o, i) => {
        const at = itemReveals[i];
        const stageX = W / 2 + (i - (total - 1) / 2) * (W * 0.7 / Math.max(1, total));
        const stageY = H * 0.26;
        const flyAt = itemReveals[i] + 34;
        const t = interpolate(frame, [flyAt, flyAt + 24], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        const e = t * t * (3 - 2 * t);
        const slotX = binX[o.g] + (o.s - (params.groups[o.g].items.length - 1) / 2) * (size * 1.25);
        const slotY = binY + H * 0.01;
        const x = stageX + (slotX - stageX) * e;
        const y = stageY + (slotY - stageY) * e - Math.sin(e * Math.PI) * H * 0.08;
        return (
          <Pop key={i} ctx={ctx} at={at} x={x} y={y} bob={t < 1 ? H * 0.006 : 0} seed={i}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
              <Glyph subject={o.item} size={size} accent={ctx.accent} />
              <CardText ctx={ctx} text={o.item.name} size={H * 0.032} />
            </div>
          </Pop>
        );
      })}
    </>
  );
};

const StepsLayout: React.FC<{ ctx: Ctx }> = ({ ctx }) => {
  const { W, H, params, reveals, frame } = ctx;
  const n = params.steps.length;
  const gap = W * 0.025;
  const cardW = Math.min(W * 0.2, (W * 0.88 - gap * (n - 1)) / n);
  const cardH = H * 0.4;
  const activeIdx = reveals.filter((r) => frame >= r).length - 1;
  return (
    <>
      {params.steps.map((s, i) => {
        const x = W / 2 + (i - (n - 1) / 2) * (cardW + gap);
        const y = H * 0.5;
        const active = i === activeIdx;
        return (
          <React.Fragment key={i}>
            <Pop ctx={ctx} at={reveals[i]} x={x} y={y} bob={active ? H * 0.006 : 0} seed={i}>
              <div style={{ transform: `scale(${active ? 1.06 : 1})` }}>
                <Card ctx={ctx} w={cardW} h={cardH} active={active}>
                  <div
                    style={{
                      width: H * 0.06,
                      height: H * 0.06,
                      borderRadius: "50%",
                      background: ctx.accent,
                      color: "#fff",
                      fontFamily: FONT_FAMILY,
                      fontWeight: 900,
                      fontSize: H * 0.036,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {i + 1}
                  </div>
                  {s.emoji ? (
                    <Glyph subject={stepGlyph(s)} size={Math.min(cardW * 0.5, H * 0.12)} accent={ctx.accent} />
                  ) : null}
                  <CardText ctx={ctx} text={s.text} size={Math.min(H * 0.036, cardW * 0.17)} />
                </Card>
              </div>
            </Pop>
            {i < n - 1 && (
              <Pop ctx={ctx} at={reveals[i + 1]} x={x + (cardW + gap) / 2} y={y}>
                <div style={{ fontSize: H * 0.05, color: ctx.accent, fontFamily: FONT_FAMILY, fontWeight: 900 }}>
                  ➜
                </div>
              </Pop>
            )}
          </React.Fragment>
        );
      })}
    </>
  );
};

/**
 * 编号轨道：格子按顺序揭示，runner 沿 path 逐格移动，highlight 格全程强调。
 * cells 的文字与顺序都来自契约；这里不猜"这是第几个"。
 */
const TrackLayout: React.FC<{ ctx: Ctx }> = ({ ctx }) => {
  const { W, H, params, reveals, frame } = ctx;
  const track = params.track;
  if (!track) return null;
  const n = track.cells.length;
  const order = track.path && track.path.length ? track.path : Array.from({ length: n }, (_, i) => i);
  const highlight = new Set(track.highlight || []);
  const left = W * 0.1;
  const right = W * 0.9;
  const y = H * 0.62;
  const stepX = n > 1 ? (right - left) / (n - 1) : 0;
  const xOf = (cellIndex: number) => left + cellIndex * stepX;
  const revealOf = (cellIndex: number) => {
    const pos = order.indexOf(cellIndex);
    return reveals[Math.min(reveals.length - 1, Math.max(0, pos))] ?? 0;
  };
  const activeStep = Math.min(order.length - 1, Math.max(0, reveals.filter((r) => frame >= r).length - 1));
  const activeCell = order[activeStep];
  const prevCell = order[Math.max(0, activeStep - 1)];
  const moveAt = reveals[activeStep] ?? 0;
  const moveP = interpolate(frame, [moveAt, moveAt + 14], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const runnerX = xOf(prevCell) + (xOf(activeCell) - xOf(prevCell)) * moveP;
  const runner = params.subjects[0];
  const labelSize = Math.min(H * 0.036, Math.max(H * 0.02, stepX * 0.26));
  return (
    <>
      <svg width={W} height={H} style={{ position: "absolute", left: 0, top: 0 }}>
        <polyline
          points={order.map((cellIndex) => `${xOf(cellIndex)},${y}`).join(" ")}
          fill="none"
          stroke={ctx.accent}
          strokeWidth={Math.max(6, H * 0.01)}
          strokeLinecap="round"
          strokeDasharray={`${H * 0.02} ${H * 0.018}`}
          opacity={0.55}
        />
      </svg>
      {track.cells.map((cell, i) => {
        const at = revealOf(i);
        const active = i === activeCell && frame >= at;
        const ring = highlight.has(i) || active;
        return (
          <Pop key={i} ctx={ctx} at={at} x={xOf(i)} y={y} bob={active ? H * 0.005 : 0} seed={i}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: H * 0.008 }}>
              <div
                style={{
                  width: H * 0.09,
                  height: H * 0.09,
                  borderRadius: "50%",
                  background: active ? ctx.accent : "rgba(255,255,255,0.95)",
                  border: `${Math.max(4, H * 0.006)}px solid ${ring ? ctx.accent : "rgba(255,255,255,0)"}`,
                  color: active ? "#FFFFFF" : ctx.ink,
                  fontFamily: FONT_FAMILY,
                  fontWeight: 900,
                  fontSize: H * 0.05,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  boxShadow: "0 8px 20px rgba(40,60,90,0.18)",
                }}
              >
                {i + 1}
              </div>
              <Chip
                ctx={ctx}
                text={cell}
                size={labelSize}
                maxWidth={stepX ? stepX * 0.92 : W * 0.6}
                bg={active ? "rgba(255,255,255,0.98)" : "rgba(255,255,255,0.9)"}
              />
            </div>
          </Pop>
        );
      })}
      <div
        style={{
          position: "absolute",
          left: runnerX,
          top: y - H * 0.145,
          transform: "translate(-50%, -50%)",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
          {runner ? (
            <Glyph subject={runner} size={H * 0.1} accent={ctx.accent} />
          ) : (
            <div
              style={{
                width: H * 0.05,
                height: H * 0.05,
                borderRadius: "50%",
                background: ctx.accent,
                boxShadow: "0 6px 16px rgba(0,0,0,0.2)",
              }}
            />
          )}
          <div style={{ fontSize: H * 0.045, color: ctx.accent, fontWeight: 900, fontFamily: FONT_FAMILY }}>▼</div>
        </div>
      </div>
    </>
  );
};

const CauseEffectLayout: React.FC<{ ctx: Ctx }> = ({ ctx }) => {
  const { W, H, params, reveals, frame } = ctx;
  const cardW = W * 0.3;
  const cardH = H * 0.46;
  const pairs: Array<{ step: ActionStep; tag: string; x: number; at: number }> = [
    { step: params.cause, tag: "因为", x: W * 0.25, at: reveals[0] },
    { step: params.effect, tag: "所以", x: W * 0.75, at: reveals[1] },
  ];
  const arrowP = interpolate(frame - reveals[0], [10, reveals[1] - reveals[0] + 6], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return (
    <>
      {pairs.map((p, i) => (
        <React.Fragment key={i}>
          <Shadow ctx={ctx} at={p.at} x={p.x} y={H * 0.5 + cardH * 0.56} w={cardW * 0.8} />
          <Pop ctx={ctx} at={p.at} x={p.x} y={H * 0.5} bob={H * 0.006} seed={i}>
            <Card ctx={ctx} w={cardW} h={cardH} active={i === 1 && frame >= p.at}>
              <Chip ctx={ctx} text={p.tag} size={H * 0.034} color="#fff" bg={ctx.accent} />
              {p.step.emoji ? (
                <Glyph subject={stepGlyph(p.step)} size={H * 0.16} accent={ctx.accent} />
              ) : null}
              <CardText ctx={ctx} text={p.step.text} size={H * 0.042} />
            </Card>
          </Pop>
        </React.Fragment>
      ))}
      <div
        style={{
          position: "absolute",
          left: W * 0.25 + cardW / 2 + W * 0.02,
          top: H * 0.5,
          width: W * 0.5 - cardW - W * 0.04,
          transform: "translateY(-50%)",
          display: "flex",
          justifyContent: "space-around",
          opacity: arrowP,
        }}
      >
        {[0, 1, 2].map((k) => (
          <span
            key={k}
            style={{
              fontSize: H * 0.09,
              fontWeight: 900,
              color: ctx.accent,
              fontFamily: FONT_FAMILY,
              opacity: 0.35 + 0.65 * Math.max(0, Math.sin(frame / 6 - k * 0.9)),
            }}
          >
            ›
          </span>
        ))}
      </div>
    </>
  );
};

const ChangeLayout: React.FC<{ ctx: Ctx }> = ({ ctx }) => {
  const { W, H, params, reveals, frame } = ctx;
  const n = params.stages.length;
  const active = Math.max(0, reveals.filter((r) => frame >= r).length - 1);
  const big = H * 0.34;
  const thumbGap = W * 0.17;
  return (
    <>
      {params.stages.map((s, i) => {
        // 当前阶段放大淡入，前一阶段缩小淡出：这就是"变化"本身
        const t = interpolate(frame - reveals[i], [0, 16], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        const isActive = i === active;
        const opacity = isActive ? t : i === active - 1 ? 1 - t : 0;
        if (opacity <= 0.01) return null;
        const scale = isActive ? 0.7 + 0.3 * t : 1 - 0.25 * t;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: W / 2,
              top: H * 0.42,
              transform: `translate(-50%, -50%) scale(${scale})`,
              opacity,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: H * 0.014,
            }}
          >
            <Glyph subject={stepGlyph(s)} size={big} accent={ctx.accent} />
            <Chip ctx={ctx} text={s.text} size={H * 0.05} color="#fff" bg={ctx.accent} />
          </div>
        );
      })}
      {params.stages.map((s, i) => {
        const x = W / 2 + (i - (n - 1) / 2) * thumbGap;
        const y = H * 0.77;
        const reached = frame >= reveals[i];
        return (
          <React.Fragment key={i}>
            <Pop ctx={ctx} at={6 + i * 4} x={x} y={y}>
              <div
                style={{
                  width: H * 0.11,
                  height: H * 0.11,
                  borderRadius: "50%",
                  background: "rgba(255,255,255,0.92)",
                  border: `${H * 0.006}px solid ${i === active ? ctx.accent : "rgba(255,255,255,0)"}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  opacity: reached ? 1 : 0.5,
                  boxShadow: "0 6px 16px rgba(40,60,90,0.18)",
                }}
              >
                <Glyph subject={stepGlyph(s)} size={H * 0.07} accent={ctx.accent} />
              </div>
            </Pop>
            {i < n - 1 && (
              <Pop ctx={ctx} at={6 + i * 4} x={x + thumbGap / 2} y={y}>
                <div style={{ fontSize: H * 0.04, color: ctx.accent, fontWeight: 900, fontFamily: FONT_FAMILY }}>
                  ➜
                </div>
              </Pop>
            )}
          </React.Fragment>
        );
      })}
    </>
  );
};

const QuizLayout: React.FC<{ ctx: Ctx }> = ({ ctx }) => {
  const { W, H, params, reveals, frame, duration } = ctx;
  const n = params.options.length;
  const answerAt = Math.round(duration * 0.68);
  const answered = frame >= answerAt;
  const cardW = Math.min(W * 0.25, (W * 0.86) / n);
  const cardH = H * 0.36;
  const gap = W * 0.03;
  return (
    <>
      <Pop ctx={ctx} at={4} x={W / 2} y={H * 0.24}>
        <Chip
          ctx={ctx}
          text={params.question}
          size={H * 0.056}
          maxWidth={W * 0.82}
          bg="rgba(255,255,255,0.96)"
        />
      </Pop>
      {params.options.map((o, i) => {
        const x = W / 2 + (i - (n - 1) / 2) * (cardW + gap);
        const correct = i === params.answerIndex;
        const dim = answered && !correct;
        const pop = answered && correct ? 1 + 0.05 * Math.sin((frame - answerAt) / 4) : 1;
        return (
          <Pop key={i} ctx={ctx} at={reveals[i]} x={x} y={H * 0.56} bob={answered ? 0 : H * 0.005} seed={i}>
            <div style={{ transform: `scale(${pop})` }}>
              <Card
                ctx={ctx}
                w={cardW}
                h={cardH}
                dim={dim}
                ring={answered && correct ? "#34C759" : undefined}
              >
                {o.emoji ? <Glyph subject={stepGlyph(o)} size={H * 0.13} accent={ctx.accent} /> : null}
                <CardText ctx={ctx} text={o.text} size={H * 0.042} />
              </Card>
              {answered && correct && (
                <div
                  style={{
                    position: "absolute",
                    right: -H * 0.015,
                    top: -H * 0.02,
                    width: H * 0.08,
                    height: H * 0.08,
                    borderRadius: "50%",
                    background: "#34C759",
                    color: "#fff",
                    fontSize: H * 0.05,
                    fontWeight: 900,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontFamily: FONT_FAMILY,
                  }}
                >
                  ✓
                </div>
              )}
            </div>
          </Pop>
        );
      })}
      {!answered && (
        <Pop ctx={ctx} at={reveals[n - 1] + 6} x={W * 0.5} y={H * 0.83}>
          <Chip ctx={ctx} text={"想一想 🤔"} size={H * 0.04} color={ctx.ink} />
        </Pop>
      )}
    </>
  );
};

const RecapLayout: React.FC<{ ctx: Ctx }> = ({ ctx }) => {
  const { W, H, params, reveals, frame } = ctx;
  const subject = params.subjects[0];
  const lastAt = reveals[reveals.length - 1] ?? 0;
  const cheer = frame > lastAt + 10;
  const hop = cheer ? Math.abs(Math.sin(frame / 7)) * H * 0.04 : 0;
  const tilt = cheer ? Math.sin(frame / 8) * 6 : 0;
  const rowW = W * 0.58;
  return (
    <>
      {params.points.map((p, i) => {
        const y = H * 0.3 + i * H * 0.14;
        return (
          <Pop key={i} ctx={ctx} at={reveals[i]} x={W * 0.38} y={y}>
            <div
              style={{
                width: rowW,
                display: "flex",
                alignItems: "center",
                gap: H * 0.025,
                background: "rgba(255,255,255,0.94)",
                borderRadius: H * 0.05,
                padding: `${H * 0.018}px ${H * 0.03}px`,
                boxShadow: "0 8px 22px rgba(40,60,90,0.16)",
                boxSizing: "border-box",
              }}
            >
              <div
                style={{
                  flex: "none",
                  width: H * 0.07,
                  height: H * 0.07,
                  borderRadius: "50%",
                  background: "#34C759",
                  color: "#fff",
                  fontWeight: 900,
                  fontSize: H * 0.045,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontFamily: FONT_FAMILY,
                }}
              >
                ✓
              </div>
              <CardText ctx={ctx} text={p} size={H * 0.046} />
            </div>
          </Pop>
        );
      })}
      {subject && (
        <>
          {params.subjects.length > 1 ? (
            // 多个主体（来自分镜的 sceneGraph 等）：2 列排开，依次弹入，一起欢呼
            params.subjects.slice(0, 4).map((s, i) => {
              const col = i % 2;
              const row = Math.floor(i / 2);
              const x = W * (0.79 + col * 0.12);
              const y = ctx.gy - H * (0.4 - row * 0.24);
              const at = reveals[Math.min(i, reveals.length - 1)];
              return (
                <React.Fragment key={i}>
                  <Shadow ctx={ctx} at={at} x={x} y={y + H * 0.09} w={H * 0.16} />
                  <Pop ctx={ctx} at={at} x={x} y={y - (cheer ? hop * (i % 2 ? 0.7 : 1) : 0)}>
                    <div style={{ transform: `rotate(${cheer ? tilt * (i % 2 ? -1 : 1) : 0}deg)` }}>
                      <Glyph subject={s} size={H * 0.16} accent={ctx.accent} />
                    </div>
                  </Pop>
                </React.Fragment>
              );
            })
          ) : (
            <>
              <Shadow ctx={ctx} at={reveals[0]} x={W * 0.84} y={ctx.gy} w={H * 0.3} />
              <Pop ctx={ctx} at={reveals[0]} x={W * 0.84} y={ctx.gy - H * 0.18 - hop}>
                <div style={{ transform: `rotate(${tilt}deg)` }}>
                  <Glyph subject={subject} size={H * 0.34} accent={ctx.accent} />
                </div>
              </Pop>
            </>
          )}
          {cheer &&
            [0, 1, 2, 3, 4].map((k) => {
              const a = (k / 5) * Math.PI * 2 + frame / 40;
              return (
                <span
                  key={k}
                  style={{
                    position: "absolute",
                    left: W * 0.84 + Math.cos(a) * H * 0.26,
                    top: ctx.gy - H * 0.3 + Math.sin(a) * H * 0.2,
                    fontSize: H * 0.045,
                    fontFamily: EMOJI_FONT,
                    opacity: 0.5 + 0.5 * Math.sin(frame / 5 + k),
                  }}
                >
                  ✨
                </span>
              );
            })}
        </>
      )}
    </>
  );
};

/* ----------------------------- 主角条 ----------------------------- */

/**
 * 旁白里的角色不在本幕主体里时（steps 的动作、classify 的物品…），
 * 把他们画在左侧一列。布局整体右移缩小让出位置，所以不和九种布局冲突。
 */
const CAST_SHIFT = 0.07;
const CAST_SCALE = 0.84;

const CastColumn: React.FC<{ ctx: Ctx; cast: ActionSubject[] }> = ({ ctx, cast }) => {
  const { W, H } = ctx;
  const members = cast.slice(0, 3);
  const size = H * (members.length > 2 ? 0.13 : 0.16);
  const gap = size * 1.45;
  const x = W * 0.085;
  const bottom = ctx.gy;
  return (
    <>
      {members.map((member, i) => {
        const y = bottom - (members.length - 1 - i) * gap - size * 0.55;
        const at = 4 + i * 6;
        return (
          <React.Fragment key={i}>
            <Shadow ctx={ctx} at={at} x={x} y={y + size * 0.6} w={size * 0.8} />
            <Pop ctx={ctx} at={at} x={x} y={y} bob={H * 0.006} seed={i + 7}>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
                <Glyph subject={member} size={size} accent={ctx.accent} />
                <Chip ctx={ctx} text={member.name} size={H * 0.026} />
              </div>
            </Pop>
          </React.Fragment>
        );
      })}
    </>
  );
};

/* ----------------------------- 入口 ----------------------------- */

/** 每个动作需要多少个"揭示点"（决定 buildRevealFrames 的 n） */
const revealCount = (mode: ActionMode, p: ActionParams): number => {
  switch (mode) {
    case "show":
      return 1 + p.features.length;
    case "compare":
      return 2 + p.rows.length;
    case "count":
      return p.count;
    case "classify":
      return p.groups.reduce((sum, g) => sum + g.items.length, 0);
    case "steps":
      return p.steps.length;
    case "cause-effect":
      return 2;
    case "change":
      return p.stages.length;
    case "quiz":
      return p.options.length;
    case "recap":
      return p.points.length;
    case "track":
      return p.track?.cells.length ?? 1;
    default:
      return 1;
  }
};

export const ActionScene: React.FC<SceneProps & { mode: ActionMode }> = ({ data, width, height, mode }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const duration = Math.max(30, data.durationFrames || durationInFrames);
  const rawParams = data.animationTemplate?.params;
  // 契约里的 track 与模板 params 是同一份声明的两种落点（见后端 rawTrackOf）；
  // 模板只写了 cells 而契约在场景顶层时，这里补齐，避免"声明了但没画"。
  const paramsInput =
    data.contract?.track && !(rawParams as Record<string, any> | undefined)?.track
      ? { ...(rawParams || {}), track: data.contract.track }
      : rawParams;
  const { params } = normalizeActionParams(mode, paramsInput, { title: data.title });
  const theme = applyTimeOfDay(resolveTheme(params.theme), data.contract?.setting?.timeOfDay);
  const camera = cameraAt(params.camera, frame, duration);
  const accent = data.accentColor || "#FF8A3D";
  const reveals = buildRevealFrames(revealCount(mode, params), duration, data.subtitlePages);
  const ctx: Ctx = {
    W: width,
    H: height,
    frame,
    fps,
    duration,
    accent,
    ink: theme.ink,
    gy: height * (theme.horizon + (1 - theme.horizon) * 0.5),
    params,
    reveals,
  };
  const bgScale = 1 + (camera.scale - 1) * 0.6;
  const titleIn = interpolate(frame, [0, 14], [0, 1], { extrapolateRight: "clamp" });

  const Layout = {
    show: ShowLayout,
    compare: CompareLayout,
    count: CountLayout,
    classify: ClassifyLayout,
    steps: StepsLayout,
    "cause-effect": CauseEffectLayout,
    change: ChangeLayout,
    quiz: QuizLayout,
    recap: RecapLayout,
    track: TrackLayout,
  }[mode];

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY, overflow: "hidden", background: theme.sky.top }}>
      <AbsoluteFill style={{ transform: `scale(${bgScale})`, transformOrigin: "50% 62%" }}>
        <ParallaxBackground themeId={params.theme} theme={theme} camera={camera} />
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          transform: `translate(${-camera.panX * width}px, ${-camera.panY * height * 0.4}px) scale(${camera.scale})`,
          transformOrigin: "50% 62%",
        }}
      >
        {params.cast.length > 0 ? (
          <>
            <AbsoluteFill
              style={{
                transform: `translateX(${width * CAST_SHIFT}px) scale(${CAST_SCALE})`,
                transformOrigin: "60% 55%",
              }}
            >
              <Layout ctx={ctx} />
            </AbsoluteFill>
            <CastColumn ctx={ctx} cast={params.cast} />
          </>
        ) : (
          <Layout ctx={ctx} />
        )}
      </AbsoluteFill>
      {data.title ? (
        <div
          style={{
            position: "absolute",
            top: height * 0.04,
            left: "50%",
            transform: `translate(-50%, ${(1 - titleIn) * -30}px)`,
            opacity: titleIn,
          }}
        >
          <Chip
            ctx={ctx}
            text={data.title.slice(0, 16)}
            size={height * 0.052}
            color="#FFFFFF"
            bg={accent}
            weight={900}
          />
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

export const makeActionScene = (mode: ActionMode): React.FC<SceneProps> => {
  const Scene: React.FC<SceneProps> = (props) => <ActionScene {...props} mode={mode} />;
  Scene.displayName = `ActionScene(${mode})`;
  return Scene;
};
