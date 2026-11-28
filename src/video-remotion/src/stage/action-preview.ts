import type { TeachingSlide } from "../data/topic-video";

/** ActionPreview 的默认 slide：action.show，仅供 Studio 里打开时有东西可看 */
export const ACTION_PREVIEW_DEFAULT: TeachingSlide = {
  title: "认识小老虎",
  bgColor: "#FFFFFF",
  accentColor: "#FF8A3D",
  layout: "hero",
  narration: "小老虎身上有黑色的条纹。它的尾巴又粗又长。",
  durationFrames: 240,
  animationTemplate: {
    id: "action.show",
    params: {
      theme: "forest",
      camera: "push-in",
      subjects: [{ name: "老虎", emoji: "🐯" }],
      features: ["黑色条纹", "长长尾巴", "尖尖牙齿"],
    },
  },
};
