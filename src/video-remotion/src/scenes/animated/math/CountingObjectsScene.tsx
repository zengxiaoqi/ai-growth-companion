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
import { getDeliveryCount, getGridPosition } from "../../../utils/animation-helpers";
import { renderCharacter } from "../language/StorySceneScene";
import type { TeachingSlide } from "../../../data/topic-video";

type Props = {
  data: TeachingSlide;
  width: number;
  height: number;
};

/* ---- SVG object renderers (no emoji) ---- */

const SvgApple: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <defs>
      <radialGradient id="appleGrad" cx="40%" cy="35%" r="60%">
        <stop offset="0%" stopColor="#FF4444" />
        <stop offset="100%" stopColor="#CC0000" />
      </radialGradient>
      <filter id="appleShadow">
        <feDropShadow dx="1" dy="2" stdDeviation="2" floodOpacity="0.25" />
      </filter>
    </defs>
    <ellipse cx="50" cy="55" rx="32" ry="34" fill="url(#appleGrad)" filter="url(#appleShadow)" />
    <ellipse cx="38" cy="42" rx="8" ry="6" fill="rgba(255,255,255,0.3)" transform="rotate(-20 38 42)" />
    <path d="M50 20 Q55 10 60 15" stroke="#4a7c2e" strokeWidth="3" fill="none" strokeLinecap="round" />
    <ellipse cx="57" cy="18" rx="8" ry="5" fill="#5a9e3e" transform="rotate(25 57 18)" />
  </svg>
);

const SvgStar: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <defs>
      <linearGradient id="starGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#FFD93D" />
        <stop offset="100%" stopColor="#FFB300" />
      </linearGradient>
      <filter id="starShadow">
        <feDropShadow dx="1" dy="2" stdDeviation="2" floodOpacity="0.2" />
      </filter>
    </defs>
    <path
      d="M50 8 L61 38 L93 38 L67 58 L77 90 L50 70 L23 90 L33 58 L7 38 L39 38 Z"
      fill="url(#starGrad)"
      filter="url(#starShadow)"
    />
    <ellipse cx="42" cy="38" rx="6" ry="4" fill="rgba(255,255,255,0.4)" transform="rotate(-15 42 38)" />
  </svg>
);

const SvgBall: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <defs>
      <radialGradient id="ballGrad" cx="40%" cy="35%" r="55%">
        <stop offset="0%" stopColor="#5CBEFF" />
        <stop offset="100%" stopColor="#2196F3" />
      </radialGradient>
    </defs>
    <circle cx="50" cy="50" r="38" fill="url(#ballGrad)" />
    <ellipse cx="40" cy="38" rx="12" ry="8" fill="rgba(255,255,255,0.35)" transform="rotate(-15 40 38)" />
    <path d="M30 55 Q50 48 70 55" stroke="rgba(255,255,255,0.3)" strokeWidth="2" fill="none" />
  </svg>
);

const SvgHeart: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <defs>
      <radialGradient id="heartGrad" cx="50%" cy="40%" r="55%">
        <stop offset="0%" stopColor="#FF6B9D" />
        <stop offset="100%" stopColor="#E91E63" />
      </radialGradient>
    </defs>
    <path
      d="M50 88 C20 65 5 45 15 28 C25 10 42 14 50 30 C58 14 75 10 85 28 C95 45 80 65 50 88Z"
      fill="url(#heartGrad)"
    />
    <ellipse cx="35" cy="35" rx="8" ry="5" fill="rgba(255,255,255,0.3)" transform="rotate(-30 35 35)" />
  </svg>
);

const SvgFlower: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <defs>
      <radialGradient id="flowerCenter" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="#FFE082" />
        <stop offset="100%" stopColor="#FFC107" />
      </radialGradient>
    </defs>
    {[0, 60, 120, 180, 240, 300].map((angle) => (
      <ellipse
        key={angle}
        cx="50"
        cy="28"
        rx="14"
        ry="22"
        fill="#F48FB1"
        opacity="0.9"
        transform={`rotate(${angle} 50 50)`}
      />
    ))}
    <circle cx="50" cy="50" r="12" fill="url(#flowerCenter)" />
  </svg>
);

const SvgCat: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <defs>
      <radialGradient id="catGrad" cx="45%" cy="40%" r="55%">
        <stop offset="0%" stopColor="#FFB74D" />
        <stop offset="100%" stopColor="#FF9800" />
      </radialGradient>
    </defs>
    <circle cx="50" cy="55" r="32" fill="url(#catGrad)" />
    <polygon points="26,35 22,8 42,28" fill="#FF9800" />
    <polygon points="74,35 78,8 58,28" fill="#FF9800" />
    <polygon points="28,33 25,14 40,28" fill="#FFE0B2" />
    <polygon points="72,33 75,14 60,28" fill="#FFE0B2" />
    <ellipse cx="40" cy="50" rx="5" ry="6" fill="#333" />
    <ellipse cx="60" cy="50" rx="5" ry="6" fill="#333" />
    <ellipse cx="41" cy="48" rx="2" ry="2.5" fill="#fff" />
    <ellipse cx="61" cy="48" rx="2" ry="2.5" fill="#fff" />
    <ellipse cx="50" cy="58" rx="4" ry="3" fill="#FF7043" />
    <line x1="20" y1="55" x2="38" y2="54" stroke="#795548" strokeWidth="1.5" />
    <line x1="20" y1="60" x2="38" y2="59" stroke="#795548" strokeWidth="1.5" />
    <line x1="62" y1="54" x2="80" y2="55" stroke="#795548" strokeWidth="1.5" />
    <line x1="62" y1="59" x2="80" y2="60" stroke="#795548" strokeWidth="1.5" />
  </svg>
);

const SvgDog: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <defs>
      <radialGradient id="dogGrad" cx="45%" cy="40%" r="55%">
        <stop offset="0%" stopColor="#BCAAA4" />
        <stop offset="100%" stopColor="#8D6E63" />
      </radialGradient>
    </defs>
    <circle cx="50" cy="55" r="32" fill="url(#dogGrad)" />
    <ellipse cx="28" cy="42" rx="14" ry="22" fill="#8D6E63" transform="rotate(-15 28 42)" />
    <ellipse cx="72" cy="42" rx="14" ry="22" fill="#8D6E63" transform="rotate(15 72 42)" />
    <ellipse cx="40" cy="50" rx="5" ry="6" fill="#333" />
    <ellipse cx="60" cy="50" rx="5" ry="6" fill="#333" />
    <ellipse cx="41" cy="48" rx="2" ry="2.5" fill="#fff" />
    <ellipse cx="61" cy="48" rx="2" ry="2.5" fill="#fff" />
    <ellipse cx="50" cy="60" rx="6" ry="4" fill="#3E2723" />
    <path d="M44 66 Q50 72 56 66" stroke="#3E2723" strokeWidth="2" fill="none" />
  </svg>
);

const SvgFish: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <defs>
      <linearGradient id="fishGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#4FC3F7" />
        <stop offset="100%" stopColor="#0288D1" />
      </linearGradient>
    </defs>
    <ellipse cx="45" cy="50" rx="32" ry="22" fill="url(#fishGrad)" />
    <polygon points="75,50 95,35 95,65" fill="#0288D1" />
    <circle cx="32" cy="45" r="5" fill="#fff" />
    <circle cx="33" cy="44" r="2.5" fill="#333" />
    <path d="M20 52 Q35 56 50 52" stroke="rgba(255,255,255,0.3)" strokeWidth="1.5" fill="none" />
    <path d="M15 48 Q30 44 45 48" stroke="rgba(255,255,255,0.2)" strokeWidth="1.5" fill="none" />
  </svg>
);

const SvgBird: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <defs>
      <radialGradient id="birdGrad" cx="45%" cy="40%" r="55%">
        <stop offset="0%" stopColor="#81D4FA" />
        <stop offset="100%" stopColor="#1E88E5" />
      </radialGradient>
    </defs>
    <ellipse cx="50" cy="55" rx="26" ry="22" fill="url(#birdGrad)" />
    <circle cx="38" cy="40" r="16" fill="url(#birdGrad)" />
    <circle cx="34" cy="38" r="3.5" fill="#fff" />
    <circle cx="34" cy="37" r="2" fill="#333" />
    <polygon points="22,40 12,38 22,43" fill="#FF9800" />
    <path d="M26,54 Q42,65 72,54" fill="#1565C0" />
    <ellipse cx="55" cy="52" rx="3" ry="8" fill="#FFE082" />
    <ellipse cx="63" cy="52" rx="3" ry="8" fill="#FFE082" />
  </svg>
);

const SvgSun: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <defs>
      <radialGradient id="sunGrad" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="#FFF176" />
        <stop offset="100%" stopColor="#FFB300" />
      </radialGradient>
    </defs>
    <circle cx="50" cy="50" r="26" fill="url(#sunGrad)" />
    {[0, 45, 90, 135, 180, 225, 270, 315].map((angle) => (
      <line
        key={angle}
        x1="50"
        y1="16"
        x2="50"
        y2="8"
        stroke="#FFB300"
        strokeWidth="4"
        strokeLinecap="round"
        transform={`rotate(${angle} 50 50)`}
      />
    ))}
    <circle cx="42" cy="46" r="3" fill="#FF8F00" />
    <circle cx="58" cy="46" r="3" fill="#FF8F00" />
    <path d="M42 56 Q50 62 58 56" stroke="#FF8F00" strokeWidth="2" fill="none" />
  </svg>
);

const SvgSquirrel: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <path d="M62 72 C98 64 92 18 68 20 C48 22 50 48 65 45 C76 43 77 30 69 31" fill="none" stroke="#A6642A" strokeWidth="15" strokeLinecap="round" />
    <ellipse cx="46" cy="68" rx="25" ry="22" fill="#D68B45" />
    <circle cx="38" cy="40" r="22" fill="#E0A15B" />
    <polygon points="22,25 24,8 38,22" fill="#D68B45" />
    <polygon points="48,20 60,9 58,30" fill="#D68B45" />
    <circle cx="31" cy="38" r="4" fill="#3E2723" />
    <circle cx="46" cy="38" r="4" fill="#3E2723" />
    <ellipse cx="39" cy="49" rx="4" ry="3" fill="#5D4037" />
    <path d="M28 64 Q40 74 51 63" fill="none" stroke="#FFF3E0" strokeWidth="8" strokeLinecap="round" />
  </svg>
);

const SvgHedgehog: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <path d="M12 70 L20 42 L32 48 L40 24 L52 42 L66 28 L70 50 L86 44 L82 72 Z" fill="#6D4C41" stroke="#4E342E" strokeWidth="3" strokeLinejoin="round" />
    <path d="M28 72 Q28 42 57 42 Q82 43 86 72 Z" fill="#D7CCC8" stroke="#8D7D6D" strokeWidth="3" />
    <circle cx="70" cy="57" r="4" fill="#3E2723" />
    <circle cx="88" cy="67" r="6" fill="#3E2723" />
    <path d="M60 68 Q68 73 76 67" fill="none" stroke="#6D4C41" strokeWidth="3" strokeLinecap="round" />
    <path d="M42 84 V94 M62 84 V94" stroke="#5D4037" strokeWidth="6" strokeLinecap="round" />
  </svg>
);

const CountingCharacter: React.FC<{ name: string; size: number }> = ({ name, size }) => {
  if (name === "squirrel") return <SvgSquirrel size={size} />;
  if (name === "hedgehog") return <SvgHedgehog size={size} />;
  if (name === "friend") return <SvgDog size={size} />;
  return <>{renderCharacter(name, size)}</>;
};

const CHARACTER_LABELS: Record<string, string> = {
  rabbit: "小兔子",
  squirrel: "小松鼠",
  hedgehog: "小刺猬",
  bear: "小熊",
  cat: "小猫",
  dog: "小狗",
  monkey: "小猴子",
  panda: "熊猫",
  frog: "小青蛙",
  friend: "好朋友",
};

const SvgGenericCircle: React.FC<{ size: number; color: string }> = ({ size, color }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <defs>
      <radialGradient id={`genGrad-${color.replace('#','')}`} cx="40%" cy="35%" r="55%">
        <stop offset="0%" stopColor={color} stopOpacity="1" />
        <stop offset="100%" stopColor={color} stopOpacity="0.7" />
      </radialGradient>
    </defs>
    <circle cx="50" cy="50" r="40" fill={`url(#genGrad-${color.replace('#','')})`} />
    <ellipse cx="40" cy="38" rx="10" ry="7" fill="rgba(255,255,255,0.35)" transform="rotate(-20 40 38)" />
  </svg>
);

/* Map object type to SVG component */
const OBJECT_SVG_MAP: Record<string, React.FC<{ size: number }>> = {
  apple: SvgApple,
  star: SvgStar,
  ball: SvgBall,
  heart: SvgHeart,
  flower: SvgFlower,
  cat: SvgCat,
  dog: SvgDog,
  fish: SvgFish,
  bird: SvgBird,
  sun: SvgSun,
};

/* ---- SVG sparkle / confetti ---- */
const SvgSparkle: React.FC<{ x: number; y: number; size: number; color: string; opacity: number; rotation: number }> = ({
  x, y, size, color, opacity, rotation,
}) => (
  <div style={{ position: "absolute", left: x - size / 2, top: y - size / 2, opacity, transform: `rotate(${rotation}deg)` }}>
    <svg width={size} height={size} viewBox="0 0 40 40">
      <path d="M20 2 L23 15 L36 18 L23 21 L20 34 L17 21 L4 18 L17 15 Z" fill={color} />
    </svg>
  </div>
);

/* ---- SVG counting tray ---- */
const SvgCountingTray: React.FC<{ width: number; height: number; y: number }> = ({ width, height: h, y }) => (
  <svg style={{ position: "absolute", left: 0, top: y, width, height: h, pointerEvents: "none" }}>
    <defs>
      <linearGradient id="trayGrad" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stopColor="#DEB887" />
        <stop offset="100%" stopColor="#C4A265" />
      </linearGradient>
      <filter id="trayShadow">
        <feDropShadow dx="0" dy="3" stdDeviation="4" floodOpacity="0.15" />
      </filter>
    </defs>
    <rect x="8%" y="0" width="84%" height={h} rx="18" ry="18" fill="url(#trayGrad)" filter="url(#trayShadow)" />
    <rect x="8.5%" y="2" width="83%" height={h - 4} rx="16" ry="16" fill="none" stroke="#B8924A" strokeWidth="2" />
  </svg>
);

const BasketBack: React.FC<{ width: number; centerX: number; top: number }> = ({ width: basketWidth, centerX, top }) => (
  <svg style={{ position: "absolute", left: centerX - basketWidth / 2, top, width: basketWidth, height: 210, pointerEvents: "none", zIndex: 0 }}>
    <path d={`M40 98 C40 5 ${basketWidth - 40} 5 ${basketWidth - 40} 98`} fill="none" stroke="#9A6A35" strokeWidth="14" strokeLinecap="round" />
    <path d={`M12 72 Q${basketWidth / 2} 48 ${basketWidth - 12} 72 L${basketWidth - 42} 194 Q${basketWidth / 2} 218 42 194 Z`} fill="#D7A86E" stroke="#8D6E63" strokeWidth="5" />
  </svg>
);

const BasketFront: React.FC<{ width: number; centerX: number; top: number }> = ({ width: basketWidth, centerX, top }) => (
  <svg style={{ position: "absolute", left: centerX - basketWidth / 2, top, width: basketWidth, height: 210, pointerEvents: "none", zIndex: 2 }}>
    <defs>
      <linearGradient id="basket-front" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#E6B873" />
        <stop offset="1" stopColor="#B98245" />
      </linearGradient>
    </defs>
    <path d={`M12 104 Q${basketWidth / 2} 88 ${basketWidth - 12} 104 L${basketWidth - 42} 194 Q${basketWidth / 2} 218 42 194 Z`} fill="url(#basket-front)" stroke="#8D6E63" strokeWidth="5" />
    {[0, 1, 2, 3, 4].map((index) => (
      <path key={index} d={`M${58 + index * ((basketWidth - 116) / 4)} 108 L${76 + index * ((basketWidth - 152) / 4)} 192`} stroke="#A66E35" strokeWidth="5" opacity="0.55" />
    ))}
    <path d={`M24 148 Q${basketWidth / 2} 166 ${basketWidth - 24} 148`} fill="none" stroke="#F3D19C" strokeWidth="7" opacity="0.7" />
  </svg>
);

export const CountingObjectsScene: React.FC<Props> = ({ data, width, height }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const params = data.animationTemplate?.params ?? {};
  const parsedCount = Number(params.targetCount);
  const targetCount = Number.isFinite(parsedCount)
    ? Math.max(1, Math.min(10, Math.trunc(parsedCount)))
    : 5;
  const parsedInitialCount = Number(params.initialCount);
  const initialCount = Number.isFinite(parsedInitialCount)
    ? Math.max(targetCount, Math.min(10, Math.trunc(parsedInitialCount)))
    : targetCount;
  const objectType = String(params.objectType || "apple").trim().toLowerCase();
  const characters = Array.isArray(params.characters)
    ? params.characters.map(String).filter(Boolean).slice(0, 5)
    : [];
  const recipients = Array.isArray(params.recipients)
    ? params.recipients.map(String).filter(Boolean).slice(0, targetCount)
    : [];
  const isSharing = params.share === true && recipients.length > 0;
  const showBasket = params.showBasket === true;
  const objectLabel = objectType === "apple" ? "苹果" : objectType === "star" ? "星星" : "学具";
  const countLabel = typeof params.countLabel === "string" && params.countLabel.trim()
    ? params.countLabel.trim()
    : `一共有${targetCount}个${objectLabel}`;
  const equation = typeof params.equation === "string" && params.equation.trim()
    ? params.equation.trim()
    : "";

  const bgOpacity = interpolate(frame, [0, 15], [0, 1], { extrapolateRight: "clamp" });
  const numberEntrance = spring({ frame, fps, config: SPRING_CONFIGS.bouncy, delay: 5 });
  const numberScale = interpolate(numberEntrance, [0, 1], [0, 1.2], { extrapolateRight: "clamp" });
  const numberOpacity = interpolate(numberEntrance, [0, 1], [0, 1], { extrapolateRight: "clamp" });
  const countLabelEntrance = spring({ frame, fps, config: SPRING_CONFIGS.snappy, delay: 15 });
  const countLabelOpacity = interpolate(countLabelEntrance, [0, 1], [0, 1], { extrapolateRight: "clamp" });
  const SvgObject = OBJECT_SVG_MAP[objectType] || (() => <SvgGenericCircle size={1} color={PALETTE.accent} />);

  if (isSharing) {
    const shareStartFrame = 24;
    const framesPerGift = Math.max(18, Math.round(fps * 1.25));
    const deliveredCount = getDeliveryCount(frame, shareStartFrame, framesPerGift, recipients.length);
    const allDeliveredFrame = shareStartFrame + Math.max(0, recipients.length - 1) * framesPerGift;
    const basketCount = Math.max(0, initialCount - deliveredCount);
    const basketWidth = 340;
    const basketX = width * 0.3;
    const basketY = 330;
    const appleSize = 54;
    const appleY = basketY + 28;
    const recipientsStartX = width * 0.55;
    const recipientsEndX = width - 70;
    const recipientX = (index: number) => recipients.length === 1
      ? (recipientsStartX + recipientsEndX) / 2
      : recipientsStartX + index * ((recipientsEndX - recipientsStartX) / (recipients.length - 1));

    return (
      <AbsoluteFill style={{ backgroundColor: data.bgColor, opacity: bgOpacity, overflow: "hidden" }}>
        <BackgroundBubbles width={width} height={height} />
        <div style={{ position: "absolute", top: 22, width: "100%", textAlign: "center", zIndex: 5 }}>
          <div style={{ fontFamily: FONT_FAMILY, fontSize: 25, fontWeight: 900, color: "#2E7D32", opacity: countLabelOpacity }}>
            已送出
          </div>
          <div style={{
            fontFamily: FONT_FAMILY,
            fontSize: 112,
            lineHeight: 1,
            fontWeight: 900,
            color: data.accentColor,
            opacity: numberOpacity,
            transform: `scale(${numberScale})`,
          }}>
            {deliveredCount}
          </div>
          <div style={{ fontFamily: FONT_FAMILY, fontSize: 28, fontWeight: 900, color: "#37474F", opacity: countLabelOpacity }}>
            {countLabel}
          </div>
        </div>

        {equation && (
          <div style={{ position: "absolute", left: basketX - 180, top: 220, width: 360, textAlign: "center", padding: "8px 18px", borderRadius: 18, background: "#F2F8E9", border: `3px solid ${data.accentColor}`, fontFamily: FONT_FAMILY, fontSize: 32, fontWeight: 900, color: "#1B5E20", zIndex: 5, whiteSpace: "nowrap", opacity: countLabelOpacity }}>
            {equation}
          </div>
        )}

        <BasketBack width={basketWidth} centerX={basketX} top={basketY} />
        <div style={{ position: "absolute", left: basketX - 125, top: basketY + 55, width: 250, textAlign: "center", zIndex: 1 }}>
          {Array.from({ length: basketCount }).map((_, index) => {
            const itemFrame = Math.max(0, frame - 8 - index * 3);
            const itemSpring = spring({ frame: itemFrame, fps, config: SPRING_CONFIGS.snappy });
            const scale = interpolate(itemSpring, [0, 1], [0, 1], { extrapolateRight: "clamp" });
            return (
              <div key={index} style={{
                position: "absolute",
                left: 18 + index * (214 / Math.max(1, initialCount - 1)) - appleSize / 2,
                top: appleY - basketY - appleSize / 2,
                transform: `scale(${scale})`,
              }}>
                <SvgObject size={appleSize} />
              </div>
            );
          })}
        </div>
        <BasketFront width={basketWidth} centerX={basketX} top={basketY} />
        <div style={{ position: "absolute", left: basketX - 90, top: 292, width: 180, textAlign: "center", fontFamily: FONT_FAMILY, fontSize: 25, fontWeight: 900, color: "#6D4C41" }}>
          篮子里
        </div>

        <div style={{ position: "absolute", left: 38, top: 362, width: 140, textAlign: "center", zIndex: 3, opacity: countLabelOpacity }}>
          <CountingCharacter name={characters[0] || "rabbit"} size={126} />
          <div style={{ fontFamily: FONT_FAMILY, fontSize: 23, fontWeight: 900, color: "#5D5147" }}>
            {CHARACTER_LABELS[characters[0]] || "小兔子"}
          </div>
        </div>
        <div style={{ position: "absolute", left: width * 0.405, top: 385, fontSize: 66, fontWeight: 900, color: data.accentColor, zIndex: 3 }}>→</div>
        <div style={{ position: "absolute", left: recipientsStartX, top: 218, width: recipientsEndX - recipientsStartX, textAlign: "center", fontFamily: FONT_FAMILY, fontSize: 25, fontWeight: 900, color: "#37474F", opacity: countLabelOpacity }}>
          每人 1 个
        </div>

        {recipients.map((name, index) => {
          const x = recipientX(index);
          const giftStart = shareStartFrame + index * framesPerGift;
          const received = frame >= giftStart;
          const giftEntrance = spring({ frame: Math.max(0, frame - giftStart), fps, config: SPRING_CONFIGS.bouncy });
          const giftScale = interpolate(giftEntrance, [0, 1], [0.55, 1], { extrapolateRight: "clamp" });
          return (
            <React.Fragment key={`${name}-${index}`}>
              <div style={{ position: "absolute", left: x - 70, top: 356, width: 140, textAlign: "center", zIndex: 3, opacity: countLabelOpacity }}>
                <CountingCharacter name={name} size={120} />
                <div style={{ fontFamily: FONT_FAMILY, fontSize: 22, fontWeight: 900, color: "#5D5147", whiteSpace: "nowrap" }}>
                  {name === "rabbit" && characters[0] === "rabbit" ? "小白兔" : CHARACTER_LABELS[name] || name}
                </div>
              </div>
              {received && (
                <div style={{ position: "absolute", left: x - 34, top: 258, zIndex: 4, transform: `scale(${giftScale})` }}>
                  <SvgObject size={68} />
                </div>
              )}
              {received && (
                <div style={{ position: "absolute", left: x - 42, top: 326, width: 84, textAlign: "center", fontFamily: FONT_FAMILY, fontSize: 22, fontWeight: 900, color: "#2E7D32", zIndex: 4 }}>
                  +1 个
                </div>
              )}
            </React.Fragment>
          );
        })}

        <div style={{ position: "absolute", left: 0, right: 0, top: 552, textAlign: "center", fontFamily: FONT_FAMILY, fontSize: 27, fontWeight: 900, color: "#37474F", zIndex: 5 }}>
          {deliveredCount === targetCount
            ? `已送出 ${targetCount} 个，篮子里还剩 ${basketCount} 个`
            : deliveredCount === 0
              ? `准备把苹果分给 ${targetCount} 位好朋友`
              : deliveredCount > 0
                ? `已经送到 ${deliveredCount} 个，继续送给好朋友…`
                : "正在把苹果送给好朋友…"}
        </div>
      </AbsoluteFill>
    );
  }

  const perItemDelay = 10;
  const countingStartFrame = 20;
  const centerY = showBasket ? 392 : height * 0.55;
  const centerX = showBasket ? width * 0.59 : width / 2;
  const visibleCount = Math.min(targetCount, Math.max(0, Math.floor((frame - countingStartFrame) / perItemDelay) + 1));
  const doneFrame = countingStartFrame + targetCount * perItemDelay;
  const pulseActive = frame > doneFrame;
  const pulseScaleVal = pulseActive
    ? interpolate(Math.sin((frame - doneFrame) / fps * 3 * Math.PI * 2), [-1, 1], [1, 1.15])
    : 1;
  const sparkleColors = PALETTE.rainbow;
  const sparkles = pulseActive
    ? Array.from({ length: 12 }).map((_, i) => {
        const angle = (i / 12) * Math.PI * 2;
        const dist = 80 + interpolate(Math.sin((frame - doneFrame) / fps * 2 * Math.PI * 2 + i), [-1, 1], [0, 40]);
        return {
          x: centerX + Math.cos(angle) * dist,
          y: centerY + Math.sin(angle) * dist,
          size: 16 + (i % 3) * 6,
          color: sparkleColors[i % sparkleColors.length],
          opacity: interpolate(frame, [doneFrame, doneFrame + 30], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }),
          rotation: interpolate(frame, [doneFrame, doneFrame + 30], [0, 180 + i * 30]),
        };
      })
    : [];
  const trayY = showBasket ? 330 : centerY - 55;
  const trayH = 130;
  const basketWidth = Math.min(width * 0.62, Math.max(320, targetCount * 96));
  const basketLeft = centerX - basketWidth / 2;
  const objectSize = showBasket ? Math.min(84, ((basketWidth - 90) / targetCount) * 0.86) : 96;
  const objectX = (index: number) => showBasket
    ? centerX - basketWidth / 2 + 45 + index * ((basketWidth - 90) / Math.max(1, targetCount - 1))
    : centerX;

  return (
    <AbsoluteFill style={{ backgroundColor: data.bgColor, opacity: bgOpacity, overflow: "hidden" }}>
      <BackgroundBubbles width={width} height={height} />
      {showBasket ? <BasketBack width={basketWidth} centerX={centerX} top={trayY} /> : <SvgCountingTray width={width} height={trayH} y={trayY} />}

      <div style={{ position: "absolute", top: 32, width: "100%", display: "flex", flexDirection: "column", alignItems: "center", zIndex: 4 }}>
        <div style={{
          fontFamily: FONT_FAMILY,
          fontSize: 154,
          fontWeight: 900,
          color: data.accentColor,
          transform: `scale(${numberScale * pulseScaleVal})`,
          opacity: numberOpacity,
          textShadow: `0 6px 24px ${data.accentColor}44`,
          lineHeight: 1,
        }}>
          {visibleCount}
        </div>
        <div style={{ fontFamily: FONT_FAMILY, fontSize: FONT_SIZES.label, fontWeight: 900, color: "#37474F", opacity: countLabelOpacity, marginTop: 8 }}>
          {frame < doneFrame ? `数到第 ${visibleCount} 个` : countLabel}
        </div>
      </div>

      {equation && (
        <div style={{ position: "absolute", top: 238, left: "50%", transform: "translateX(-50%)", padding: "10px 28px", borderRadius: 22, background: "#F2F8E9", border: `4px solid ${data.accentColor}`, fontFamily: FONT_FAMILY, fontSize: 38, fontWeight: 900, color: "#1B5E20", zIndex: 4, whiteSpace: "nowrap" }}>
          {equation}
        </div>
      )}

      <div style={{ position: "absolute", inset: 0, zIndex: 1 }}>
        {Array.from({ length: visibleCount }).map((_, i) => {
          const itemFrame = Math.max(0, frame - countingStartFrame - i * perItemDelay);
          const itemSpring = spring({ frame: itemFrame, fps, config: SPRING_CONFIGS.snappy });
          const itemScale = interpolate(itemSpring, [0, 1], [0, 1], { extrapolateRight: "clamp" });
          const itemRotate = interpolate(itemSpring, [0, 1], [-30, 0], { extrapolateRight: "clamp" });
          const gridPos = showBasket ? null : getGridPosition(i, targetCount, centerX, centerY);
          const pos = showBasket ? { x: objectX(i), y: centerY } : gridPos!;
          const size = showBasket ? objectSize : gridPos!.size * 0.88;
          const highlighted = i === visibleCount - 1;
          return (
            <div key={i} style={{
              position: "absolute",
              left: pos.x - size / 2,
              top: pos.y - size / 2 - (highlighted ? 5 : 0),
              transform: `scale(${itemScale * (highlighted ? 1.1 : 1)}) rotate(${itemRotate}deg)`,
              userSelect: "none",
              filter: highlighted ? `drop-shadow(0 0 7px ${data.accentColor})` : undefined,
            }}>
              <SvgObject size={size} />
              {showBasket && (
                <div style={{ position: "absolute", left: size / 2 - 15, top: -38, width: 30, height: 30, borderRadius: 15, background: "#FFFFFF", border: "2px solid #4D96FF", color: data.accentColor, fontFamily: FONT_FAMILY, fontSize: 19, fontWeight: 900, textAlign: "center", lineHeight: "26px" }}>
                  {i + 1}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {showBasket ? <BasketFront width={basketWidth} centerX={centerX} top={trayY} /> : null}
      {sparkles.map((sp, i) => <SvgSparkle key={i} {...sp} />)}

      {(characters.length > 0 || showBasket) && (
        <div style={{ position: "absolute", inset: 0, zIndex: 3, opacity: countLabelOpacity, pointerEvents: "none" }}>
          {characters.map((name, index) => {
            const singleBasketCharacter = showBasket && characters.length === 1;
            const left = singleBasketCharacter
              ? Math.max(24, basketLeft - 132)
              : 36 + index * Math.min(150, width / Math.max(1, characters.length));
            const top = singleBasketCharacter ? 342 : 508;
            const size = singleBasketCharacter ? 156 : 86;
            const entrance = singleBasketCharacter
              ? interpolate(frame, [0, 26], [-100, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
              : 0;
            const bob = singleBasketCharacter ? Math.sin(frame / fps * Math.PI * 2) * 2 : 0;
            const armOpacity = singleBasketCharacter
              ? interpolate(frame, [18, 28], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
              : 0;
            return (
              <React.Fragment key={`${name}-${index}`}>
                {singleBasketCharacter && (
                  <svg style={{ position: "absolute", inset: 0, width: "100%", height: "100%", overflow: "visible", pointerEvents: "none" }}>
                    <path
                      d={`M${left + 120} ${top + 96} Q${left + 142} ${top + 82} ${basketLeft + 40} ${trayY + 98}`}
                      fill="none"
                      stroke="#5D5147"
                      strokeWidth="10"
                      strokeLinecap="round"
                      opacity={armOpacity}
                    />
                    <circle cx={basketLeft + 40} cy={trayY + 98} r="8" fill="#5D5147" opacity={armOpacity} />
                  </svg>
                )}
                <div style={{ position: "absolute", left, top, width: 140, textAlign: "center", transform: `translate(${entrance}px, ${bob}px)` }}>
                  <CountingCharacter name={name} size={size} />
                  <div style={{ marginTop: 2, fontFamily: FONT_FAMILY, fontSize: singleBasketCharacter ? 23 : 18, fontWeight: 900, color: "#5D5147" }}>
                    {CHARACTER_LABELS[name] || name}
                  </div>
                </div>
              </React.Fragment>
            );
          })}
        </div>
      )}
    </AbsoluteFill>
  );
};
