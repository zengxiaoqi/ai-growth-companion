import React from "react";
import { AbsoluteFill, Img, staticFile, useCurrentFrame } from "remotion";
import { FONT_FAMILY } from "../theme/fonts";
import { SubtitleBar } from "../components/SubtitleBar";
import { FloatingSubtitle } from "../components/FloatingSubtitle";
import { DEFAULT_SLIDE_DURATION } from "../data/topic-video";
import type { TeachingSlide } from "../data/topic-video";

type BlenderFrameSceneProps = {
  data: TeachingSlide;
  /** continuous：去标题胶囊 + 浮动字幕，与连续模式同 chrome；缺省 slides 原样。 */
  chrome?: "slides" | "continuous";
};

function frameFile(pattern: string | undefined, frame: number): string {
  const normalized = typeof pattern === "string" && pattern.includes("%04d")
    ? pattern
    : "frame-%04d.png";
  return normalized.replace("%04d", String(frame).padStart(4, "0"));
}

/**
 * 播放 Blender 预渲染的 PNG 序列帧。
 *
 * 帧目录由后端在合成前 stage 到 public/ 下；本组件只做播放，不重新解释动作。
 * 片段比旁白短时停在最后一帧（重复末帧），比旁白长时按旁白时长截断，
 * 保证音画时间轴由 Remotion 的 slide.durationFrames 唯一决定。
 */
export const BlenderFrameScene: React.FC<BlenderFrameSceneProps> = ({ data, chrome = "slides" }) => {
  const frame = useCurrentFrame();
  const sequence = data.blenderFrames;
  if (!sequence || sequence.frameCount < 1) return null;

  const frameNumber = Math.min(
    sequence.frameCount,
    Math.max(1, Math.floor(frame * ((sequence.fps || 30) / 30)) + 1),
  );
  const src = staticFile(
    `${sequence.dir.replace(/^\/+|\/+$/g, "")}/${frameFile(sequence.framePattern, frameNumber)}`,
  );

  return (
    <AbsoluteFill style={{ backgroundColor: "#0f1720", overflow: "hidden" }}>
      <Img
        src={src}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
        }}
      />

      {chrome === "slides" && (
      <div
        style={{
          position: "absolute",
          top: 28,
          left: 0,
          right: 0,
          display: "flex",
          justifyContent: "center",
          pointerEvents: "none",
        }}
      >
        <div
          style={{
            maxWidth: "82%",
            padding: "10px 30px",
            borderRadius: 999,
            backgroundColor: "rgba(255,255,255,0.9)",
            boxShadow: "0 6px 18px rgba(15,23,32,0.18)",
            color: "#12303a",
            fontFamily: FONT_FAMILY,
            fontSize: Math.max(26, 40 - Math.max(0, data.title.length - 8) * 1.5),
            fontWeight: 900,
            lineHeight: 1.2,
            textAlign: "center",
            overflowWrap: "anywhere",
          }}
        >
          {data.title}
        </div>
      </div>
      )}

      {chrome === "continuous" ? (
        <FloatingSubtitle
          narration={data.narration}
          subtitlePages={data.subtitlePages}
          durationFrames={data.durationFrames || DEFAULT_SLIDE_DURATION}
        />
      ) : (
        <SubtitleBar narration={data.narration} accentColor={data.accentColor} />
      )}
    </AbsoluteFill>
  );
};
