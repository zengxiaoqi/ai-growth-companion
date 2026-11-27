import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { BackgroundBubbles } from "../../../components/BackgroundBubbles";
import { SPRING_CONFIGS } from "../../../theme/animations";
import { PALETTE } from "../../../theme/colors";
import { FONT_FAMILY, FONT_SIZES } from "../../../theme/fonts";
import { getDiscreteHopState, hopArc } from "../../../utils/animation-helpers";
import { renderCharacter } from "../language/StorySceneScene";
import type { TeachingSlide } from "../../../data/topic-video";

type Props = {
  data: TeachingSlide;
  width: number;
  height: number;
};

/* ---- SVG Number Line Background ---- */
const SvgNumberLineBg: React.FC<{ lineStartX: number; lineY: number; lineLen: number; reveal: number }> = ({
  lineStartX, lineY, lineLen, reveal,
}) => (
  <svg style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 1 }}>
    <defs>
      <linearGradient id="lineGrad" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stopColor="#667EEA" stopOpacity="0.3" />
        <stop offset="50%" stopColor="#764BA2" stopOpacity="0.3" />
        <stop offset="100%" stopColor="#F093FB" stopOpacity="0.3" />
      </linearGradient>
      <filter id="lineGlow">
        <feGaussianBlur stdDeviation="3" result="blur" />
        <feMerge>
          <feMergeNode in="blur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
    </defs>
    {/* Glow background line */}
    <rect
      x={lineStartX - 4}
      y={lineY - 6}
      width={reveal + 8}
      height={12}
      rx={6}
      fill="url(#lineGrad)"
    />
    {/* Main line */}
    <rect
      x={lineStartX}
      y={lineY - 2}
      width={reveal}
      height={4}
      rx={2}
      fill={PALETTE.dark}
      opacity={0.5}
    />
    {/* Arrow at end */}
    {reveal >= lineLen - 5 && (
      <polygon
        points={`${lineStartX + lineLen},${lineY} ${lineStartX + lineLen - 12},${lineY - 8} ${lineStartX + lineLen - 12},${lineY + 8}`}
        fill={PALETTE.dark}
        opacity={0.5}
      />
    )}
    {/* Start arrow */}
    {reveal > 10 && (
      <polygon
        points={`${lineStartX},${lineY} ${lineStartX + 12},${lineY - 8} ${lineStartX + 12},${lineY + 8}`}
        fill={PALETTE.dark}
        opacity={0.4}
      />
    )}
  </svg>
);

/* ---- SVG Tick Mark ---- */
const SvgTick: React.FC<{
  x: number;
  lineY: number;
  isHighlighted: boolean;
  color: string;
  opacity: number;
}> = ({ x, lineY, isHighlighted, color, opacity }) => (
  <svg style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 2 }}>
    <rect
      x={x - 1.5}
      y={lineY - 10}
      width={3}
      height={24}
      rx={1}
      fill={isHighlighted ? color : PALETTE.dark}
      opacity={opacity * (isHighlighted ? 1 : 0.4)}
    />
  </svg>
);

/* ---- SVG Glowing Highlight Circle ---- */
const SvgGlowCircle: React.FC<{
  x: number;
  lineY: number;
  color: string;
  opacity: number;
  scale: number;
}> = ({ x, lineY, color, opacity, scale }) => (
  <div style={{
    position: "absolute",
    left: x - 24,
    top: lineY - 24,
    width: 48,
    height: 48,
    opacity,
    transform: `scale(${scale})`,
  }}>
    <svg width="48" height="48" viewBox="0 0 48 48">
      <defs>
        <radialGradient id="glowGrad" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={color} stopOpacity="0.4" />
          <stop offset="70%" stopColor={color} stopOpacity="0.15" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="24" cy="24" r="22" fill="url(#glowGrad)" />
      <circle cx="24" cy="24" r="20" fill="none" stroke={color} strokeWidth="3" opacity="0.7" />
    </svg>
  </div>
);

/* ---- SVG Hopping Frog Character ---- */
const SvgHoppingFrog: React.FC<{
  x: number;
  y: number;
  size: number;
}> = ({ x, y, size }) => (
  <div style={{
    position: "absolute",
    left: x - size / 2,
    top: y - size / 2,
    zIndex: 3,
  }}>
    <svg width={size} height={size} viewBox="0 0 80 80">
      <defs>
        <radialGradient id="frogGrad" cx="45%" cy="40%" r="55%">
          <stop offset="0%" stopColor="#81C784" />
          <stop offset="100%" stopColor="#4CAF50" />
        </radialGradient>
        <filter id="frogShadow">
          <feDropShadow dx="1" dy="2" stdDeviation="2" floodOpacity="0.2" />
        </filter>
      </defs>
      {/* Body */}
      <ellipse cx="40" cy="48" rx="28" ry="24" fill="url(#frogGrad)" filter="url(#frogShadow)" />
      {/* Head */}
      <circle cx="40" cy="30" r="20" fill="url(#frogGrad)" />
      {/* Eyes (bulging) */}
      <circle cx="30" cy="22" r="10" fill="#E8F5E9" />
      <circle cx="50" cy="22" r="10" fill="#E8F5E9" />
      <circle cx="31" cy="21" r="5" fill="#333" />
      <circle cx="51" cy="21" r="5" fill="#333" />
      <circle cx="32.5" cy="19.5" r="2" fill="#fff" />
      <circle cx="52.5" cy="19.5" r="2" fill="#fff" />
      {/* Smile */}
      <path d="M30 36 Q40 44 50 36" stroke="#2E7D32" strokeWidth="2.5" fill="none" strokeLinecap="round" />
      {/* Cheeks */}
      <circle cx="24" cy="34" r="5" fill="#F48FB1" opacity="0.4" />
      <circle cx="56" cy="34" r="5" fill="#F48FB1" opacity="0.4" />
      {/* Legs */}
      <ellipse cx="24" cy="65" rx="8" ry="5" fill="#4CAF50" />
      <ellipse cx="56" cy="65" rx="8" ry="5" fill="#4CAF50" />
    </svg>
  </div>
);

const SvgHoppingRabbit: React.FC<{
  x: number;
  y: number;
  size: number;
}> = ({ x, y, size }) => (
  <div style={{
    position: "absolute",
    left: x - size / 2,
    top: y - size / 2,
    zIndex: 3,
  }}>
    <svg width={size} height={size} viewBox="0 0 80 80">
      <ellipse cx="40" cy="55" rx="24" ry="18" fill="#F5F5F5" stroke="#E0E0E0" strokeWidth="2" />
      <ellipse cx="29" cy="18" rx="7" ry="17" fill="#F5F5F5" stroke="#E0E0E0" strokeWidth="2" />
      <ellipse cx="51" cy="18" rx="7" ry="17" fill="#F5F5F5" stroke="#E0E0E0" strokeWidth="2" />
      <ellipse cx="29" cy="18" rx="3" ry="11" fill="#F8BBD0" />
      <ellipse cx="51" cy="18" rx="3" ry="11" fill="#F8BBD0" />
      <circle cx="40" cy="39" r="20" fill="#FAFAFA" stroke="#E0E0E0" strokeWidth="2" />
      <circle cx="33" cy="35" r="3" fill="#333" />
      <circle cx="47" cy="35" r="3" fill="#333" />
      <ellipse cx="40" cy="43" rx="3" ry="2" fill="#F48FB1" />
      <path d="M35 48 Q40 53 45 48" stroke="#555" strokeWidth="2" fill="none" strokeLinecap="round" />
      <circle cx="25" cy="63" r="7" fill="#FAFAFA" />
      <circle cx="55" cy="63" r="7" fill="#FAFAFA" />
    </svg>
  </div>
);

const SvgAppleToken: React.FC<{ size: number; removed: boolean }> = ({ size, removed }) => (
  <svg width={size} height={size} viewBox="0 0 80 80">
    <ellipse cx="40" cy="45" rx="27" ry="29" fill="#E53935" />
    <ellipse cx="30" cy="34" rx="7" ry="5" fill="#FF8A80" transform="rotate(-20 30 34)" />
    <path d="M40 18 Q43 8 50 12" fill="none" stroke="#4A7C2E" strokeWidth="4" strokeLinecap="round" />
    <ellipse cx="49" cy="15" rx="8" ry="5" fill="#66BB6A" transform="rotate(25 49 15)" />
    {removed && <path d="M18 22 L62 66" stroke="#37474F" strokeWidth="6" strokeLinecap="round" />}
  </svg>
);

const AppleSubtractionScene: React.FC<{
  data: TeachingSlide;
  width: number;
  height: number;
  startNum: number;
  endNum: number;
  title: string;
}> = ({ data, width, height, startNum, endNum, title }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const removedTotal = Math.max(0, startNum - endNum);
  const removalStart = 30;
  const framesPerRemoval = Math.max(12, Math.round(fps * 0.75));
  const removedCount = Math.min(
    removedTotal,
    Math.max(0, Math.floor((frame - removalStart) / framesPerRemoval) + (frame >= removalStart ? 1 : 0)),
  );
  const arrivalFrame = removalStart + Math.max(0, removedTotal - 1) * framesPerRemoval + 12;
  const resultEntrance = spring({
    frame: Math.max(0, frame - arrivalFrame),
    fps,
    config: SPRING_CONFIGS.bouncy,
  });
  const resultOpacity = interpolate(
    frame,
    [arrivalFrame, arrivalFrame + fps * 0.3],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const spacing = Math.min(150, (width - 280) / Math.max(1, startNum - 1));
  const appleSize = startNum > 6 ? 78 : 96;
  const startX = width / 2 - ((startNum - 1) * spacing) / 2;
  const status = frame < removalStart
    ? `先数出 ${startNum} 个苹果`
    : removedCount < removedTotal
      ? `拿走 ${removedCount} 个，还剩 ${startNum - removedCount} 个`
      : `拿走 ${removedTotal} 个，还剩 ${endNum} 个苹果`;

  return (
    <AbsoluteFill style={{ backgroundColor: data.bgColor, overflow: "hidden" }}>
      <BackgroundBubbles width={width} height={height} />
      <div style={{
        position: "absolute",
        top: 38,
        width: "100%",
        textAlign: "center",
        fontFamily: FONT_FAMILY,
        fontSize: 52,
        fontWeight: 900,
        color: data.accentColor,
      }}>
        {title}
      </div>
      <div style={{
        position: "absolute",
        top: 112,
        width: "100%",
        textAlign: "center",
        fontFamily: FONT_FAMILY,
        fontSize: 27,
        fontWeight: 700,
        color: "#546E7A",
      }}>
        拿走一些，数一数还剩几个
      </div>
      <div style={{
        position: "absolute",
        left: 70,
        right: 70,
        top: 188,
        height: 236,
        borderRadius: 36,
        background: "rgba(255,255,255,0.88)",
        border: "5px solid rgba(77,171,247,0.24)",
        boxShadow: "0 16px 36px rgba(55,71,79,0.12)",
      }} />
      {Array.from({ length: startNum }).map((_, index) => {
        const appear = spring({ frame: Math.max(0, frame - 8 - index * 4), fps, config: SPRING_CONFIGS.snappy });
        const removalFrame = removalStart + index * framesPerRemoval;
        const removal = interpolate(frame, [removalFrame, removalFrame + 12], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        const removed = index < removedCount;
        const remaining = removedCount >= removedTotal && !removed;
        const pulse = remaining
          ? interpolate(Math.sin((frame - arrivalFrame) / fps * Math.PI * 2), [-1, 1], [1.04, 1.14])
          : 1;
        return (
          <div key={index} style={{
            position: "absolute",
            left: startX + index * spacing - appleSize / 2,
            top: 252 - appleSize / 2 + removal * 16,
            opacity: appear * (1 - removal * 0.48),
            transform: `scale(${appear * (1 - removal * 0.1) * pulse})`,
            filter: remaining ? "drop-shadow(0 0 9px #66BB6A)" : undefined,
            zIndex: 2,
          }}>
            <SvgAppleToken size={appleSize} removed={removed} />
            <div style={{
              position: "absolute",
              left: appleSize / 2 - 17,
              top: appleSize + 4,
              width: 34,
              height: 34,
              borderRadius: 17,
              background: "#FFFFFF",
              border: `3px solid ${remaining ? "#66BB6A" : "#90A4AE"}`,
              color: remaining ? "#2E7D32" : "#546E7A",
              fontFamily: FONT_FAMILY,
              fontSize: 20,
              fontWeight: 900,
              textAlign: "center",
              lineHeight: "28px",
              opacity: 1 - removal * 0.7,
            }}>
              {index + 1}
            </div>
          </div>
        );
      })}
      <div style={{
        position: "absolute",
        top: 448,
        width: "100%",
        textAlign: "center",
        fontFamily: FONT_FAMILY,
        fontSize: 30,
        fontWeight: 900,
        color: "#37474F",
      }}>
        {status}
      </div>
      <div style={{
        position: "absolute",
        left: "50%",
        top: 510,
        transform: `translateX(-50%) scale(${0.82 + resultEntrance * 0.18})`,
        opacity: resultOpacity,
        minWidth: 430,
        padding: "18px 42px",
        borderRadius: 30,
        background: "#F2F8E9",
        border: `5px solid ${data.accentColor}`,
        textAlign: "center",
        fontFamily: FONT_FAMILY,
        boxShadow: "0 12px 28px rgba(55,71,79,0.16)",
      }}>
        <div style={{ fontSize: 46, fontWeight: 900, color: "#1B5E20" }}>{title}</div>
        <div style={{ marginTop: 4, fontSize: 25, fontWeight: 800, color: "#546E7A" }}>
          还剩 {endNum} 个苹果
        </div>
      </div>
    </AbsoluteFill>
  );
};

/* ---- SVG Trail Dots ---- */
const SvgTrailDots: React.FC<{
  positions: Array<{ x: number; y: number }>;
  opacity: number;
}> = ({ positions, opacity }) => (
  <svg style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 2 }}>
    {positions.map((pos, i) => (
      <circle
        key={i}
        cx={pos.x}
        cy={pos.y}
        r={4}
        fill={PALETTE.rainbow[i % PALETTE.rainbow.length]}
        opacity={opacity * (0.3 + 0.5 * (i / positions.length))}
      />
    ))}
  </svg>
);

export const NumberLineScene: React.FC<Props> = ({ data, width, height }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const params = data.animationTemplate?.params ?? {};
  const parsedStart = Number(params.startNum);
  const parsedEnd = Number(params.endNum);
  const startNum = Number.isFinite(parsedStart)
    ? Math.max(0, Math.min(20, Math.trunc(parsedStart)))
    : 0;
  const endNum = Number.isFinite(parsedEnd)
    ? Math.max(0, Math.min(20, Math.trunc(parsedEnd)))
    : Math.max(startNum + 3, 10);
  const parsedHighlight = Number(params.highlightNum);
  const highlightNum = Number.isFinite(parsedHighlight)
    ? Math.max(0, Math.min(20, Math.trunc(parsedHighlight)))
    : endNum;
  const character = String(params.character || "frog").toLowerCase();
  const isRabbit = character === "rabbit" || character === "兔子";
  const isFrog = character === "frog" || character === "青蛙";
  const characterLabel = isRabbit ? "小兔子" : isFrog ? "小青蛙" : character === "bear" ? "小熊" : "小伙伴";
  const direction = endNum >= startNum ? 1 : -1;
  const generatedSequence = Array.from(
    { length: Math.abs(endNum - startNum) + 1 },
    (_, index) => startNum + index * direction,
  );
  const authoredSequence = Array.isArray(params.hopSequence)
    ? params.hopSequence
        .map(Number)
        .filter(Number.isFinite)
        .map((value) => Math.max(0, Math.min(20, Math.trunc(value))))
    : [];
  const hopSequence = authoredSequence.length > 0 ? authoredSequence : generatedSequence;
  const minNum = 0;
  const maxNum = Math.max(startNum, endNum, ...hopSequence);
  const totalNumbers = maxNum - minNum + 1;
  const lineY = height * 0.64;
  const showObjects = params.showObjects === true && String(params.objectType || "").toLowerCase() === "apple" && endNum < startNum;
  const title = typeof params.equation === "string" && params.equation.trim() ? params.equation.trim() : data.title || "数字线";
  const lineStartX = 120;
  const lineEndX = width - 120;
  const lineLen = lineEndX - lineStartX;
  const stepWidth = lineLen / Math.max(1, totalNumbers - 1);
  const xAt = (value: number) => lineStartX + (value - minNum) * stepWidth;

  const bgOpacity = interpolate(frame, [0, 15], [0, 1], { extrapolateRight: "clamp" });

  // Line entrance
  const lineEntrance = spring({ frame, fps, config: SPRING_CONFIGS.smooth });
  const lineReveal = interpolate(lineEntrance, [0, 1], [0, lineLen], { extrapolateRight: "clamp" });

  // Number labels appear
  const labelDelay = 15;
  const perLabelDelay = 3;

  // Hop animation
  const hopStartFrame = 30 + totalNumbers * perLabelDelay;

  const hopsPerSecond = 1.5;
  const framesPerHop = fps / hopsPerSecond;

  // Highlight pulse
  const highlightPulse = interpolate(
    Math.sin(frame / fps * 2 * Math.PI * 2),
    [-1, 1],
    [0.9, 1.1],
  );
  const arrivalFrame = hopStartFrame + Math.max(0, hopSequence.length - 1) * framesPerHop;
  const resultNum = hopSequence[hopSequence.length - 1];
  const resultEntrance = spring({
    frame: Math.max(0, frame - arrivalFrame),
    fps,
    config: SPRING_CONFIGS.bouncy,
  });
  const resultOpacity = interpolate(
    frame,
    [arrivalFrame, arrivalFrame + fps * 0.3],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );

  if (showObjects) {
    return (
      <AppleSubtractionScene
        data={data}
        width={width}
        height={height}
        startNum={startNum}
        endNum={endNum}
        title={title}
      />
    );
  }

  return (
    <AbsoluteFill style={{ backgroundColor: data.bgColor, opacity: bgOpacity, overflow: "hidden" }}>
      <BackgroundBubbles width={width} height={height} />

      {/* Title */}
      <div style={{
        position: "absolute",
        top: 40,
        width: "100%",
        textAlign: "center",
        zIndex: 1,
      }}>
        <div style={{
          fontFamily: FONT_FAMILY,
          fontSize: 48,
          fontWeight: 900,
          color: data.accentColor,
          textShadow: `0 3px 12px ${data.accentColor}33`,
        }}>
          {title}
        </div>
      </div>

      <div style={{ position: "relative", width: "100%", height: "100%", zIndex: 1 }}>
        {/* SVG number line with gradient background */}
        <SvgNumberLineBg lineStartX={lineStartX} lineY={lineY} lineLen={lineLen} reveal={lineReveal} />

        {/* Tick marks and labels */}
        {Array.from({ length: totalNumbers }, (_, index) => minNum + index).map((num, i) => {
          const x = xAt(num);
          const tickDelay = labelDelay + i * perLabelDelay;
          const tickSpring = spring({ frame: Math.max(0, frame - tickDelay), fps, config: SPRING_CONFIGS.snappy });
          const tickOpacity = interpolate(tickSpring, [0, 1], [0, 1], { extrapolateRight: "clamp" });

          const isHighlighted = num === highlightNum;

          return (
            <React.Fragment key={num}>
              {/* SVG Tick */}
              <SvgTick x={x} lineY={lineY} isHighlighted={isHighlighted} color={data.accentColor} opacity={tickOpacity} />

              {/* Number label */}
              <div style={{
                position: "absolute",
                left: x,
                top: lineY + 28,
                transform: "translateX(-50%)",
                fontFamily: FONT_FAMILY,
                fontSize: isHighlighted ? 32 : 24,
                fontWeight: isHighlighted ? 900 : 700,
                color: isHighlighted ? data.accentColor : PALETTE.dark,
                opacity: tickOpacity,
                zIndex: 2,
              }}>
                {num}
              </div>

              {/* SVG Highlight glow circle */}
              {isHighlighted && (
                <SvgGlowCircle
                  x={x}
                  lineY={lineY}
                  color={data.accentColor}
                  opacity={tickOpacity * 0.8}
                  scale={highlightPulse}
                />
              )}
            </React.Fragment>
          );
        })}

        {/* Trail dots + Hopping frog */}
        {(() => {
          if (frame < hopStartFrame) return null;

          const hopFrame = frame - hopStartFrame;
          const currentHopIndex = Math.min(
            Math.floor(hopFrame / framesPerHop),
            hopSequence.length - 1,
          );
          const hopProgress = Math.min(
            (hopFrame - currentHopIndex * framesPerHop) / framesPerHop,
            1,
          );

          const fromX = xAt(hopSequence[currentHopIndex]);
          const toX = xAt(
            hopSequence[Math.min(currentHopIndex + 1, hopSequence.length - 1)],
          );
          const ballX = fromX + (toX - fromX) * hopProgress;
          const arcHeight = 50;
          const ballY = lineY - 30 + hopArc(hopProgress, arcHeight);

          // Trail dots for past hops
          const trailPositions = Array.from({ length: currentHopIndex + 1 }).map((_, ti) => ({
            x: xAt(hopSequence[ti]),
            y: lineY - 2,
          }));
          return (
            <>
              <SvgTrailDots positions={trailPositions} opacity={0.7} />
              {isRabbit ? (
                <SvgHoppingRabbit x={ballX} y={ballY} size={72} />
              ) : isFrog ? (
                <SvgHoppingFrog x={ballX} y={ballY} size={60} />
              ) : (
                <div style={{ position: "absolute", left: ballX - 36, top: ballY - 36, zIndex: 3 }}>
                  {renderCharacter(character, 72)}
                </div>
              )}
            </>
          );
        })()}

        {resultOpacity > 0 && (
          <div style={{
            position: "absolute",
            top: lineY - 158,
            left: "50%",
            transform: `translateX(-50%) scale(${0.82 + resultEntrance * 0.18})`,
            opacity: resultOpacity,
            padding: "14px 34px",
            borderRadius: 28,
            background: "#FFFFFF",
            border: `4px solid ${data.accentColor}`,
            boxShadow: "0 10px 26px rgba(55, 71, 79, 0.18)",
            fontFamily: FONT_FAMILY,
            fontSize: 34,
            fontWeight: 900,
            color: PALETTE.dark,
            whiteSpace: "nowrap",
            zIndex: 4,
          }}>
            {characterLabel}到达 <span style={{ color: data.accentColor, fontSize: 44 }}>{resultNum}</span>
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
};
