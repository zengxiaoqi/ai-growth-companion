import { Composition } from "remotion";
import { ThreeStagePreview } from "./ThreeStagePreview";
import { ThreeStageRaw } from "./ThreeStageRaw";
import { BlenderLessonPreview } from "./BlenderLessonPreview";
import { SLIDE_PREVIEW, SLIDE_GUEST_PREVIEW, SLIDE_GUEST_WORLD, DRIBBLE_PREVIEW, DRIBBLE_GUESTS_PREVIEW, PLAYGROUND_WORLD, BLENDER_AB_SLIDE, BLENDER_AB_DRIBBLE } from "./fixtures";

/**
 * 3D 舞台预览入口（仅本地抽帧验收用，不参与线上渲染）。
 * 用法：REMOTION_ENTRY=src/__preview3d/index.ts npx remotion still ThreeSlidePreview out/slide-30.png --frame=30
 */
export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="ThreeSlidePreview"
        component={ThreeStagePreview}
        durationInFrames={96}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: SLIDE_PREVIEW }}
      />
      <Composition
        id="ThreeSlideGuestPreview"
        component={ThreeStagePreview}
        durationInFrames={120}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: SLIDE_GUEST_PREVIEW, world: SLIDE_GUEST_WORLD }}
      />
      <Composition
        id="ThreeDribblePreview"
        component={ThreeStagePreview}
        durationInFrames={96}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: DRIBBLE_PREVIEW }}
      />
      <Composition
        id="ThreeDribbleGuestsPreview"
        component={ThreeStagePreview}
        durationInFrames={120}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: DRIBBLE_GUESTS_PREVIEW, world: PLAYGROUND_WORLD }}
      />

      {/* P0 A/B: same action, same camera, no overlays. */}
      <Composition
        id="BlenderABSlide"
        component={ThreeStageRaw}
        durationInFrames={90}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: BLENDER_AB_SLIDE }}
      />
      <Composition
        id="BlenderABDribble"
        component={ThreeStageRaw}
        durationInFrames={96}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ scene: BLENDER_AB_DRIBBLE }}
      />

      {/* P0 composition: Blender preview + real Edge TTS + timed subtitle. */}
      <Composition
        id="BlenderLessonPreview"
        component={BlenderLessonPreview}
        durationInFrames={90}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{
          video: "blender/bear-slide-preview.mp4",
          audio: "blender/tts-slide.mp3",
          title: "小熊滑滑梯",
          subtitle: "小熊滑滑梯，慢慢停下来。",
          subtitleFromFrame: 3,
          subtitleToFrame: 85,
        }}
      />
    </>
  );
};

export default RemotionRoot;
