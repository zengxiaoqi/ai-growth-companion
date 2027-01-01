import React from "react";
import {
  AbsoluteFill,
  Img,
  staticFile,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { SPRING_CONFIGS } from "../theme/animations";
import { PALETTE } from "../theme/colors";
import { FONT_FAMILY } from "../theme/fonts";
import { BackgroundBubbles } from "../components/BackgroundBubbles";
import { SubtitleBar, SUBTITLE_BAR_HEIGHT } from "../components/SubtitleBar";
import { AnimatedSceneRouter } from "./animated/AnimatedSceneRouter";
import type { TeachingSlide } from "../data/topic-video";
import { puppetPose, isStarfish, isShell } from "./puppet-motion";

export const StarfishPuppet: React.FC<{size:number;angles:number[]}> = ({size,angles}) => (
  <svg width={size} height={size} viewBox="0 0 200 200" style={{filter:"drop-shadow(0 18px 14px rgba(20,40,60,0.35))"}}>
    {angles.map((a,k)=>(<g key={k} transform={`rotate(${k*72+a*0.55} 100 100)`}><path d="M100 112 L72 52 Q100 2 128 52 Z" fill="#ff8c42" stroke="#e56b1f" strokeWidth="5" strokeLinejoin="round"/><circle cx="100" cy="46" r="6" fill="#ffd9a8"/><circle cx="100" cy="70" r="5" fill="#ffd9a8"/></g>))}
    <circle cx="100" cy="100" r="30" fill="#ff8c42"/>
    <circle cx="89" cy="96" r="5" fill="#333"/><circle cx="111" cy="96" r="5" fill="#333"/>
    <path d="M89 109 Q100 118 111 109" fill="none" stroke="#333" strokeWidth="4" strokeLinecap="round"/>
  </svg>);

export const ShellPuppet: React.FC<{size:number;angles:number[]}> = ({size,angles}) => (
  <svg width={size} height={size} viewBox="0 0 200 200" style={{filter:"drop-shadow(0 18px 14px rgba(20,40,60,0.35))"}}>
    <g transform={`rotate(${angles[0]*0.25} 100 165)`}>
      <path d="M100 168 L28 108 Q12 62 52 38 Q72 14 100 24 Q128 14 148 38 Q188 62 172 108 Z" fill="#ffb6c9" stroke="#d96c8a" strokeWidth="5" strokeLinejoin="round"/>
      {[38,62,84,100,116,138,162].map((x,k)=>(<path key={k} d={`M100 164 L${x} ${k===3?28:44}`} stroke="#e58aa5" strokeWidth="5" strokeLinecap="round" fill="none"/>))}
      <path d="M40 112 Q100 82 160 112" fill="none" stroke="#fff0f4" strokeWidth="7" strokeLinecap="round"/>
      <rect x="78" y="158" width="44" height="18" rx="8" fill="#d96c8a"/>
      <circle cx="88" cy="122" r="5" fill="#333"/><circle cx="112" cy="122" r="5" fill="#333"/>
      <path d="M89 134 Q100 142 111 134" fill="none" stroke="#333" strokeWidth="4" strokeLinecap="round"/>
    </g>
  </svg>);

type SlideSceneProps = {
  data: TeachingSlide;
  index: number;
};

// ─────────────────────────────────────────────────────────────────
// Content offset: push content upward so it doesn't sit behind the
// subtitle bar. We use half the bar height for a comfortable gap.
// ─────────────────────────────────────────────────────────────────
const CONTENT_OFFSET_Y = -(SUBTITLE_BAR_HEIGHT / 2);

// Named subjects share a stage across hero, grid and list pages. Keep the
// subtitle area clear and reserve two rows only when there are over four items.
const SubjectLayout: React.FC<{ data: TeachingSlide }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const items = data.items || [];
  const rows = items.length > 4 ? 2 : 1;
  const cols = Math.ceil(items.length / rows);
  const cellWidth = Math.floor(width * 0.9 / cols);
  const size = Math.floor(Math.min(cellWidth * 0.93, height * 0.49,
    (height - SUBTITLE_BAR_HEIGHT - 160) / rows - 55));
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center",
      paddingBottom: SUBTITLE_BAR_HEIGHT, fontFamily: FONT_FAMILY, textAlign: "center" }}>
      <div style={{ color: data.accentColor, fontWeight: 900, fontSize: 44,
        maxWidth: "92%", lineHeight: 1.15 }}>{data.title}</div>
      {data.subtitle && data.subtitle !== data.title && (
        <div style={{ fontSize: 24, maxWidth: "90%", color: PALETTE.dark }}>{data.subtitle}</div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, ${cellWidth}px)`,
        marginTop: 16, rowGap: 10 }}>
        {items.map(({ label, assetSrc, emoji }, i) => {
          const pose = puppetPose(frame / fps, i, cellWidth);
          const enter = spring({ frame, fps, delay: i * 4, config: SPRING_CONFIGS.gentle });
          return (
          <div key={i} style={{ display: "flex", flexDirection: "column", alignItems: "center",
            transform: `translate(${pose.walkX}px, ${pose.walkY}px) rotate(${pose.bodyTilt}deg) scale(${enter * pose.squash}, ${enter / pose.squash})` }}>
            <div style={{ transform: `scaleX(${pose.facing})` }}>
            {isStarfish(label) ? <StarfishPuppet size={size} angles={pose.limbAngles} /> : isShell(label) ? <ShellPuppet size={size} angles={pose.limbAngles} /> : assetSrc ? (
              <Img src={assetSrc.startsWith("data:") ? assetSrc : staticFile(assetSrc)} alt={label}
                style={{ width: size, height: size, objectFit: "contain",
                  filter: "drop-shadow(0 18px 14px rgba(20,40,60,0.35))" }} />
            ) : (
              <div style={{ lineHeight: `${size}px`, fontSize: emoji ? size * 0.45 : 24 }}>
                {emoji || "素材缺失"}
              </div>
            )}
            </div>
            <div style={{ fontSize: Math.max(16, Math.min(32, cellWidth / label.length)),
              fontWeight: 700, color: PALETTE.dark, overflowWrap: "anywhere" }}>{label}</div>
          </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

const hasSubjects = (data: TeachingSlide) => data.items?.some(item => item.assetSrc || !item.emoji);

export const HeroLayout: React.FC<{ data: TeachingSlide }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const emojiEntrance = spring({ frame, fps, config: SPRING_CONFIGS.bouncy });
  const emojiScale = interpolate(emojiEntrance, [0, 1], [0, 1], { extrapolateRight: "clamp" });
  const emojiRotate = interpolate(emojiEntrance, [0, 1], [-20, 0], { extrapolateRight: "clamp" });

  const titleEntrance = spring({ frame, fps, config: SPRING_CONFIGS.snappy, delay: 10 });
  const titleY = interpolate(titleEntrance, [0, 1], [30, 0], { extrapolateRight: "clamp" });
  const titleOpacity = interpolate(titleEntrance, [0, 1], [0, 1], { extrapolateRight: "clamp" });

  const subtitleEntrance = spring({ frame, fps, config: SPRING_CONFIGS.smooth, delay: 20 });
  const subtitleOpacity = interpolate(subtitleEntrance, [0, 1], [0, 1], { extrapolateRight: "clamp" });

  const itemsEntrance = spring({ frame, fps, config: SPRING_CONFIGS.gentle, delay: 35 });
  const itemsOpacity = interpolate(itemsEntrance, [0, 1], [0, 1], { extrapolateRight: "clamp" });

  if (hasSubjects(data)) return <SubjectLayout data={data} />;

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        transform: `translateY(${CONTENT_OFFSET_Y}px)`,
      }}
    >
      {data.emoji && (
        <div
          style={{
            fontSize: 120,
            lineHeight: 1,
            transform: `scale(${emojiScale}) rotate(${emojiRotate}deg)`,
            userSelect: "none",
          }}
        >
          {data.emoji}
        </div>
      )}

      <div
        style={{
          fontFamily: FONT_FAMILY,
          // Scale down for longer titles (16 chars max from backend)
          fontSize: Math.max(48, 72 - Math.max(0, data.title.length - 6) * 4),
          fontWeight: 900,
          color: data.accentColor,
          marginTop: 16,
          transform: `translateY(${titleY}px)`,
          opacity: titleOpacity,
          textShadow: `0 3px 12px ${data.accentColor}33`,
          textAlign: "center",
          maxWidth: "80%",
        }}
      >
        {data.title}
      </div>

      {data.subtitle && (
        <div
          style={{
            fontFamily: FONT_FAMILY,
            fontSize: Math.max(24, 36 - Math.max(0, data.subtitle.length - 10) * 1),
            fontWeight: 700,
            color: PALETTE.dark,
            opacity: subtitleOpacity * 0.7,
            marginTop: 8,
            textAlign: "center",
            maxWidth: "85%",
          }}
        >
          {data.subtitle}
        </div>
      )}

      {data.items && data.items.length > 0 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: 20,
            marginTop: 24,
            maxWidth: "90%",
            opacity: itemsOpacity,
          }}
        >
          {data.items.map((item, i) => {
            const itemDelay = 35 + i * 8;
            const itemSpring = spring({ frame, fps, config: SPRING_CONFIGS.bouncy, delay: itemDelay });
            const itemScale = interpolate(itemSpring, [0, 1], [0, 1], { extrapolateRight: "clamp" });
            return (
              <div
                key={i}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 4,
                  transform: `scale(${itemScale})`,
                }}
              >
                <div style={{ fontSize: 48, lineHeight: 1 }}>{item.emoji}</div>
                <div
                  style={{
                    fontFamily: FONT_FAMILY,
                    fontSize: 20,
                    fontWeight: 700,
                    color: data.accentColor,
                  }}
                >
                  {item.label}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </AbsoluteFill>
  );
};

const GridLayout: React.FC<{ data: TeachingSlide }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const titleEntrance = spring({ frame, fps, config: SPRING_CONFIGS.snappy });
  const titleOpacity = interpolate(titleEntrance, [0, 1], [0, 1], { extrapolateRight: "clamp" });

  const items = data.items || [];
  const cols = Math.min(items.length, 4);
  const itemSize = items.length <= 4 ? 80 : 64;

  if (hasSubjects(data)) return <SubjectLayout data={data} />;

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        transform: `translateY(${CONTENT_OFFSET_Y}px)`,
      }}
    >
      <div
        style={{
          fontFamily: FONT_FAMILY,
          // 长标题按字数缩小并限宽换行，720p 下不会超出右边界
          fontSize: Math.max(32, 52 - Math.max(0, data.title.length - 8) * 2),
          fontWeight: 900,
          color: data.accentColor,
          opacity: titleOpacity,
          marginBottom: 32,
          textShadow: `0 3px 12px ${data.accentColor}33`,
          maxWidth: "88%",
          textAlign: "center",
          overflowWrap: "anywhere",
        }}
      >
        {data.title}
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${cols}, ${itemSize}px)`,
          gap: 16,
          justifyContent: "center",
        }}
      >
        {items.map((item, i) => {
          const itemSpring = spring({ frame, fps, config: SPRING_CONFIGS.bouncy, delay: 10 + i * 8 });
          const itemScale = interpolate(itemSpring, [0, 1], [0, 1], { extrapolateRight: "clamp" });
          return (
            <div
              key={i}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 4,
                transform: `scale(${itemScale})`,
              }}
            >
              <div style={{ fontSize: itemSize * 0.7, lineHeight: 1 }}>{item.emoji}</div>
              <div
                style={{
                  fontFamily: FONT_FAMILY,
                  fontSize: 18,
                  fontWeight: 700,
                  color: data.accentColor,
                  maxWidth: itemSize * 1.4,
                  textAlign: "center",
                  overflowWrap: "anywhere",
                  lineHeight: 1.2,
                }}
              >
                {item.label}
              </div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

const ListLayout: React.FC<{ data: TeachingSlide }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const titleEntrance = spring({ frame, fps, config: SPRING_CONFIGS.snappy });
  const titleOpacity = interpolate(titleEntrance, [0, 1], [0, 1], { extrapolateRight: "clamp" });

  const items = data.items || [];

  if (hasSubjects(data)) return <SubjectLayout data={data} />;

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        transform: `translateY(${CONTENT_OFFSET_Y}px)`,
      }}
    >
      {data.emoji && (
        <div style={{ fontSize: 64, lineHeight: 1, marginBottom: 12 }}>{data.emoji}</div>
      )}

      <div
        style={{
          fontFamily: FONT_FAMILY,
          fontSize: Math.max(30, 48 - Math.max(0, data.title.length - 8) * 2),
          fontWeight: 900,
          color: data.accentColor,
          opacity: titleOpacity,
          marginBottom: 28,
          textShadow: `0 3px 12px ${data.accentColor}33`,
          maxWidth: "88%",
          textAlign: "center",
          overflowWrap: "anywhere",
        }}
      >
        {data.title}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 12, width: "min(560px, 80%)" }}>
        {items.map((item, i) => {
          const itemSpring = spring({ frame, fps, config: SPRING_CONFIGS.gentle, delay: 15 + i * 10 });
          const itemX = interpolate(itemSpring, [0, 1], [-40, 0], { extrapolateRight: "clamp" });
          const itemOpacity = interpolate(itemSpring, [0, 1], [0, 1], { extrapolateRight: "clamp" });
          return (
            <div
              key={i}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                opacity: itemOpacity,
                transform: `translateX(${itemX}px)`,
                padding: "8px 16px",
                borderRadius: 12,
                backgroundColor: `${data.accentColor}15`,
              }}
            >
              <div style={{ fontSize: 32, lineHeight: 1 }}>{item.emoji}</div>
              <div
                style={{
                  fontFamily: FONT_FAMILY,
                  fontSize: 24,
                  fontWeight: 700,
                  color: PALETTE.dark,
                  overflowWrap: "anywhere",
                  lineHeight: 1.25,
                }}
              >
                {item.label}
              </div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

const OverlayAssets: React.FC<{ sources?: string[] }> = ({ sources }) => <>
  {sources?.map((src, index, all) => (
    <Img key={src + index} src={src.startsWith("data:") ? src : staticFile(src)}
      style={{ position: "absolute", left: (index + 0.5) * 100 / all.length + "%",
        bottom: SUBTITLE_BAR_HEIGHT + 10, width: `${Math.min(22, 90 / all.length)}%`, height: "24%",
        objectFit: "contain", transform: "translateX(-50%)", pointerEvents: "none", zIndex: 5 }} />
  ))}
</>;

export const SlideScene: React.FC<SlideSceneProps> = ({ data }) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();

  // Delegate to animated scene router when animationTemplate is present
  if (data.animationTemplate) {
    const hasOwnSubtitles =
      (data.animationTemplate.id === "language.whiteboard-story" && !!data.whiteboard) ||
      data.animationTemplate.id === "art.whiteboard-demo" ||
      data.animationTemplate.id === "math.whiteboard-explain" ||
      data.animationTemplate.id === "science.whiteboard-process";
    return (
      <>
        {data.backgroundAssetSrc ? (
          <Img src={data.backgroundAssetSrc.startsWith("data:") ? data.backgroundAssetSrc : staticFile(data.backgroundAssetSrc)}
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%",
              objectFit: data.backgroundAssetSrc.startsWith("data:") ? "contain" : "cover" }} />
        ) : null}
        <AnimatedSceneRouter data={data} />
        {hasSubjects(data) && <div style={{position:"absolute",inset:0,zIndex:4,pointerEvents:"none"}}><SubjectLayout data={data} /></div>}
        <OverlayAssets sources={data.overlayAssetSrc} />
        {!hasOwnSubtitles && <SubtitleBar narration={data.narration} accentColor={data.accentColor} />}
      </>
    );
  }

  const { durationInFrames } = useVideoConfig();
  const bgOpacity = interpolate(frame, [0, 15, Math.max(16, durationInFrames - 12), durationInFrames],
    [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const camScale = interpolate(frame, [0, durationInFrames], [1.02, 1.12], { extrapolateRight: "clamp" });
  const camX = interpolate(frame, [0, durationInFrames], [-18, 18], { extrapolateRight: "clamp" });

  return (
    <AbsoluteFill
      style={{
        backgroundColor: data.bgColor,
        opacity: bgOpacity,
        overflow: "hidden",
      }}
    >
      {data.backgroundAssetSrc ? (
        <Img src={data.backgroundAssetSrc.startsWith("data:") ? data.backgroundAssetSrc : staticFile(data.backgroundAssetSrc)}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%",
            objectFit: data.backgroundAssetSrc.startsWith("data:") ? "contain" : "cover" }} />
      ) : <BackgroundBubbles width={width} height={height} />}

      <div style={{ position: "relative", zIndex: 1, width: "100%", height: "100%" }}>
        {data.layout === "hero" && <HeroLayout data={data} />}
        {data.layout === "grid" && <GridLayout data={data} />}
        {data.layout === "list" && <ListLayout data={data} />}
        <OverlayAssets sources={data.overlayAssetSrc} />

        {/* Subtitle bar: narration text synced with audio */}
        <SubtitleBar narration={data.narration} accentColor={data.accentColor} />
      </div>
    </AbsoluteFill>
  );
};
