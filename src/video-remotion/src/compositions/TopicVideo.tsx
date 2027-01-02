import React from "react";
import {
  AbsoluteFill,
  Sequence,
  staticFile,
  useVideoConfig,
} from "remotion";
import { TransitionSeries, linearTiming } from "@remotion/transitions";
import { fade } from "@remotion/transitions/fade";
import { slide as slideTransition } from "@remotion/transitions/slide";
import { Audio } from "@remotion/media";
import {
  CONTINUOUS_INTRO_DURATION,
  CONTINUOUS_OUTRO_DURATION,
  DEFAULT_SLIDE_DURATION,
  GENERIC_INTRO_DURATION,
  GENERIC_OUTRO_DURATION,
  GENERIC_TRANSITION_DURATION,
} from "../data/topic-video";
import type { TeachingVideoData } from "../data/topic-video";
import { GenericIntroScene } from "../scenes/GenericIntroScene";
import { SlideScene } from "../scenes/SlideScene";
import { BlenderFrameScene } from "../scenes/BlenderFrameScene";
import { GenericOutroScene } from "../scenes/GenericOutroScene";
import {
  ContinuousScene,
  ContinuousTitleScene,
} from "../scenes/continuous/ContinuousScene";
import { SlideNarrationAudio } from "../components/SlideNarrationAudio";

type TopicVideoProps = TeachingVideoData;

const slideDuration = (slide: TeachingVideoData["slides"][number]) =>
  slide.durationFrames || DEFAULT_SLIDE_DURATION;

/** 旧页模型：TransitionSeries + fade/slide 页间转场（回退路径，行为不变）。 */
const SlidesTopicVideo: React.FC<TopicVideoProps> = ({
  title,
  subtitle,
  introBg,
  outroBg,
  slides,
}) => (
  <TransitionSeries>
    <TransitionSeries.Sequence durationInFrames={GENERIC_INTRO_DURATION}>
      <GenericIntroScene title={title} subtitle={subtitle} bgColor={introBg} />
    </TransitionSeries.Sequence>

    <TransitionSeries.Transition
      presentation={fade()}
      timing={linearTiming({ durationInFrames: GENERIC_TRANSITION_DURATION })}
    />

    {slides.map((slide, i) => (
      <React.Fragment key={i}>
        <TransitionSeries.Sequence durationInFrames={slideDuration(slide)}>
          {slide.blenderFrames ? (
            <BlenderFrameScene data={slide} />
          ) : (
            <SlideScene data={slide} index={i} />
          )}
          <SlideNarrationAudio narrationSrc={slide.narrationSrc} />
        </TransitionSeries.Sequence>

        {i < slides.length - 1 && (
          <TransitionSeries.Transition
            presentation={slideTransition({ direction: "from-right" })}
            timing={linearTiming({ durationInFrames: GENERIC_TRANSITION_DURATION })}
          />
        )}
      </React.Fragment>
    ))}

    <TransitionSeries.Transition
      presentation={fade()}
      timing={linearTiming({ durationInFrames: GENERIC_TRANSITION_DURATION })}
    />

    <TransitionSeries.Sequence durationInFrames={GENERIC_OUTRO_DURATION}>
      <GenericOutroScene slides={slides} bgColor={outroBg} />
    </TransitionSeries.Sequence>
  </TransitionSeries>
);

/**
 * 镜头制连续模式：Sequence 硬切，无页间转场；片头/片尾 1.5s 电影化叠字；
 * 每段旁白内部再切 2–4 秒镜头（ContinuousScene 内完成）。
 * 旁白音频与 slides 模式完全同源同位（每段 Sequence 起点）。
 */
const ContinuousTopicVideo: React.FC<TopicVideoProps> = ({
  title,
  subtitle,
  introBg,
  outroBg,
  slides,
}) => {
  let cursor = CONTINUOUS_INTRO_DURATION;
  const placements = slides.map((slide) => {
    const from = cursor;
    const duration = slideDuration(slide);
    cursor += duration;
    return { slide, from, duration };
  });

  return (
    <>
      <Sequence from={0} durationInFrames={CONTINUOUS_INTRO_DURATION}>
        <ContinuousTitleScene
          title={title}
          subtitle={subtitle}
          slide={slides[0]}
          bgColor={introBg}
          variant="intro"
          durationFrames={CONTINUOUS_INTRO_DURATION}
        />
      </Sequence>

      {placements.map(({ slide, from, duration }, i) => (
        <Sequence key={i} from={from} durationInFrames={duration}>
          {slide.blenderFrames ? (
            <BlenderFrameScene data={slide} chrome="continuous" />
          ) : (
            <ContinuousScene data={slide} index={i} durationFrames={duration} />
          )}
          <SlideNarrationAudio narrationSrc={slide.narrationSrc} />
        </Sequence>
      ))}

      <Sequence from={cursor} durationInFrames={CONTINUOUS_OUTRO_DURATION}>
        <ContinuousTitleScene
          title={title}
          subtitle={subtitle}
          slide={slides[slides.length - 1]}
          bgColor={outroBg}
          variant="outro"
          durationFrames={CONTINUOUS_OUTRO_DURATION}
        />
      </Sequence>
    </>
  );
};

export const TopicVideo: React.FC<TopicVideoProps> = (props) => {
  const { fps, durationInFrames } = useVideoConfig();
  const hasNarration = props.slides.some((s) => s.narrationSrc);

  const bgMusicVolume = (f: number) => {
    const fadeInEnd = fps * 1.5;
    const fadeOutStart = durationInFrames - fps;
    const baseVolume = hasNarration ? 0.08 : 0.25;
    if (f < fadeInEnd) return (f / fadeInEnd) * baseVolume;
    if (f > fadeOutStart) return ((durationInFrames - f) / fps) * baseVolume;
    return baseVolume;
  };

  return (
    <AbsoluteFill>
      {/* Background music: opt-in via REMOTION_BG_MUSIC=on env var.
         Disabled by default so headless renders never crash on a missing file. */}
      {process.env["REMOTION_BG_MUSIC"] === "on" && (
        <Audio src={staticFile("bg-music.mp3")} loop volume={bgMusicVolume} />
      )}

      {props.renderMode === "continuous" ? (
        <ContinuousTopicVideo {...props} />
      ) : (
        <SlidesTopicVideo {...props} />
      )}
    </AbsoluteFill>
  );
};
