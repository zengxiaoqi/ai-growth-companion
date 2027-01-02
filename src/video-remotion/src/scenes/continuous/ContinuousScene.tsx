import React from "react";
import {
  AbsoluteFill,
  Img,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { FONT_FAMILY } from "../../theme/fonts";
import { FloatingSubtitle } from "../../components/FloatingSubtitle";
import { SlideScene } from "../SlideScene";
import type { TeachingSlide } from "../../data/topic-video";
import {
  cameraAtShot,
  resolveEnvironmentKind,
  seededUnit,
  shotAtFrame,
  splitShots,
  type EnvironmentKind,
} from "./shot-plan";
import {
  SUBJECT_ANCHORS,
  eruptionParticlesAt,
  isMorphScene,
  morphStageAt,
  resolveSubjectMotionKind,
  subjectPoseAt,
  type SubjectMotionKind,
} from "./subject-motion";

/**
 * 连续镜头场景（阶段一）。
 *
 * 一段旁白 = 多个 2–4 秒镜头硬切（见 shot-plan.ts），写实/生成底图全屏
 * cover 并按机位连续运镜；环境层持续运动（水下气泡/光柱/焦散，陆地
 * 粒子/花瓣/视差前景）；主体素材按景别定尺寸并真实位移推进。
 * 无标题胶囊、无卡片容器、无字幕条——字幕是左下浮动小字。
 *
 * 回退规则（不破坏专用模板语义）：
 * - 无 backgroundAssetSrc → 现有 SlideScene；
 * - 结构化教学模板（白板/概念卡/计数/流程等，画面本身承载信息）→ SlideScene；
 * - 只有场景类（无模板 / story-scene / action.show）+ 有底图才走连续镜头。
 * 主体是独立抠图素材层（characterAssets/items.assetSrc），按通用运动
 * 原语真动（subject-motion.ts：飞行/游动/爬行/跳跃/形态变化/喷发，
 * 位移+本体变形）；无主体素材时退回底图+镜头+环境层，不放占位图。
 */

const CONTINUOUS_ELIGIBLE_TEMPLATES = new Set([
  "language.story-scene",
  "action.show",
]);

export function isContinuousEligible(data: TeachingSlide): boolean {
  if (!data.backgroundAssetSrc) return false;
  const templateId = data.animationTemplate?.id;
  return !templateId || CONTINUOUS_ELIGIBLE_TEMPLATES.has(templateId);
}

const resolveSrc = (src: string) =>
  src.startsWith("data:") || src.startsWith("http") ? src : staticFile(src);

/* ── 环境动态层 ─────────────────────────────────────────────── */

const UnderwaterLayer: React.FC<{ t: number; seed: number; width: number; height: number }> = ({
  t, seed, width, height,
}) => (
  <>
    {/* 光柱：斜射光带缓慢漂移 */}
    {[0, 1, 2, 3, 4].map((i) => {
      const baseX = seededUnit(seed + i * 17) * 0.9;
      const drift = Math.sin(t * 0.22 + i * 1.7) * 0.045;
      return (
        <div
          key={`ray-${i}`}
          style={{
            position: "absolute",
            top: "-18%",
            left: `${(baseX + drift) * 100}%`,
            width: `${7 + seededUnit(seed + i * 31) * 8}%`,
            height: "135%",
            transform: "rotate(16deg)",
            background:
              "linear-gradient(to bottom, rgba(190,235,255,0.34), rgba(190,235,255,0.05) 70%, transparent)",
            filter: "blur(14px)",
            mixBlendMode: "screen",
            pointerEvents: "none",
          }}
        />
      );
    })}
    {/* 焦散光斑：漂移 + 呼吸 */}
    {[0, 1, 2, 3, 4, 5, 6].map((i) => {
      const cx = seededUnit(seed + 100 + i * 13);
      const cy = 0.35 + seededUnit(seed + 200 + i * 19) * 0.6;
      const x = (cx + Math.sin(t * 0.35 + i * 2.1) * 0.05) * width;
      const y = (cy + Math.cos(t * 0.28 + i * 1.3) * 0.035) * height;
      const size = 130 + seededUnit(seed + 300 + i * 7) * 190;
      const opacity = 0.1 + 0.08 * (0.5 + 0.5 * Math.sin(t * 0.9 + i * 2.4));
      return (
        <div
          key={`caustic-${i}`}
          style={{
            position: "absolute",
            left: x - size / 2,
            top: y - size / 4,
            width: size,
            height: size / 2,
            borderRadius: "50%",
            background:
              "radial-gradient(ellipse at center, rgba(255,250,220,0.85), transparent 68%)",
            opacity,
            mixBlendMode: "screen",
            pointerEvents: "none",
          }}
        />
      );
    })}
    {/* 气泡上升 */}
    {Array.from({ length: 38 }, (_, i) => {
      const speed = 30 + seededUnit(seed + 400 + i * 11) * 55; // px/s
      const size = 3 + seededUnit(seed + 500 + i * 13) * 9;
      const x0 = seededUnit(seed + 600 + i * 17) * width;
      const y = height + 24 - ((seededUnit(seed + 700 + i * 19) * (height + 48) + t * speed) % (height + 48));
      const x = x0 + Math.sin(t * 1.6 + i * 1.9) * 9;
      return (
        <div
          key={`bubble-${i}`}
          style={{
            position: "absolute",
            left: x,
            top: y,
            width: size,
            height: size,
            borderRadius: "50%",
            border: "1.5px solid rgba(255,255,255,0.65)",
            background: "radial-gradient(circle at 32% 30%, rgba(255,255,255,0.75), rgba(255,255,255,0.08) 62%)",
            pointerEvents: "none",
          }}
        />
      );
    })}
  </>
);

const LandLayer: React.FC<{
  t: number; seed: number; width: number; height: number; progress: number;
}> = ({ t, seed, width, height, progress }) => (
  <>
    {/* 花瓣/光尘漂移 */}
    {Array.from({ length: 36 }, (_, i) => {
      const fall = 16 + seededUnit(seed + 800 + i * 11) * 30; // px/s
      const size = 5 + seededUnit(seed + 900 + i * 13) * 9;
      const x0 = seededUnit(seed + 1000 + i * 17) * width;
      const y = ((seededUnit(seed + 1100 + i * 19) * (height + 40) + t * fall) % (height + 40)) - 20;
      const x = x0 + Math.sin(t * 0.8 + i * 2.3) * 26 + t * 7;
      const colors = ["rgba(255,205,220,0.75)", "rgba(255,240,190,0.8)", "rgba(255,255,255,0.7)"];
      return (
        <div
          key={`petal-${i}`}
          style={{
            position: "absolute",
            left: x % (width + 30),
            top: y,
            width: size,
            height: size * 0.72,
            borderRadius: "70% 8% 70% 8%",
            background: colors[i % colors.length],
            transform: `rotate(${t * (24 + (i % 5) * 9) + i * 40}deg)`,
            pointerEvents: "none",
          }}
        />
      );
    })}
    {/* 视差前景剪影：两层山丘/草坡以不同速度横移（近层更快） */}
    {[
      { bottom: -height * 0.055, h: height * 0.17, color: "rgba(24,58,44,0.34)", travel: 0.05, blur: 0 },
      { bottom: -height * 0.075, h: height * 0.13, color: "rgba(12,38,30,0.5)", travel: 0.1, blur: 1.6 },
    ].map((layer, li) => (
      <svg
        key={`fg-${li}`}
        width={width * 1.3}
        height={layer.h}
        viewBox="0 0 1300 160"
        preserveAspectRatio="none"
        style={{
          position: "absolute",
          left: 0,
          bottom: layer.bottom,
          transform: `translateX(${-progress * layer.travel * width}px)`,
          filter: layer.blur ? `blur(${layer.blur}px)` : undefined,
          pointerEvents: "none",
        }}
      >
        <path
          d={li === 0
            ? "M0 110 Q180 40 380 86 T760 70 T1140 92 T1500 66 L1500 160 L0 160 Z"
            : "M0 126 Q220 74 430 108 T840 96 T1240 116 T1500 100 L1500 160 L0 160 Z"}
          fill={layer.color}
        />
      </svg>
    ))}
  </>
);

const EnvironmentLayer: React.FC<{
  kind: EnvironmentKind; frame: number; seed: number; progress: number;
  /** 喷发主题不要花瓣/草坡前景（与火山地貌冲突），只留光感扫过。 */
  suppressLand?: boolean;
}> = ({ kind, frame, seed, progress, suppressLand }) => {
  const { width, height, fps } = useVideoConfig();
  const t = frame / fps;
  return (
    <AbsoluteFill style={{ overflow: "hidden", pointerEvents: "none", zIndex: 3 }}>
      {kind === "underwater" ? (
        <UnderwaterLayer t={t} seed={seed} width={width} height={height} />
      ) : suppressLand ? null : (
        <LandLayer t={t} seed={seed} width={width} height={height} progress={progress} />
      )}
      {/* 光感扫过：一条柔光带缓慢横扫全屏，两种环境共用 */}
      <div
        style={{
          position: "absolute",
          top: "-20%",
          left: `${-30 + ((t * 4.5) % 170)}%`,
          width: "26%",
          height: "140%",
          transform: "rotate(14deg)",
          background:
            "linear-gradient(to right, transparent, rgba(255,246,220,0.13), transparent)",
          mixBlendMode: "screen",
          pointerEvents: "none",
        }}
      />
    </AbsoluteFill>
  );
};

/* ── 主体层：独立抠图主体真动 ───────────────────────────────────
 *
 * 主体不是烤在底图里：characterAssets / items.assetSrc 是独立素材层，
 * 按 subject-motion.ts 的通用原语做「位移路径 + 本体变形」（飞行巡航
 * 掉头、游动摆尾弯曲、爬行蠕动伸缩、跳跃腾空落地压扁、形态变化多
 * 阶段交叉淡化生长、喷发粒子喷泉）。无主体素材时整层为空，画面退回
 * 底图+镜头+环境层，不崩、不放占位图。
 */

type SubjectAsset = { src: string; label: string };

function collectSubjects(data: TeachingSlide): SubjectAsset[] {
  const seen = new Set<string>();
  const out: SubjectAsset[] = [];
  const push = (src?: string, label?: string) => {
    if (!src || seen.has(src)) return;
    seen.add(src);
    out.push({ src, label: label || "" });
  };
  for (const [name, src] of Object.entries(data.characterAssets || {})) push(src, name);
  for (const item of data.items || []) push(item.assetSrc, item.label);
  return out.slice(0, 4);
}

/** 喷发粒子层：熔岩弹 + 烟柱，锚在主体顶部喷口。 */
const EruptionLayer: React.FC<{
  t: number; seed: number; ventX: number; ventY: number;
}> = ({ t, seed, ventX, ventY }) => {
  const { width, height } = useVideoConfig();
  return (
    <>
      {eruptionParticlesAt(t, seed).map((particle, i) => {
        const size = particle.radiusRatio * height * 2;
        const isLava = particle.kind === "lava";
        return (
          <div
            key={`erupt-${i}`}
            style={{
              position: "absolute",
              left: ventX + particle.xRatio * width - size / 2,
              top: ventY + particle.yRatio * height - size / 2,
              width: size,
              height: size,
              borderRadius: "50%",
              background: isLava
                ? "radial-gradient(circle at 40% 35%, #FFE9A8, #FF7A1A 55%, #C22E00)"
                : "radial-gradient(circle at 42% 38%, rgba(210,205,200,0.85), rgba(90,85,90,0.55) 70%, transparent)",
              opacity: particle.opacity,
              filter: isLava ? undefined : "blur(6px)",
              mixBlendMode: isLava ? "screen" : undefined,
              pointerEvents: "none",
            }}
          />
        );
      })}
      {/* 喷口熔岩光晕：呼吸脉动 */}
      <div
        style={{
          position: "absolute",
          left: ventX - height * 0.16,
          top: ventY - height * 0.07,
          width: height * 0.32,
          height: height * 0.14,
          borderRadius: "50%",
          background:
            "radial-gradient(ellipse at center, rgba(255,140,30,0.55), rgba(255,80,0,0.18) 60%, transparent)",
          opacity: 0.65 + 0.35 * Math.sin(t * 2.4),
          mixBlendMode: "screen",
          pointerEvents: "none",
        }}
      />
    </>
  );
};

const SubjectLayer: React.FC<{
  data: TeachingSlide; frame: number; slideIndex: number; progress: number;
}> = ({ data, frame, slideIndex, progress }) => {
  const { width, height, fps } = useVideoConfig();
  const subjects = collectSubjects(data);
  if (subjects.length === 0) return null;
  const t = frame / fps;
  const fadeIn = interpolate(frame, [0, 10], [0, 1], {
    extrapolateLeft: "clamp", extrapolateRight: "clamp",
  });
  const contextText = `${data.title || ""} ${data.narration || ""}`;
  const morph = isMorphScene(
    subjects.map((s) => s.label),
    contextText,
    data.subjectMotion,
  );
  const morphStages = morph ? morphStageAt(progress, subjects.length) : null;

  return (
    <AbsoluteFill style={{ pointerEvents: "none", zIndex: 4 }}>
      {subjects.map((subject, i) => {
        const kind: SubjectMotionKind = morph
          ? "morph"
          : resolveSubjectMotionKind(subject.label, contextText, data.subjectMotion);
        const anchor = SUBJECT_ANCHORS[kind];
        // 主角按运动方式定尺寸，配角递减；形态变化各阶段同锚点同尺寸交接。
        const sizeRatio = morph
          ? anchor.sizeRatio
          : i === 0
            ? anchor.sizeRatio
            : Math.max(0.3, anchor.sizeRatio - i * 0.09);
        const size = height * sizeRatio;
        const spread = morph || subjects.length === 1
          ? 0
          : (i - (subjects.length - 1) / 2) * 0.26;
        const pose = subjectPoseAt(kind, t, progress, i);
        const stage = morphStages ? morphStages[i] : null;
        const opacity = fadeIn * (stage ? stage.opacity : 1);
        if (opacity <= 0.01) return null;
        const stageScale = stage ? stage.scale : 1;
        const x = width * (anchor.x + spread + pose.xRatio);
        const y = height * (anchor.y + pose.yRatio);
        const groundY = height * (anchor.y + sizeRatio * 0.42);
        const airLift = Math.max(0, -pose.yRatio);
        return (
          <React.Fragment key={`${subject.src}-${i}`}>
            {/* 接触阴影：贴地主体（爬/跳/喷发/形态）有影，腾空时影缩小变淡 */}
            {kind !== "fly" && kind !== "swim" ? (
              <div
                style={{
                  position: "absolute",
                  left: x - size * 0.34,
                  top: groundY,
                  width: size * 0.68,
                  height: size * 0.09,
                  borderRadius: "50%",
                  background:
                    "radial-gradient(ellipse at center, rgba(8,20,28,0.5), transparent 70%)",
                  opacity: opacity * Math.max(0.25, 1 - airLift * 3.2),
                  transform: `scaleX(${Math.max(0.55, 1 - airLift * 1.6)})`,
                  pointerEvents: "none",
                }}
              />
            ) : null}
            <div
              style={{
                position: "absolute",
                left: x,
                top: y,
                width: size,
                height: size,
                transform:
                  `translate(-50%, -50%) rotate(${pose.rotateDeg}deg) ` +
                  `skewX(${pose.skewXDeg}deg) ` +
                  `scale(${pose.scaleX * stageScale}, ${pose.scaleY * stageScale})`,
                opacity,
              }}
            >
              <Img
                src={resolveSrc(subject.src)}
                alt={subject.label}
                style={{
                  width: size,
                  height: size,
                  objectFit: "contain",
                  filter: "drop-shadow(0 18px 16px rgba(10,30,45,0.35))",
                }}
              />
            </div>
            {kind === "erupt" ? (
              <EruptionLayer
                t={t}
                seed={slideIndex * 331 + i * 97 + 13}
                ventX={x}
                ventY={y - size * 0.21}
              />
            ) : null}
          </React.Fragment>
        );
      })}
      {/* overlay 道具作前景层：比主体更快横移，制造视差 */}
      {(data.overlayAssetSrc || []).map((src, i, all) => {
        const x = width * ((i + 0.5) / Math.max(1, all.length)) - progress * width * 0.07;
        return (
          <Img
            key={`overlay-${i}`}
            src={resolveSrc(src)}
            style={{
              position: "absolute",
              left: x,
              bottom: height * 0.04,
              width: width * 0.2,
              height: height * 0.3,
              objectFit: "contain",
              transform: "translateX(-50%)",
              filter: "blur(0.6px) drop-shadow(0 14px 12px rgba(10,30,45,0.35))",
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
};

/* ── 连续场景 ───────────────────────────────────────────────── */

export const ContinuousScene: React.FC<{
  data: TeachingSlide;
  index: number;
  durationFrames: number;
}> = ({ data, index, durationFrames }) => {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();

  if (!isContinuousEligible(data)) {
    return <SlideScene data={data} index={index} />;
  }

  const shots = splitShots(durationFrames, fps, index);
  const shot = shotAtFrame(shots, frame);
  const cam = cameraAtShot(shot, frame);
  const progress = Math.min(1, frame / Math.max(1, durationFrames - 1));
  const t = frame / fps;
  // 手持微漂：全段连续（不随镜头重置），幅度 ±3px。
  const driftX = Math.sin(t * 0.9 + index) * 3;
  const driftY = Math.cos(t * 0.7 + index * 2) * 2.2;

  return (
    <AbsoluteFill style={{ backgroundColor: data.bgColor, overflow: "hidden" }}>
      <Img
        src={resolveSrc(data.backgroundAssetSrc as string)}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
          transform: `translate(${cam.x * width + driftX}px, ${cam.y * height + driftY}px) scale(${cam.scale})`,
          transformOrigin: `${cam.focusX * 100}% ${cam.focusY * 100}%`,
          filter: "saturate(1.06) contrast(1.03)",
        }}
      />
      {/* 景深/暗角/顶部光感 */}
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(ellipse at 50% 46%, transparent 52%, rgba(6,18,28,0.42) 100%)," +
            "linear-gradient(to bottom, rgba(255,252,235,0.14), transparent 34%)",
          pointerEvents: "none",
          zIndex: 2,
        }}
      />
      <EnvironmentLayer
        kind={resolveEnvironmentKind(data.visual?.bgType)}
        frame={frame}
        seed={index * 1009 + 77}
        progress={progress}
        suppressLand={collectSubjects(data).some(
          (subject) =>
            resolveSubjectMotionKind(
              subject.label,
              `${data.title || ""} ${data.narration || ""}`,
              data.subjectMotion,
            ) === "erupt",
        )}
      />
      <SubjectLayer data={data} frame={frame} slideIndex={index} progress={progress} />
      <FloatingSubtitle
        narration={data.narration}
        subtitlePages={data.subtitlePages}
        durationFrames={durationFrames}
      />
    </AbsoluteFill>
  );
};

/* ── 电影化片头/片尾：片名叠在画面上，无标题页 ─────────────────── */

export const ContinuousTitleScene: React.FC<{
  title: string;
  subtitle?: string;
  slide?: TeachingSlide;
  bgColor: string;
  variant: "intro" | "outro";
  durationFrames: number;
}> = ({ title, subtitle, slide, bgColor, variant, durationFrames }) => {
  const frame = useCurrentFrame();
  const progress = Math.min(1, frame / Math.max(1, durationFrames - 1));
  const scale = variant === "intro" ? 1.06 + progress * 0.14 : 1.2 - progress * 0.12;
  const titleIn = interpolate(frame, [4, 20], [0, 1], {
    extrapolateLeft: "clamp", extrapolateRight: "clamp",
  });
  const blackFade =
    variant === "intro"
      ? interpolate(frame, [0, 12], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
      : interpolate(frame, [durationFrames - 14, durationFrames - 1], [0, 1], {
          extrapolateLeft: "clamp", extrapolateRight: "clamp",
        });

  return (
    <AbsoluteFill style={{ backgroundColor: bgColor, overflow: "hidden" }}>
      {slide?.backgroundAssetSrc ? (
        <Img
          src={resolveSrc(slide.backgroundAssetSrc)}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            transform: `scale(${scale})`,
            transformOrigin: "50% 55%",
            filter: "saturate(1.06) contrast(1.03)",
          }}
        />
      ) : (
        <AbsoluteFill
          style={{
            background: `linear-gradient(150deg, ${bgColor}, rgba(10,30,50,0.85))`,
            transform: `scale(${scale})`,
          }}
        />
      )}
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(ellipse at 50% 46%, transparent 50%, rgba(6,18,28,0.45) 100%)," +
            "linear-gradient(to top, rgba(8,18,28,0.55), transparent 45%)",
          pointerEvents: "none",
          zIndex: 2,
        }}
      />
      {slide ? (
        <EnvironmentLayer
          kind={resolveEnvironmentKind(slide.visual?.bgType)}
          frame={frame + (variant === "outro" ? 900 : 0)}
          seed={variant === "outro" ? 4242 : 1313}
          progress={progress}
        />
      ) : null}
      <div
        style={{
          position: "absolute",
          left: "6%",
          bottom: "11%",
          zIndex: 5,
          opacity: titleIn,
          transform: `translateY(${(1 - titleIn) * 26}px)`,
          fontFamily: FONT_FAMILY,
          color: "#FFFFFF",
          pointerEvents: "none",
        }}
      >
        <div
          style={{
            fontSize: 58,
            fontWeight: 900,
            letterSpacing: "0.04em",
            textShadow: "0 4px 22px rgba(0,0,0,0.65)",
          }}
        >
          {title}
        </div>
        {subtitle ? (
          <div
            style={{
              fontSize: 27,
              fontWeight: 700,
              marginTop: 8,
              opacity: 0.92,
              textShadow: "0 2px 12px rgba(0,0,0,0.65)",
            }}
          >
            {subtitle}
          </div>
        ) : null}
      </div>
      <AbsoluteFill
        style={{ backgroundColor: "#000000", opacity: blackFade, zIndex: 6, pointerEvents: "none" }}
      />
    </AbsoluteFill>
  );
};
