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
 * 连续模式字幕（2027-01-02 融合样片样式，用户认可后移植）：
 * 居中单行短句 + 半透明深蓝灰小胶囊 rgba(10,26,38,0.45)（非纯黑），
 * 26px 字、高 48px（720p 的 6.7%）、贴底 18px、圆角 14px，不挡画面主体；
 * 页切换 0.25s 淡入淡出弱化存在感（小孩不关注字幕）。
 * 有 subtitlePages 时按真实词边界逐字点亮（已念到 = 全亮，未念到 = 半透明），
 * 页切换时刻与旧模式同源；没有时按旁白时长均匀分页（每页 ≤18 字）。
 */
export const FloatingSubtitle: React.FC<FloatingSubtitleProps> = ({
  narration,
  subtitlePages,
  durationFrames,
}) => {
  const frame = useCurrentFrame();

  const timedPages = (subtitlePages || []).filter(
    (p) => p && p.tokens.length > 0 && p.tokens.length === p.starts.length,
  );

  let content: React.ReactNode = null;
  let textLength = narration.length;
  let pageStart = 0;
  let pageEnd = Math.max(1, durationFrames);
  if (timedPages.length > 0) {
    // 当前页 = 最后一页其首字已开始念；第一页未开始时不显示（等旁白开口）。
    let pageIndex = -1;
    for (let i = 0; i < timedPages.length; i += 1) {
      if (frame >= timedPages[i].starts[0]) pageIndex = i;
    }
    if (pageIndex < 0) return null;
    const page = timedPages[pageIndex];
    pageStart = page.starts[0];
    pageEnd =
      pageIndex + 1 < timedPages.length
        ? timedPages[pageIndex + 1].starts[0]
        : Math.max(pageStart + 1, durationFrames);
    textLength = page.tokens.join("").length;
    content = page.tokens.map((token, i) => (
      <span
        key={i}
        style={{ opacity: frame >= page.starts[i] ? 1 : 0.55 }}
      >
        {token}
      </span>
    ));
  } else {
    const pages = splitNarrationPages(narration);
    if (pages.length === 0) return null;
    const perPage = Math.max(1, durationFrames) / pages.length;
    const pageIndex = Math.min(pages.length - 1, Math.floor(frame / perPage));
    pageStart = Math.floor(pageIndex * perPage);
    pageEnd = Math.floor((pageIndex + 1) * perPage);
    content = pages[pageIndex];
    textLength = pages[pageIndex].length;
  }

  // 0.25s（30fps ≈ 8 帧）淡入淡出，与融合样片一致；页太短时自动收窄不溢出。
  const fadeFrames = Math.max(
    1,
    Math.min(8, Math.floor((pageEnd - pageStart) / 3)),
  );
  const opacity =
    pageEnd - pageStart >= 4
      ? interpolate(
          frame,
          [pageStart, pageStart + fadeFrames, pageEnd - fadeFrames, pageEnd],
          [0, 1, 1, 0],
          { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
        )
      : 1;
  // 单行不换行：26px 为基准，长句按可用宽（1280 的 92% 减内边距）等比缩小。
  const fontSize = Math.max(
    18,
    Math.min(26, Math.floor(1140 / Math.max(1, textLength))),
  );

  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 18,
        display: "flex",
        justifyContent: "center",
        pointerEvents: "none",
        zIndex: 9,
        opacity,
      }}
    >
      <div
        style={{
          maxWidth: "92%",
          height: 48,
          display: "flex",
          alignItems: "center",
          padding: "0 18px",
          borderRadius: 14,
          background: "rgba(10,26,38,0.45)",
          fontFamily: FONT_FAMILY,
          fontSize,
          fontWeight: 700,
          lineHeight: 1,
          letterSpacing: "0.02em",
          whiteSpace: "nowrap",
          overflow: "hidden",
          color: "#FFFFFF",
          textShadow: "0 1px 4px rgba(0,0,0,0.55)",
        }}
      >
        {content}
      </div>
    </div>
  );
};
