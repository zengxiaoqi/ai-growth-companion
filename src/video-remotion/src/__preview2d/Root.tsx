import { Composition } from "remotion";
import { PuppetPreview } from "./PuppetPreview";
import { WALK_PREVIEW, CLIMB_PREVIEW, SPEAK_PREVIEW, DRIBBLE_PREVIEW, POINT_PREVIEW, ENSEMBLE_PREVIEW, LIFT_PREVIEW, MOOD_ARC_PREVIEW, FOCUS_PROP_PREVIEW, SIT_PREVIEW, SIT_SEQUENCE_PREVIEW } from "./fixtures";

/**
 * 2D 角色预览入口（仅本地抽帧验收用）。
 * 用法：REMOTION_ENTRY=src/__preview2d/index.ts npx remotion still PuppetWalkPreview out/walk-40.png --frame=40
 */
export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="PuppetWalkPreview"
        component={PuppetPreview}
        durationInFrames={90}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: WALK_PREVIEW }}
      />
      <Composition
        id="PuppetClimbPreview"
        component={PuppetPreview}
        durationInFrames={120}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: CLIMB_PREVIEW }}
      />
      <Composition
        id="PuppetSpeakPreview"
        component={PuppetPreview}
        durationInFrames={90}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: SPEAK_PREVIEW }}
      />
      <Composition
        id="PuppetDribblePreview"
        component={PuppetPreview}
        durationInFrames={96}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: DRIBBLE_PREVIEW }}
      />
      <Composition
        id="PuppetPointPreview"
        component={PuppetPreview}
        durationInFrames={90}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: POINT_PREVIEW, withPointProp: true }}
      />
      <Composition
        id="PuppetEnsemblePreview"
        component={PuppetPreview}
        durationInFrames={90}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: ENSEMBLE_PREVIEW }}
      />
      <Composition
        id="PuppetLiftPreview"
        component={PuppetPreview}
        durationInFrames={180}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: LIFT_PREVIEW, withCarryProp: true }}
      />
      <Composition
        id="PuppetMoodArcPreview"
        component={PuppetPreview}
        durationInFrames={120}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: MOOD_ARC_PREVIEW }}
      />
      <Composition
        id="PuppetSitSeamPreview"
        component={PuppetPreview}
        durationInFrames={120}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: SIT_SEQUENCE_PREVIEW }}
      />
      <Composition
        id="PuppetSitPreview"
        component={PuppetPreview}
        durationInFrames={120}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: SIT_PREVIEW }}
      />
      <Composition
        id="PuppetFocusPropPreview"
        component={PuppetPreview}
        durationInFrames={90}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: FOCUS_PROP_PREVIEW, withFocusProp: true }}
      />
    </>
  );
};
