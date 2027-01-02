import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { FONT_FAMILY } from "../theme/fonts";
import type { SubtitlePageCue } from "../data/topic-video";

type FloatingSubtitleProps = {
  narration: string;
  /** TTS 词边界字幕页；starts 为本段旁白内相对帧。时序与 slides 模式完全一致，只换画法。 */
  subtitlePages?: SubtitlePageCue[];
  /** 本段旁白总帧数（无词边界时按时长均匀分页）。 */
  durationFrames: number;
};

/** 无词边界时的分页：按标点优先切，每页 ≤18 字。 */
function splitNarrationPages(narration: string): string[] {
  const text = (narration || "").trim();
  if (!text) return [];
  const pages: string[] = [];
  let rest = text;
  while (rest.length > 18) {
    let cut = -1;
    for (let i = Math.min(18, rest.length - 1); i >= 9; i -= 1) {
      if ("，。！？；、,.!?;".includes(rest[i - 1])) {
        cut = i;
        break;
      }
    }
    if (cut < 0) cut = 18;
    pages.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) pages.push(rest);
  return pages;
}

/**
 * 连续模式字幕：左下浮动小字 + 底部淡渐变，无 100px 字幕条、无胶囊底板。
 * 有 subtitlePages 时按真实词边界逐字点亮（已念到 = 全亮，未念到 = 半透明），
 * 页切换时刻与旧模式同源；没有时按旁白时长均匀分页。
 */
export const FloatingSubtitle: React.FC<FloatingSubtitleProps> = ({
  narration,
  subtitlePages,
  durationFrames,
}) => {
  const frame = useCurrentFrame();
  const fadeIn = interpolate(frame, [0, 8], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const timedPages = (subtitlePages || []).filter(
    (p) => p && p.tokens.length > 0 && p.tokens.length === p.starts.length,
  );

  let content: React.ReactNode = null;
  let textLength = narration.length;
  if (timedPages.length > 0) {
    // 当前页 = 最后一页其首字已开始念；第一页未开始时不显示（等旁白开口）。
    let pageIndex = -1;
    for (let i = 0; i < timedPages.length; i += 1) {
      if (frame >= timedPages[i].starts[0]) pageIndex = i;
    }
    if (pageIndex < 0) return null;
    const page = timedPages[pageIndex];
    textLength = page.tokens.join("").length;
    content = page.tokens.map((token, i) => (
      <span
        key={i}
        style={{ opacity: frame >= page.starts[i] ? 1 : 0.45 }}
      >
        {token}
      </span>
    ));
  } else {
    const pages = splitNarrationPages(narration);
    if (pages.length === 0) return null;
    const perPage = Math.max(1, durationFrames) / pages.length;
    const pageIndex = Math.min(pages.length - 1, Math.floor(frame / perPage));
    content = pages[pageIndex];
    textLength = pages[pageIndex].length;
  }

  return (
    <>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: "26%",
          background:
            "linear-gradient(to top, rgba(8,18,28,0.52) 0%, rgba(8,18,28,0.22) 55%, transparent 100%)",
          pointerEvents: "none",
          zIndex: 8,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: "4.5%",
          bottom: "4.5%",
          maxWidth: "78%",
          fontFamily: FONT_FAMILY,
          fontSize: textLength > 26 ? 25 : textLength > 18 ? 28 : 31,
          fontWeight: 700,
          lineHeight: 1.35,
          letterSpacing: "0.03em",
          color: "#FFFFFF",
          textShadow: "0 2px 10px rgba(0,0,0,0.75), 0 0 3px rgba(0,0,0,0.6)",
          opacity: fadeIn,
          zIndex: 9,
          pointerEvents: "none",
        }}
      >
        {content}
      </div>
    </>
  );
};
