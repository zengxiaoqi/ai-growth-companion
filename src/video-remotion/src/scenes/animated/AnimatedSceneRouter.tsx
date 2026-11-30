import React from "react";
import { useVideoConfig } from "remotion";
import type { TeachingSlide, AnimationTemplateId } from "../../data/topic-video";
import { CountingObjectsScene } from "../animated/math/CountingObjectsScene";
import { ShapeBuilderScene } from "../animated/math/ShapeBuilderScene";
import { NumberLineScene } from "../animated/math/NumberLineScene";
import { AbacusScene } from "../animated/math/AbacusScene";
import { TeachingWhiteboardScene } from "../animated/TeachingWhiteboardScene";
import { CharacterStrokeScene } from "../animated/language/CharacterStrokeScene";
import { WordRevealScene } from "../animated/language/WordRevealScene";
import { StorySceneScene } from "../animated/language/StorySceneScene";
import { WhiteboardStoryScene } from "../animated/language/WhiteboardStoryScene";
import { SeasonsCycleScene } from "../animated/science/SeasonsCycleScene";
import { WaterCycleScene } from "../animated/science/WaterCycleScene";
import { RainbowScene } from "../animated/science/RainbowScene";
import { LightRefractionScene } from "../animated/science/LightRefractionScene";
import { PlantGrowthScene } from "../animated/science/PlantGrowthScene";
import { ScienceConceptCardScene } from "../animated/science/ScienceConceptCardScene";
import { DayNightCycleScene } from "../animated/science/DayNightCycleScene";
import { ColorMixingScene } from "../animated/art/ColorMixingScene";
import { DrawingStepsScene } from "../animated/art/DrawingStepsScene";
import { ArtWhiteboardDemoScene } from "../animated/art/ArtWhiteboardDemoScene";
import { ArtExplanationCardScene } from "../animated/art/ArtExplanationCardScene";
import { EmotionFacesScene } from "../animated/social/EmotionFacesScene";
import { DailyRoutineScene } from "../animated/social/DailyRoutineScene";
import { makeActionScene } from "../animated/action/ActionScene";
import { HeroLayout } from "../SlideScene";
import {
  capabilityOf,
  hasSemantics,
  missingCapabilities,
  semanticsOfContractView,
} from "../../stage/contract-capabilities";

type RouterProps = {
  data: TeachingSlide;
};

const SCENE_MAP: Record<AnimationTemplateId, React.FC<{ data: TeachingSlide; width: number; height: number }>> = {
  "math.counting-objects": CountingObjectsScene,
  "math.shape-builder": ShapeBuilderScene,
  "math.number-line": NumberLineScene,
  "math.abacus": AbacusScene,
  "math.whiteboard-explain": TeachingWhiteboardScene,
  "language.character-stroke": CharacterStrokeScene,
  "language.word-reveal": WordRevealScene,
  "language.story-scene": StorySceneScene,
  "language.whiteboard-story": WhiteboardStoryScene,
  "science.water-cycle": WaterCycleScene,
  "science.day-night-cycle": DayNightCycleScene,
  "science.plant-growth": PlantGrowthScene,
  "science.seasons-cycle": SeasonsCycleScene,
  "science.rainbow": RainbowScene,
  "science.light-refraction": LightRefractionScene,
  "science.concept-card": ScienceConceptCardScene,
  "science.whiteboard-process": TeachingWhiteboardScene,
  "art.color-mixing": ColorMixingScene,
  "art.drawing-steps": DrawingStepsScene,
  "art.explanation-card": ArtExplanationCardScene,
  "art.whiteboard-demo": ArtWhiteboardDemoScene,
  "social.emotion-faces": EmotionFacesScene,
  "social.daily-routine": DailyRoutineScene,
  // 通用教学动作模板：按"展示/对比/数数…"划分而不是按主题，任何主题都能套用
  "action.show": makeActionScene("show"),
  "action.compare": makeActionScene("compare"),
  "action.count": makeActionScene("count"),
  "action.classify": makeActionScene("classify"),
  "action.steps": makeActionScene("steps"),
  "action.cause-effect": makeActionScene("cause-effect"),
  "action.change": makeActionScene("change"),
  "action.quiz": makeActionScene("quiz"),
  "action.recap": makeActionScene("recap"),
  "action.track": makeActionScene("track"),
};

export const isKnownAnimationTemplate = (templateId: string): templateId is AnimationTemplateId =>
  Object.prototype.hasOwnProperty.call(SCENE_MAP, templateId);

export const AnimatedSceneRouter: React.FC<RouterProps> = ({ data }) => {
  const { width, height } = useVideoConfig();
  const templateId = data.animationTemplate?.id;

  if (!templateId || !SCENE_MAP[templateId]) {
    return <HeroLayout data={data} />;
  }
  if (templateId === "language.whiteboard-story" && !data.whiteboard) {
    return <HeroLayout data={data} />;
  }

  // 契约只交给"声明了消费能力且能全部兑现"的组件。后端仲裁已经做过同一判断；
  // 这里再挡一次，是为了让主题视频（不经过后端仲裁）也不会把契约传给画不出的模板。
  const semantics = semanticsOfContractView(data.contract);
  if (hasSemantics(semantics)) {
    const capability = capabilityOf(templateId);
    if (!capability || missingCapabilities(capability, semantics).length > 0) {
      return <HeroLayout data={{ ...data, contract: undefined }} />;
    }
  }
  const SceneComponent = SCENE_MAP[templateId];
  const sceneData = capabilityOf(templateId) ? data : { ...data, contract: undefined };
  return <SceneComponent data={sceneData} width={width} height={height} />;
};
