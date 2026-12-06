import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { FONT_FAMILY } from "../theme/fonts";

export const SUBTITLE_BAR_HEIGHT = 100;

type SubtitleBarProps = {
  narration: string;
  accentColor: string;
};

/**
 * 全片统一字幕条。Blender 序列帧与普通幻灯片共用，避免两套字幕样式
 * 在同一节课里出现字号、底板和停留方式不一致。
 */
export const SubtitleBar: React.FC<SubtitleBarProps> = ({ narration, accentColor }) => {
  const frame = useCurrentFrame();

  const opacity = interpolate(frame, [0, 12], [0, 1], {
    extrapolateRight: "clamp",
  });

  if (!narration) return null;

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
        background:
          "linear-gradient(to top, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.54) 60%, transparent 100%)",
        zIndex: 10,
      }}
    >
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
