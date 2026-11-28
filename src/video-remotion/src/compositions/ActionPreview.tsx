import React from "react";
import { AnimatedSceneRouter } from "../scenes/animated/AnimatedSceneRouter";
import type { TeachingSlide } from "../data/topic-video";

/**
 * 单场景预览：把一张 slide 直接交给 AnimatedSceneRouter，1080p。
 * 用于 `remotion still ActionPreview --props=<slide.json>` 抽帧验收 action.* 模板，
 * 不进入任何生产渲染路径。
 */
export type ActionPreviewProps = { slide: TeachingSlide };

export const ActionPreview: React.FC<ActionPreviewProps> = ({ slide }) => (
  <AnimatedSceneRouter data={slide} />
);
