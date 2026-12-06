import { AbsoluteFill, Audio, OffthreadVideo, staticFile, useCurrentFrame } from "remotion";

export type BlenderLessonPreviewProps = {
  video: string;
  audio: string;
  title: string;
  subtitle: string;
  subtitleFromFrame: number;
  subtitleToFrame: number;
};

/**
 * P0 composition: the Blender-rendered silent sequence, a real Edge TTS track and
 * a timed subtitle. It deliberately reuses the lesson video's existing type and
 * spacing instead of introducing a second subtitle system.
 */
export const BlenderLessonPreview: React.FC<BlenderLessonPreviewProps> = ({
  video,
  audio,
  title,
  subtitle,
  subtitleFromFrame,
  subtitleToFrame,
}) => {
  const frame = useCurrentFrame();
  const showSubtitle = frame >= subtitleFromFrame && frame <= subtitleToFrame;
  return (
    <AbsoluteFill style={{ backgroundColor: "#d8f6e0" }}>
      <OffthreadVideo
        src={staticFile(video)}
        muted
        style={{ width: "100%", height: "100%", objectFit: "cover" }}
      />
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 42,
          display: "flex",
          justifyContent: "center",
        }}
      >
        <div
          style={{
            borderRadius: 999,
            background: "rgba(255,255,255,0.88)",
            padding: "12px 36px",
            fontSize: 42,
            fontWeight: 900,
            color: "#12303a",
          }}
        >
          {title}
        </div>
      </div>
      {showSubtitle ? (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 60,
            textAlign: "center",
            fontSize: 44,
            fontWeight: 800,
            color: "#12303a",
            textShadow: "0 2px 0 rgba(255,255,255,0.9), 0 0 18px rgba(255,255,255,0.9)",
          }}
        >
          {subtitle}
        </div>
      ) : null}
      <Audio src={staticFile(audio)} />
    </AbsoluteFill>
  );
};
