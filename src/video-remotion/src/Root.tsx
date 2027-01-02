import { Composition } from "remotion";
import { NumbersVideo } from "./compositions/NumbersVideo";
import { TopicVideo } from "./compositions/TopicVideo";
import { WhiteboardDemo } from "./compositions/WhiteboardDemo";
import { INTRO_DURATION, NUMBER_SCENE_DURATION, OUTRO_DURATION, TRANSITION_DURATION } from "./theme/animations";
import {
  CONTINUOUS_INTRO_DURATION,
  CONTINUOUS_OUTRO_DURATION,
  DEFAULT_SLIDE_DURATION,
  GENERIC_INTRO_DURATION,
  GENERIC_OUTRO_DURATION,
  GENERIC_TRANSITION_DURATION,
  DEFAULT_TOPIC_VIDEO,
} from "./data/topic-video";
import type { TeachingVideoData } from "./data/topic-video";
import {
  MATH_TEST_VIDEO,
  SCIENCE_TEST_VIDEO,
  ART_SOCIAL_TEST_VIDEO,
} from "./data/test-animation-data";
import { CHINESE_CHARACTERS_VIDEO } from "./data/chinese-characters";
import { MONKEY_VIDEO } from "./data/monkey-video";
import { WHITEBOARD_DEMO_SLIDE } from "./data/whiteboard-demo";
import { ActionPreview } from "./compositions/ActionPreview";
import { ACTION_PREVIEW_DEFAULT } from "./stage/action-preview";

// NumbersVideo: intro + 10*scene + outro - 11 transitions
// = 90 + 10*210 + 90 - 11*12 = 2148
const NUMBERS_TOTAL_FRAMES =
  INTRO_DURATION +
  10 * NUMBER_SCENE_DURATION +
  OUTRO_DURATION -
  11 * TRANSITION_DURATION;

function calcTopicVideoFrames(props: TeachingVideoData): number {
  const slideCount = props.slides.length;
  const slideFrames = props.slides.reduce(
    (sum, slide) => sum + (slide.durationFrames || DEFAULT_SLIDE_DURATION),
    0,
  );
  if (props.renderMode === "continuous") {
    // 硬切无转场重叠：1.5s 片头 + 旁白段 + 1.5s 片尾。
    return CONTINUOUS_INTRO_DURATION + slideFrames + CONTINUOUS_OUTRO_DURATION;
  }
  const transitionCount = slideCount + 1;
  return (
    GENERIC_INTRO_DURATION +
    slideFrames +
    GENERIC_OUTRO_DURATION -
    transitionCount * GENERIC_TRANSITION_DURATION
  );
}

export const RemotionRoot = () => {
  return (
    <>
      <Composition
        id="ActionPreview"
        component={ActionPreview}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ slide: ACTION_PREVIEW_DEFAULT }}
        calculateMetadata={async ({ props }) => ({
          durationInFrames: Math.max(30, props.slide?.durationFrames || 240),
          props,
        })}
      />
      <Composition
        id="TopicVideo"
        component={TopicVideo}
        fps={30}
        width={1280}
        height={720}
        defaultProps={DEFAULT_TOPIC_VIDEO}
        calculateMetadata={async ({ props }) => ({
          durationInFrames: calcTopicVideoFrames(props),
          props,
        })}
      />

      <Composition
        id="WhiteboardDemo"
        component={WhiteboardDemo}
        fps={30}
        width={1280}
        height={720}
        durationInFrames={WHITEBOARD_DEMO_SLIDE.durationFrames || 840}
        defaultProps={{ data: WHITEBOARD_DEMO_SLIDE }}
      />

      <Composition
        id="NumbersVideo"
        component={NumbersVideo}
        durationInFrames={NUMBERS_TOTAL_FRAMES}
        fps={30}
        width={1280}
        height={720}
        defaultProps={{}}
      />

      {/* Preview compositions for testing animated scenes in Remotion Studio */}
      <Composition
        id="TestMathVideo"
        component={TopicVideo}
        fps={30}
        width={1280}
        height={720}
        defaultProps={MATH_TEST_VIDEO}
        calculateMetadata={async ({ props }) => ({
          durationInFrames: calcTopicVideoFrames(props),
          props,
        })}
      />
      <Composition
        id="TestScienceVideo"
        component={TopicVideo}
        fps={30}
        width={1280}
        height={720}
        defaultProps={SCIENCE_TEST_VIDEO}
        calculateMetadata={async ({ props }) => ({
          durationInFrames: calcTopicVideoFrames(props),
          props,
        })}
      />
      <Composition
        id="ChineseCharactersVideo"
        component={TopicVideo}
        fps={30}
        width={1280}
        height={720}
        defaultProps={CHINESE_CHARACTERS_VIDEO}
        calculateMetadata={async ({ props }) => ({
          durationInFrames: calcTopicVideoFrames(props),
          props,
        })}
      />

      <Composition
        id="TestArtSocialVideo"
        component={TopicVideo}
        fps={30}
        width={1280}
        height={720}
        defaultProps={ART_SOCIAL_TEST_VIDEO}
        calculateMetadata={async ({ props }) => ({
          durationInFrames: calcTopicVideoFrames(props),
          props,
        })}
      />

      <Composition
        id="MonkeyVideo"
        component={TopicVideo}
        fps={30}
        width={1280}
        height={720}
        defaultProps={MONKEY_VIDEO}
        calculateMetadata={async ({ props }) => ({
          durationInFrames: calcTopicVideoFrames(props),
          props,
        })}
      />

    </>
  );
};
