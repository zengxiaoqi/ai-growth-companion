import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { FONT_FAMILY } from "../../../theme/fonts";
import { resolveSvgItem } from "../../../utils/animation-helpers";
import type { TeachingSlide } from "../../../data/topic-video";
import { labelsOf } from "../../../stage/scene-labels";

type AnimatedSceneProps = {
  data: TeachingSlide;
  width: number;
  height: number;
};

type ArtExplanationParams = {
  steps?: string[];
  characters?: string[];
  subject?: string;
  drawingKind?: string;
};

const EXPLANATION_LABELS = labelsOf("art.explanation-card");
const DEFAULT_STEPS = EXPLANATION_LABELS.slice(0, 4);
const DEFAULT_SUBJECT = EXPLANATION_LABELS[4];
const EXAMPLE_EMOJI: Record<string, string> = {
  rainbow: "🌈",
  house: "🏠",
  tree: "🌳",
  fish: "🐟",
  cat: "🐱",
  sun: "☀️",
  butterfly: "🦋",
  generic: "🎨",
};

const toText = (value: unknown, fallback = ""): string =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;

const FlowerExample: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 320 320">
    <ellipse cx="160" cy="286" rx="104" ry="15" fill="#D7CCC8" opacity="0.35" />
    <path
      d="M160 205 Q145 242 166 282"
      fill="none"
      stroke="#388E3C"
      strokeWidth="20"
      strokeLinecap="round"
    />
    <ellipse
      cx="118"
      cy="230"
      rx="47"
      ry="21"
      fill="#6BCB77"
      transform="rotate(24 118 230)"
    />
    <ellipse
      cx="204"
      cy="248"
      rx="45"
      ry="20"
      fill="#6BCB77"
      transform="rotate(-28 204 248)"
    />
    {[0, 60, 120, 180, 240, 300].map((angle, index) => (
      <ellipse
        key={angle}
        cx="160"
        cy="92"
        rx="47"
        ry="69"
        fill={
          ["#FF6B6B", "#FF8A80", "#F06292", "#BA68C8", "#9575CD", "#FF8A80"][
            index
          ]
        }
        transform={`rotate(${angle} 160 155)`}
      />
    ))}
    <circle
      cx="160"
      cy="155"
      r="48"
      fill="#FFD43B"
      stroke="#E67E22"
      strokeWidth="5"
    />
    <circle cx="146" cy="145" r="4" fill="#8D6E63" />
    <circle cx="174" cy="145" r="4" fill="#8D6E63" />
    <path
      d="M146 169 Q160 181 174 169"
      fill="none"
      stroke="#8D6E63"
      strokeWidth="4"
      strokeLinecap="round"
    />
  </svg>
);

const characterDescriptor = (label: string) => {
  if (/兔/.test(label)) return resolveSvgItem("rabbit");
  if (/熊/.test(label)) return resolveSvgItem("bear");
  if (/猫/.test(label)) return resolveSvgItem("cat");
  if (/猴/.test(label)) return resolveSvgItem("monkey");
  return resolveSvgItem(label);
};

export const ArtExplanationCardScene: React.FC<AnimatedSceneProps> = ({
  data,
  width,
  height,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const params = (data.animationTemplate?.params || {}) as ArtExplanationParams;
  const steps = Array.isArray(params.steps)
    ? params.steps
        .map((step) => toText(step))
        .filter(Boolean)
        .slice(0, 4)
    : [];
  const safeSteps = steps.length > 0 ? steps : DEFAULT_STEPS;
  const subject = toText(params.subject, DEFAULT_SUBJECT);
  const kind = toText(params.drawingKind, "generic");
  const characterLabel = toText(params.characters?.[0], "老师");
  const character = characterDescriptor(characterLabel);
  const characterEmoji = /兔/.test(characterLabel)
    ? ""
    : /熊/.test(characterLabel)
      ? "🐻"
      : /猫/.test(characterLabel)
        ? "🐱"
        : /猴/.test(characterLabel)
          ? "🐵"
          : "🧑‍🏫";
  const entrance = spring({
    frame,
    fps,
    config: { damping: 18, stiffness: 120, mass: 0.8 },
  });
  const reveal = interpolate(entrance, [0, 1], [0.35, 1]);
  const float = Math.sin((frame / fps) * Math.PI * 1.2) * 5;
  const compact = width < 1000;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: data.bgColor,
        color: "#3B3228",
        fontFamily: FONT_FAMILY,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "absolute",
          top: height * 0.055,
          left: 0,
          right: 0,
          textAlign: "center",
          opacity: reveal,
          transform: `translateY(${interpolate(entrance, [0, 1], [18, 0])}px)`,
        }}
      >
        <div
          style={{
            fontSize: 18,
            fontWeight: 800,
            color: data.accentColor,
            letterSpacing: "0.12em",
          }}
        >
          美术小课堂 · 静态讲解
        </div>
        <div
          style={{ fontSize: compact ? 36 : 46, fontWeight: 900, marginTop: 8 }}
        >
          {data.title}
        </div>
      </div>

      <div
        style={{
          position: "absolute",
          top: height * 0.24,
          bottom: height * 0.19,
          left: width * 0.06,
          right: width * 0.06,
          display: "flex",
          gap: width * 0.035,
          opacity: reveal,
        }}
      >
        <div
          style={{
            flex: 1.05,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            gap: 13,
          }}
        >
          {safeSteps.map((step, index) => {
            return (
              <div
                key={`${index}-${step}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 14,
                  padding: compact ? "12px 16px" : "16px 20px",
                  borderRadius: 20,
                  backgroundColor: "rgba(255,255,255,0.72)",
                  border: "3px solid rgba(230,126,34,0.14)",
                }}
              >
                <div
                  style={{
                    width: 42,
                    height: 42,
                    flexShrink: 0,
                    borderRadius: "50%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: "#F3E5D8",
                    color: "#8D6E63",
                    fontSize: 22,
                    fontWeight: 900,
                  }}
                >
                  {index + 1}
                </div>
                <div style={{ fontSize: compact ? 21 : 25, fontWeight: 800 }}>
                  {step}
                </div>
              </div>
            );
          })}
        </div>

        <div
          style={{
            flex: 0.95,
            position: "relative",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              position: "absolute",
              width: "88%",
              height: "88%",
              borderRadius: 32,
              backgroundColor: "#FFFDF8",
              border: "3px solid #E4D7C5",
              boxShadow: "0 14px 34px rgba(91,70,54,0.12)",
            }}
          />
          <div
            style={{
              position: "absolute",
              top: "2%",
              left: "5%",
              zIndex: 3,
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 12px",
              borderRadius: 18,
              backgroundColor: "#FFFFFF",
              boxShadow: "0 6px 18px rgba(91,70,54,0.12)",
              transform: `translateY(${Math.sin((frame / fps) * 2.2) * 3}px) rotate(${Math.sin((frame / fps) * 2.8) * 2}deg)`,
            }}
          >
            <div
              style={{
                width: 92,
                height: 92,
                overflow: "hidden",
                fontSize: 72,
                lineHeight: "92px",
              }}
            >
              {characterEmoji ? (
                characterEmoji
              ) : (
                <svg width="100%" height="100%" viewBox="0 0 80 102">
                  <circle
                    cx="40"
                    cy="40"
                    r="36"
                    fill={character.primaryColor}
                  />
                  <ellipse
                    cx="30"
                    cy="12"
                    rx="7"
                    ry="18"
                    fill={character.primaryColor}
                  />
                  <ellipse
                    cx="50"
                    cy="12"
                    rx="7"
                    ry="18"
                    fill={character.primaryColor}
                  />
                  <circle cx="28" cy="34" r="5" fill="#FFFFFF" />
                  <circle cx="52" cy="34" r="5" fill="#FFFFFF" />
                  <circle cx="29" cy="34" r="2.8" fill="#333333" />
                  <circle cx="53" cy="34" r="2.8" fill="#333333" />
                  <path
                    d="M28 48 Q40 60 52 48"
                    fill="none"
                    stroke="#333333"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                </svg>
              )}
            </div>
            <div style={{ fontSize: 18, fontWeight: 800, color: "#795548" }}>
              你好！我是{characterLabel}
            </div>
          </div>
          <div
            style={{
              transform: `translateY(${42 + float}px)`,
              textAlign: "center",
            }}
          >
            {kind === "flower" ? (
              <FlowerExample size={Math.min(height * 0.36, width * 0.25)} />
            ) : (
              <div
                style={{
                  fontSize: Math.min(height * 0.34, width * 0.24),
                  lineHeight: 1,
                }}
              >
                {EXAMPLE_EMOJI[kind] || EXAMPLE_EMOJI.generic}
              </div>
            )}
            <div
              style={{
                marginTop: 4,
                fontSize: 22,
                fontWeight: 900,
                color: data.accentColor,
              }}
            >
              完成示例 · {subject}
            </div>
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};
