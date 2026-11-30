import React from "react";
import { interpolate, spring } from "remotion";
import { SPRING_CONFIGS } from "../theme/animations";
import { PALETTE } from "../theme/colors";
import { FONT_FAMILY, FONT_SIZES } from "../theme/fonts";

/**
 * 模板自带的屏幕字（onScreenText）。
 *
 * 动态课程成片底部常驻一条旁白字幕条：bottom 36px + 两行 40px 字 + 内边距，
 * 约占画面底部 0.2H。模板屏幕字以前画在 0.06H~0.1H，整条被黑底压住，
 * QA 两轮判"屏幕文字几乎不可读"。位置统一由这里给出，所有模板共用同一安全线；
 * 出字节奏（30 帧后才淡入）保持不变。
 */
export const SCENE_CAPTION_BOTTOM_RATIO = 0.21;

export const SceneCaption: React.FC<{
  text?: string;
  height: number;
  frame: number;
  fps: number;
}> = ({ text, height, frame, fps }) => {
  if (!text) return null;
  return (
    <div
      style={{
        position: "absolute",
        bottom: height * SCENE_CAPTION_BOTTOM_RATIO,
        width: "100%",
        padding: "0 8%",
        boxSizing: "border-box",
        textAlign: "center",
        fontFamily: FONT_FAMILY,
        fontSize: FONT_SIZES.label,
        fontWeight: 700,
        color: PALETTE.dark,
        textShadow: "0 2px 10px rgba(255,255,255,0.85)",
        opacity: interpolate(
          spring({ frame, fps, config: SPRING_CONFIGS.smooth, delay: 30 }),
          [0, 1],
          [0, 0.95],
        ),
        zIndex: 2,
      }}
    >
      {text}
    </div>
  );
};