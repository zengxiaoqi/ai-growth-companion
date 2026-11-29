import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { SPRING_CONFIGS } from "../theme/animations";
import { PALETTE } from "../theme/colors";
import { FONT_FAMILY, FONT_SIZES } from "../theme/fonts";
import { BackgroundBubbles } from "../components/BackgroundBubbles";
import { AnimatedSceneRouter } from "./animated/AnimatedSceneRouter";
import type { TeachingSlide } from "../data/topic-video";

type SlideSceneProps = {
  data: TeachingSlide;
  index: number;
};

// ─────────────────────────────────────────────────────────────────
// Subtitle bar shown at the bottom of every slide.
// Renders the narration text so visual content and audio are tightly
// linked — children can read along while listening.
// ─────────────────────────────────────────────────────────────────
const SUBTITLE_BAR_HEIGHT = 100;

const SubtitleBar: React.FC<{ narration: string; accentColor: string }> = ({
  narration,
  accentColor,
}) => {
  const frame = useCurrentFrame();

  // Fade in over first 12 frames, stay visible for the rest of the slide
  const opacity = interpolate(frame, [0, 12], [0, 1], {
    extrapolateRight: "clamp",
  });

  if (!narration) return null;

  // Dynamically adjust font size for longer narration
  const fontSize = narration.length > 80 ? 22 : narration.length > 50 ? 25 : 28;

  return (
    <div
      style={{
        position: "absolute",
        bottom: 0,
        left: 0,
        right: 0,
        height: SUBTITLE_BAR_HEIGHT,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "0 48px",
        opacity,
        // Semi-transparent dark gradient so text is readable on any bg color
        background:
          "linear-gradient(to top, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.54) 60%, transparent 100%)",
        zIndex: 10,
      }}
    >
      {/* Left accent strip */}
      <div
        style={{
          width: 4,
          height: 36,
          borderRadius: 2,
          backgroundColor: accentColor,
          marginRight: 14,
          flexShrink: 0,
        }}
      />
      <p
        style={{
          fontFamily: FONT_FAMILY,
          fontSize,
          fontWeight: 700,
          color: "#FFFFFF",
          margin: 0,
          lineHeight: 1.45,
          letterSpacing: "0.04em",
          textShadow: "0 1px 6px rgba(0,0,0,0.6)",
          // Clamp to 3 lines to accommodate longer narration
          display: "-webkit-box",
          WebkitLineClamp: 3,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
        }}
      >
        {narration}
      </p>
    </div>
  );
};

// ─────────────────────────────────────────────────────────────────
// Content offset: push content upward so it doesn't sit behind the
// subtitle bar. We use half the bar height for a comfortable gap.
// ─────────────────────────────────────────────────────────────────
const CONTENT_OFFSET_Y = -(SUBTITLE_BAR_HEIGHT / 2);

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
        <AnimatedSceneRouter data={data} />
        {!hasOwnSubtitles && <SubtitleBar narration={data.narration} accentColor={data.accentColor} />}
      </>
    );
  }

  const bgOpacity = interpolate(frame, [0, 15], [0, 1], { extrapolateRight: "clamp" });

  return (
    <AbsoluteFill
      style={{
        backgroundColor: data.bgColor,
        opacity: bgOpacity,
        overflow: "hidden",
      }}
    >
      <BackgroundBubbles width={width} height={height} />

      <div style={{ position: "relative", zIndex: 1, width: "100%", height: "100%" }}>
        {data.layout === "hero" && <HeroLayout data={data} />}
        {data.layout === "grid" && <GridLayout data={data} />}
        {data.layout === "list" && <ListLayout data={data} />}

        {/* Subtitle bar: narration text synced with audio */}
        <SubtitleBar narration={data.narration} accentColor={data.accentColor} />
      </div>
    </AbsoluteFill>
  );
};
