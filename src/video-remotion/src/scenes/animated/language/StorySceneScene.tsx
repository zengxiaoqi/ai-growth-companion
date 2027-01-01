import React from "react";
import {
  AbsoluteFill,
  Img,
  staticFile,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { BackgroundBubbles } from "../../../components/BackgroundBubbles";
import { SPRING_CONFIGS } from "../../../theme/animations";
import { PALETTE } from "../../../theme/colors";
import { FONT_FAMILY, FONT_SIZES } from "../../../theme/fonts";
import { staggerDelay, resolveSvgItem } from "../../../utils/animation-helpers";
import type { SvgItemDescriptor } from "../../../utils/animation-helpers";
import { builtinPropGlyph } from "../../../character/prop-art";
import { PropGlyph } from "../../../character/prop-glyph";
import { builtinPropIdFor } from "../../../stage/art-manifest";
import type { TeachingSlide } from "../../../data/topic-video";
import { puppetPose, isStarfish, isShell } from "../../puppet-motion";
import { StarfishPuppet, ShellPuppet } from "../../SlideScene";

type AnimatedSceneProps = {
  data: TeachingSlide;
  width: number;
  height: number;
};

type FlowerPart = "petals" | "center" | "stem" | "leaves";

type StorySceneParams = {
  bgType?: "day" | "night" | "indoor";
  characters?: string[];
  items?: string[];
  itemSize?: number;
  itemSizes?: number[];
  itemX?: number;
  itemGap?: number;
  characterX?: number;
  characterSize?: number;
  speech?: string;
  speechY?: number;
  showItemLabels?: boolean;
  cleanBackground?: boolean;
  showPartLabels?: boolean;
  coloring?: boolean;
  celebrate?: boolean;
};

type BgConfig = {
  skyColor: string;
  groundColor: string;
  groundY: number;
  celestialType?: "sun" | "moon";
  celestialX: number;
  celestialY: number;
};

const BG_CONFIGS: Record<string, BgConfig> = {
  day: {
    skyColor: "#87CEEB",
    groundColor: "#7BC67E",
    groundY: 0.72,
    celestialType: "sun",
    celestialX: 0.85,
    celestialY: 0.12,
  },
  night: {
    skyColor: "#1B2838",
    groundColor: "#2D4A2D",
    groundY: 0.72,
    celestialType: "moon",
    celestialX: 0.82,
    celestialY: 0.1,
  },
  indoor: {
    skyColor: "#FFF3E0",
    groundColor: "#D7CCC8",
    groundY: 0.78,
    celestialX: 0.8,
    celestialY: 0.1,
  },
};

// ---------------------------------------------------------------------------
// Inline SVG renderers
// ---------------------------------------------------------------------------

/** SVG sun with triangle rays and radial gradient */
const SunSvg: React.FC<{ size: number }> = ({ size }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 100 100"
    xmlns="http://www.w3.org/2000/svg"
  >
    <defs>
      <radialGradient id="sunGrad" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="#FFF176" />
        <stop offset="100%" stopColor="#FFB300" />
      </radialGradient>
    </defs>
    {/* Triangle rays */}
    {[0, 45, 90, 135, 180, 225, 270, 315].map((angle) => (
      <polygon
        key={`ray-${angle}`}
        points="46,4 54,4 50,22"
        fill="#FFD54F"
        transform={`rotate(${angle} 50 50)`}
      />
    ))}
    <circle cx="50" cy="50" r="22" fill="url(#sunGrad)" />
  </svg>
);

/** SVG crescent moon with craters */
const MoonSvg: React.FC<{ size: number }> = ({ size }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 100 100"
    xmlns="http://www.w3.org/2000/svg"
  >
    <defs>
      <radialGradient id="moonGrad" cx="40%" cy="40%" r="60%">
        <stop offset="0%" stopColor="#FFF9C4" />
        <stop offset="100%" stopColor="#F9A825" />
      </radialGradient>
    </defs>
    {/* Crescent via two overlapping circles */}
    <clipPath id="crescentClip">
      <rect x="0" y="0" width="100" height="100" />
    </clipPath>
    <circle cx="50" cy="50" r="32" fill="url(#moonGrad)" />
    <circle cx="64" cy="42" r="26" fill="#1B2838" />
    {/* Craters */}
    <circle cx="36" cy="44" r="4" fill="#FBC02D" opacity={0.35} />
    <circle cx="44" cy="62" r="3" fill="#FBC02D" opacity={0.3} />
    <circle cx="30" cy="58" r="2.5" fill="#FBC02D" opacity={0.25} />
  </svg>
);

/** SVG star polygon with gradient */
const StarSvg: React.FC<{ size: number; opacity?: number }> = ({
  size,
  opacity = 1,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 100 100"
    xmlns="http://www.w3.org/2000/svg"
    style={{ opacity }}
  >
    <defs>
      <linearGradient id="starGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#FFF176" />
        <stop offset="100%" stopColor="#FFC107" />
      </linearGradient>
    </defs>
    <polygon
      points="50,5 61,35 95,35 68,57 79,90 50,70 21,90 32,57 5,35 39,35"
      fill="url(#starGrad)"
    />
  </svg>
);

/** Render a character as a simple cartoon circle with face + label */
const CharacterSvg: React.FC<{
  descriptor: SvgItemDescriptor;
  size: number;
}> = ({ descriptor, size }) => {
  const { primaryColor, secondaryColor, label } = descriptor;
  return (
    <svg
      width={size}
      height={size + 22}
      viewBox="0 0 80 102"
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* Body circle */}
      <circle cx="40" cy="40" r="36" fill={primaryColor} />
      <circle
        cx="40"
        cy="40"
        r="36"
        fill="none"
        stroke={secondaryColor}
        strokeWidth="3"
      />
      {/* Eyes */}
      <circle cx="28" cy="34" r="5" fill="#FFFFFF" />
      <circle cx="52" cy="34" r="5" fill="#FFFFFF" />
      <circle cx="29" cy="34" r="2.8" fill="#333333" />
      <circle cx="53" cy="34" r="2.8" fill="#333333" />
      {/* Smile */}
      <path
        d="M 28 48 Q 40 60 52 48"
        fill="none"
        stroke="#333333"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      {/* Label */}
      {label && (
        <text
          x="40"
          y="90"
          textAnchor="middle"
          fontSize="14"
          fontFamily={FONT_FAMILY}
          fontWeight={700}
          fill="#333333"
        >
          {label}
        </text>
      )}
    </svg>
  );
};

/** Render an item as an SVG mini-illustration based on its shape */
const ItemSvg: React.FC<{
  descriptor: SvgItemDescriptor;
  size: number;
  flowerPart?: FlowerPart;
  colorProgress?: Record<FlowerPart, number>;
}> = ({ descriptor, size, flowerPart, colorProgress }) => {
  const { shape, primaryColor, secondaryColor, label } = descriptor;
  const partOpacity = (part: FlowerPart) =>
    !flowerPart || flowerPart === part ? 1 : 0.42;

  const viewBoxW = 80;
  const viewBoxH = label ? 100 : 78;

  switch (shape) {
    case "apple":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox="0 0 80 100"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path d="M40 24 Q38 12 46 8" fill="none" stroke={secondaryColor} strokeWidth="5" strokeLinecap="round" />
          <ellipse cx="53" cy="15" rx="11" ry="5" fill="#66BB6A" transform="rotate(-20 53 15)" />
          <path
            d="M40 28 C24 16 8 30 10 52 C12 76 28 86 40 78 C52 86 68 76 70 52 C72 30 56 16 40 28 Z"
            fill={primaryColor}
            stroke={secondaryColor}
            strokeWidth="2.5"
          />
          <ellipse cx="27" cy="39" rx="6" ry="10" fill="#FFFFFF" opacity="0.32" transform="rotate(25 27 39)" />
          {label && (
            <text x="40" y="96" textAnchor="middle" fontSize="12" fontFamily={FONT_FAMILY} fontWeight="700" fill="#333333">
              {label}
            </text>
          )}
        </svg>
      );
    case "basket":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox="0 0 100 100"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path d="M24 42 Q26 8 50 8 Q74 8 76 42" fill="none" stroke={secondaryColor} strokeWidth="7" strokeLinecap="round" />
          <path d="M12 40 L88 40 L78 86 Q50 94 22 86 Z" fill={primaryColor} stroke={secondaryColor} strokeWidth="3" strokeLinejoin="round" />
          <path d="M20 54 L80 54 M18 66 L82 66 M22 78 L78 78" fill="none" stroke={secondaryColor} strokeWidth="3" opacity="0.55" />
          <path d="M32 42 L36 86 M50 42 L50 90 M68 42 L64 86" fill="none" stroke="#F5D7A1" strokeWidth="4" opacity="0.7" />
          {label && (
            <text x="50" y="98" textAnchor="middle" fontSize="12" fontFamily={FONT_FAMILY} fontWeight="700" fill="#333333">
              {label}
            </text>
          )}
        </svg>
      );
    case "tree":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Trunk */}
          <rect
            x="34"
            y="46"
            width="12"
            height="24"
            rx="2"
            fill={secondaryColor}
          />
          {/* Canopy */}
          <ellipse cx="40" cy="34" rx="28" ry="24" fill={primaryColor} />
          <ellipse
            cx="40"
            cy="30"
            rx="22"
            ry="18"
            fill={primaryColor}
            opacity={0.8}
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "house":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Roof */}
          <polygon points="40,8 8,42 72,42" fill={secondaryColor} />
          {/* Walls */}
          <rect
            x="14"
            y="42"
            width="52"
            height="30"
            rx="2"
            fill={primaryColor}
          />
          {/* Door */}
          <rect
            x="32"
            y="52"
            width="16"
            height="20"
            rx="2"
            fill={secondaryColor}
            opacity={0.6}
          />
          {/* Window */}
          <rect
            x="20"
            y="48"
            width="10"
            height="10"
            rx="1"
            fill="#E3F2FD"
            stroke={secondaryColor}
            strokeWidth="1"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "flower":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M40 78 Q31 60 41 37"
            fill="none"
            stroke="#2E7D32"
            strokeWidth="6"
            strokeLinecap="round"
            opacity={partOpacity("stem")}
          />
          <g opacity={partOpacity("leaves")}>
            {[
              { cx: 53, cy: 62, rx: 14, ry: 7, rotation: -28 },
              { cx: 27, cy: 68, rx: 12, ry: 6, rotation: 28 },
            ].map((leaf) => (
              <g key={`${leaf.cx}-${leaf.cy}`}>
                <ellipse
                  cx={leaf.cx}
                  cy={leaf.cy}
                  rx={leaf.rx}
                  ry={leaf.ry}
                  fill="#F5F1E8"
                  stroke="#A99C8D"
                  strokeWidth="1.8"
                  transform={`rotate(${leaf.rotation} ${leaf.cx} ${leaf.cy})`}
                />
                <ellipse
                  cx={leaf.cx}
                  cy={leaf.cy}
                  rx={leaf.rx}
                  ry={leaf.ry}
                  fill={secondaryColor}
                  fillOpacity={colorProgress?.leaves ?? 1}
                  stroke={flowerPart === "leaves" ? "#2E7D32" : "none"}
                  strokeWidth="2"
                  transform={`rotate(${leaf.rotation} ${leaf.cx} ${leaf.cy})`}
                />
              </g>
            ))}
          </g>
          <g opacity={partOpacity("petals")}>
            {[0, 60, 120, 180, 240, 300].map((angle) => {
              const cx = 40 + 14 * Math.cos((angle * Math.PI) / 180);
              const cy = 29 + 14 * Math.sin((angle * Math.PI) / 180);
              const rotation = `rotate(${angle - 90} ${cx} ${cy})`;
              return (
                <g key={`petal-${angle}`}>
                  <ellipse
                    cx={cx}
                    cy={cy}
                    rx="11"
                    ry="17"
                    transform={rotation}
                    fill="#F5F1E8"
                    stroke="#A99C8D"
                    strokeWidth="1.8"
                  />
                  <ellipse
                    cx={cx}
                    cy={cy}
                    rx="11"
                    ry="17"
                    transform={rotation}
                    fill={primaryColor}
                    fillOpacity={colorProgress?.petals ?? 1}
                    stroke={flowerPart === "petals" ? "#C62828" : "none"}
                    strokeWidth="2"
                  />
                </g>
              );
            })}
          </g>
          <g opacity={partOpacity("center")}>
            <circle
              cx="40"
              cy="29"
              r="9"
              fill="#FFF4D6"
              stroke="#A99C8D"
              strokeWidth="1.5"
            />
            <circle
              cx="40"
              cy="29"
              r="9"
              fill="#FFF176"
              fillOpacity={colorProgress?.center ?? 1}
              stroke={
                flowerPart === "center"
                  ? "#E65100"
                  : colorProgress?.center
                    ? "#F9A825"
                    : "none"
              }
              strokeWidth={flowerPart === "center" ? 3 : 1.5}
            />
          </g>
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "bird":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Body */}
          <ellipse cx="40" cy="40" rx="22" ry="16" fill={primaryColor} />
          {/* Head */}
          <circle cx="58" cy="32" r="10" fill={primaryColor} />
          {/* Beak */}
          <polygon points="68,30 76,33 68,36" fill="#FF8F00" />
          {/* Eye */}
          <circle cx="60" cy="30" r="2.5" fill="#333333" />
          {/* Wing */}
          <ellipse cx="34" cy="36" rx="14" ry="8" fill={secondaryColor} />
          {/* Tail */}
          <polygon points="18,36 8,28 10,44" fill={secondaryColor} />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "fish":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Body */}
          <ellipse cx="42" cy="38" rx="24" ry="14" fill={primaryColor} />
          {/* Tail */}
          <polygon points="18,38 4,26 4,50" fill={secondaryColor} />
          {/* Eye */}
          <circle cx="54" cy="35" r="4" fill="#FFFFFF" />
          <circle cx="55" cy="35" r="2" fill="#333333" />
          {/* Fin */}
          <ellipse
            cx="36"
            cy="28"
            rx="8"
            ry="5"
            fill={secondaryColor}
            opacity={0.6}
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "cat":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Body */}
          <ellipse cx="40" cy="48" rx="20" ry="16" fill={primaryColor} />
          {/* Head */}
          <circle cx="40" cy="28" r="18" fill={primaryColor} />
          {/* Ears */}
          <polygon
            points="26,16 22,2 34,12"
            fill={primaryColor}
            stroke={secondaryColor}
            strokeWidth="1"
          />
          <polygon
            points="54,16 58,2 46,12"
            fill={primaryColor}
            stroke={secondaryColor}
            strokeWidth="1"
          />
          {/* Inner ears */}
          <polygon points="27,15 24,6 33,13" fill="#FFAB91" />
          <polygon points="53,15 56,6 47,13" fill="#FFAB91" />
          {/* Eyes */}
          <circle cx="33" cy="26" r="4" fill="#FFFFFF" />
          <circle cx="47" cy="26" r="4" fill="#FFFFFF" />
          <circle cx="34" cy="26" r="2" fill="#333333" />
          <circle cx="48" cy="26" r="2" fill="#333333" />
          {/* Nose */}
          <polygon points="40,31 38,33 42,33" fill="#FF8A65" />
          {/* Whiskers */}
          <line
            x1="20"
            y1="30"
            x2="32"
            y2="32"
            stroke={secondaryColor}
            strokeWidth="1"
          />
          <line
            x1="20"
            y1="34"
            x2="32"
            y2="34"
            stroke={secondaryColor}
            strokeWidth="1"
          />
          <line
            x1="48"
            y1="32"
            x2="60"
            y2="30"
            stroke={secondaryColor}
            strokeWidth="1"
          />
          <line
            x1="48"
            y1="34"
            x2="60"
            y2="34"
            stroke={secondaryColor}
            strokeWidth="1"
          />
          {/* Tail */}
          <path
            d="M 58 50 Q 72 36 66 26"
            fill="none"
            stroke={primaryColor}
            strokeWidth="4"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "dog":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Body */}
          <ellipse cx="40" cy="50" rx="22" ry="16" fill={primaryColor} />
          {/* Head */}
          <circle cx="40" cy="28" r="18" fill={primaryColor} />
          {/* Floppy ears */}
          <ellipse
            cx="20"
            cy="30"
            rx="10"
            ry="16"
            fill={secondaryColor}
            transform="rotate(-15 20 30)"
          />
          <ellipse
            cx="60"
            cy="30"
            rx="10"
            ry="16"
            fill={secondaryColor}
            transform="rotate(15 60 30)"
          />
          {/* Eyes */}
          <circle cx="33" cy="25" r="4" fill="#FFFFFF" />
          <circle cx="47" cy="25" r="4" fill="#FFFFFF" />
          <circle cx="34" cy="25" r="2.2" fill="#333333" />
          <circle cx="48" cy="25" r="2.2" fill="#333333" />
          {/* Nose */}
          <ellipse cx="40" cy="33" rx="4" ry="3" fill="#333333" />
          {/* Mouth */}
          <path
            d="M 36 36 Q 40 40 44 36"
            fill="none"
            stroke="#333333"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          {/* Tail */}
          <path
            d="M 60 48 Q 72 38 68 28"
            fill="none"
            stroke={primaryColor}
            strokeWidth="4"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "cloud":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <circle cx="30" cy="40" r="16" fill={primaryColor} />
          <circle cx="48" cy="36" r="20" fill={primaryColor} />
          <circle cx="64" cy="42" r="14" fill={primaryColor} />
          <rect
            x="20"
            y="40"
            width="52"
            height="16"
            rx="4"
            fill={primaryColor}
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "rainbow":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {["#E53935", "#FB8C00", "#FDD835", "#43A047", "#1E88E5"].map(
            (color, index) => (
              <path
                key={color}
                d={`M ${10 + index * 4} 58 A ${30 - index * 4} ${30 - index * 4} 0 0 1 ${70 - index * 4} 58`}
                fill="none"
                stroke={color}
                strokeWidth="5"
                strokeLinecap="round"
              />
            ),
          )}
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight="700"
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "mountain":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <polygon points="40,8 8,68 72,68" fill={primaryColor} />
          <polygon points="40,8 32,24 48,24" fill="#FFFFFF" opacity={0.7} />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "river":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M 8 30 Q 24 20 40 30 Q 56 40 72 30"
            fill="none"
            stroke={primaryColor}
            strokeWidth="8"
            strokeLinecap="round"
          />
          <path
            d="M 8 50 Q 24 40 40 50 Q 56 60 72 50"
            fill="none"
            stroke={secondaryColor}
            strokeWidth="6"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "book":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Left page */}
          <rect
            x="10"
            y="14"
            width="28"
            height="44"
            rx="2"
            fill={primaryColor}
          />
          {/* Right page */}
          <rect
            x="42"
            y="14"
            width="28"
            height="44"
            rx="2"
            fill="#FFFFFF"
            stroke={primaryColor}
            strokeWidth="2"
          />
          {/* Spine */}
          <line
            x1="40"
            y1="12"
            x2="40"
            y2="60"
            stroke={secondaryColor}
            strokeWidth="3"
          />
          {/* Page lines */}
          <line
            x1="18"
            y1="26"
            x2="32"
            y2="26"
            stroke={secondaryColor}
            strokeWidth="1.5"
            opacity={0.4}
          />
          <line
            x1="18"
            y1="34"
            x2="32"
            y2="34"
            stroke={secondaryColor}
            strokeWidth="1.5"
            opacity={0.4}
          />
          <line
            x1="18"
            y1="42"
            x2="32"
            y2="42"
            stroke={secondaryColor}
            strokeWidth="1.5"
            opacity={0.4}
          />
          <line
            x1="50"
            y1="26"
            x2="64"
            y2="26"
            stroke="#B0BEC5"
            strokeWidth="1.5"
            opacity={0.4}
          />
          <line
            x1="50"
            y1="34"
            x2="64"
            y2="34"
            stroke="#B0BEC5"
            strokeWidth="1.5"
            opacity={0.4}
          />
          <line
            x1="50"
            y1="42"
            x2="64"
            y2="42"
            stroke="#B0BEC5"
            strokeWidth="1.5"
            opacity={0.4}
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "sun":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <radialGradient id="itemSunGrad" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#FFF176" />
              <stop offset="100%" stopColor="#FFB300" />
            </radialGradient>
          </defs>
          {[0, 45, 90, 135, 180, 225, 270, 315].map((angle) => (
            <polygon
              key={`item-ray-${angle}`}
              points="37,6 43,6 40,16"
              fill="#FFD54F"
              transform={`rotate(${angle} 40 40)`}
            />
          ))}
          <circle cx="40" cy="40" r="18" fill="url(#itemSunGrad)" />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "moon":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <radialGradient id="itemMoonGrad" cx="40%" cy="40%" r="60%">
              <stop offset="0%" stopColor="#FFF9C4" />
              <stop offset="100%" stopColor="#F9A825" />
            </radialGradient>
          </defs>
          <circle cx="40" cy="38" r="24" fill="url(#itemMoonGrad)" />
          <circle
            cx="52"
            cy="32"
            r="20"
            fill={viewBoxH > 80 ? "#FFF3E0" : "#1B2838"}
          />
          <circle cx="30" cy="34" r="3" fill="#FBC02D" opacity={0.35} />
          <circle cx="36" cy="48" r="2" fill="#FBC02D" opacity={0.3} />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "star":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <linearGradient
              id="itemStarGrad"
              x1="0%"
              y1="0%"
              x2="100%"
              y2="100%"
            >
              <stop offset="0%" stopColor="#FFF176" />
              <stop offset="100%" stopColor="#FFC107" />
            </linearGradient>
          </defs>
          <polygon
            points="40,6 47,28 70,28 52,42 58,64 40,50 22,64 28,42 10,28 33,28"
            fill="url(#itemStarGrad)"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "monkey":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Ears */}
          <circle cx="16" cy="28" r="10" fill={secondaryColor} />
          <circle cx="64" cy="28" r="10" fill={secondaryColor} />
          <circle cx="16" cy="28" r="6" fill="#FFCCBC" />
          <circle cx="64" cy="28" r="6" fill="#FFCCBC" />
          {/* Head */}
          <circle cx="40" cy="34" r="24" fill={primaryColor} />
          {/* Face */}
          <ellipse cx="40" cy="40" rx="16" ry="14" fill="#FFCCBC" />
          {/* Eyes */}
          <circle cx="32" cy="32" r="4" fill="#FFFFFF" />
          <circle cx="48" cy="32" r="4" fill="#FFFFFF" />
          <circle cx="33" cy="32" r="2.2" fill="#333333" />
          <circle cx="49" cy="32" r="2.2" fill="#333333" />
          {/* Nose */}
          <ellipse cx="40" cy="40" rx="3" ry="2" fill={secondaryColor} />
          {/* Smile */}
          <path
            d="M 34 45 Q 40 52 46 45"
            fill="none"
            stroke="#333333"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "rabbit":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Ears */}
          <ellipse cx="30" cy="12" rx="7" ry="18" fill={primaryColor} />
          <ellipse cx="50" cy="12" rx="7" ry="18" fill={primaryColor} />
          <ellipse cx="30" cy="12" rx="4" ry="14" fill="#F8BBD0" />
          <ellipse cx="50" cy="12" rx="4" ry="14" fill="#F8BBD0" />
          {/* Head */}
          <circle cx="40" cy="40" r="22" fill={primaryColor} />
          {/* Eyes */}
          <circle cx="32" cy="36" r="4" fill="#FFFFFF" />
          <circle cx="48" cy="36" r="4" fill="#FFFFFF" />
          <circle cx="33" cy="36" r="2.2" fill="#E91E63" />
          <circle cx="49" cy="36" r="2.2" fill="#E91E63" />
          {/* Nose */}
          <ellipse cx="40" cy="43" rx="2.5" ry="2" fill="#F8BBD0" />
          {/* Whiskers */}
          <line
            x1="22"
            y1="42"
            x2="32"
            y2="44"
            stroke="#BDBDBD"
            strokeWidth="1"
          />
          <line
            x1="22"
            y1="46"
            x2="32"
            y2="45"
            stroke="#BDBDBD"
            strokeWidth="1"
          />
          <line
            x1="58"
            y1="42"
            x2="48"
            y2="44"
            stroke="#BDBDBD"
            strokeWidth="1"
          />
          <line
            x1="58"
            y1="46"
            x2="48"
            y2="45"
            stroke="#BDBDBD"
            strokeWidth="1"
          />
          {/* Mouth */}
          <path
            d="M 37 47 Q 40 50 43 47"
            fill="none"
            stroke="#BDBDBD"
            strokeWidth="1"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "bear":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Ears */}
          <circle cx="18" cy="22" r="10" fill={primaryColor} />
          <circle cx="62" cy="22" r="10" fill={primaryColor} />
          <circle cx="18" cy="22" r="6" fill={secondaryColor} />
          <circle cx="62" cy="22" r="6" fill={secondaryColor} />
          {/* Head */}
          <circle cx="40" cy="38" r="24" fill={primaryColor} />
          {/* Muzzle */}
          <ellipse cx="40" cy="46" rx="12" ry="9" fill="#BCAAA4" />
          {/* Eyes */}
          <circle cx="32" cy="34" r="3.5" fill="#FFFFFF" />
          <circle cx="48" cy="34" r="3.5" fill="#FFFFFF" />
          <circle cx="33" cy="34" r="2" fill="#333333" />
          <circle cx="49" cy="34" r="2" fill="#333333" />
          {/* Nose */}
          <ellipse cx="40" cy="43" rx="4" ry="3" fill={secondaryColor} />
          {/* Mouth */}
          <path
            d="M 36 49 Q 40 53 44 49"
            fill="none"
            stroke="#333333"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "panda":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Ears */}
          <circle cx="18" cy="22" r="10" fill={secondaryColor} />
          <circle cx="62" cy="22" r="10" fill={secondaryColor} />
          {/* Head */}
          <circle cx="40" cy="38" r="24" fill={primaryColor} />
          {/* Eye patches */}
          <ellipse cx="30" cy="34" rx="9" ry="7" fill={secondaryColor} />
          <ellipse cx="50" cy="34" rx="9" ry="7" fill={secondaryColor} />
          {/* Eyes */}
          <circle cx="30" cy="34" r="4" fill="#FFFFFF" />
          <circle cx="50" cy="34" r="4" fill="#FFFFFF" />
          <circle cx="31" cy="34" r="2.2" fill="#333333" />
          <circle cx="51" cy="34" r="2.2" fill="#333333" />
          {/* Nose */}
          <ellipse cx="40" cy="43" rx="4" ry="3" fill={secondaryColor} />
          {/* Mouth */}
          <path
            d="M 36 48 Q 40 52 44 48"
            fill="none"
            stroke="#333333"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "penguin":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Body */}
          <ellipse cx="40" cy="46" rx="22" ry="26" fill={primaryColor} />
          {/* Belly */}
          <ellipse cx="40" cy="50" rx="14" ry="18" fill="#FFFFFF" />
          {/* Flippers */}
          <ellipse
            cx="16"
            cy="46"
            rx="6"
            ry="14"
            fill={primaryColor}
            transform="rotate(15 16 46)"
          />
          <ellipse
            cx="64"
            cy="46"
            rx="6"
            ry="14"
            fill={primaryColor}
            transform="rotate(-15 64 46)"
          />
          {/* Eyes */}
          <circle cx="32" cy="30" r="4" fill="#FFFFFF" />
          <circle cx="48" cy="30" r="4" fill="#FFFFFF" />
          <circle cx="33" cy="30" r="2.2" fill="#333333" />
          <circle cx="49" cy="30" r="2.2" fill="#333333" />
          {/* Beak */}
          <polygon points="37,38 43,38 40,44" fill={secondaryColor} />
          {/* Feet */}
          <ellipse cx="32" cy="70" rx="8" ry="3" fill={secondaryColor} />
          <ellipse cx="48" cy="70" rx="8" ry="3" fill={secondaryColor} />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "elephant":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Ears */}
          <ellipse cx="16" cy="32" rx="14" ry="18" fill={secondaryColor} />
          <ellipse cx="64" cy="32" rx="14" ry="18" fill={secondaryColor} />
          {/* Head */}
          <circle cx="40" cy="34" r="22" fill={primaryColor} />
          {/* Trunk */}
          <path
            d="M 40 44 Q 38 54 34 62 Q 32 66 36 66 Q 40 66 42 62 Q 44 54 42 44"
            fill={primaryColor}
            stroke={secondaryColor}
            strokeWidth="1"
          />
          {/* Eyes */}
          <circle cx="32" cy="30" r="3.5" fill="#FFFFFF" />
          <circle cx="48" cy="30" r="3.5" fill="#FFFFFF" />
          <circle cx="33" cy="30" r="2" fill="#333333" />
          <circle cx="49" cy="30" r="2" fill="#333333" />
          {/* Tusks */}
          <path
            d="M 34 48 Q 30 54 32 56"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <path
            d="M 46 48 Q 50 54 48 56"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "lion":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Mane */}
          {[0, 40, 80, 120, 160, 200, 240, 280, 320].map((angle) => (
            <circle
              key={`mane-${angle}`}
              cx={40 + 22 * Math.cos((angle * Math.PI) / 180)}
              cy={36 + 22 * Math.sin((angle * Math.PI) / 180)}
              r="10"
              fill={secondaryColor}
            />
          ))}
          {/* Head */}
          <circle cx="40" cy="36" r="20" fill={primaryColor} />
          {/* Eyes */}
          <circle cx="33" cy="32" r="3.5" fill="#FFFFFF" />
          <circle cx="47" cy="32" r="3.5" fill="#FFFFFF" />
          <circle cx="34" cy="32" r="2" fill="#333333" />
          <circle cx="48" cy="32" r="2" fill="#333333" />
          {/* Nose */}
          <ellipse cx="40" cy="40" rx="4" ry="3" fill={secondaryColor} />
          {/* Mouth */}
          <path
            d="M 36 45 Q 40 49 44 45"
            fill="none"
            stroke="#333333"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "giraffe":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Neck */}
          <rect
            x="34"
            y="24"
            width="12"
            height="36"
            rx="4"
            fill={primaryColor}
          />
          {/* Spots on neck */}
          <circle cx="38" cy="34" r="3" fill={secondaryColor} opacity={0.6} />
          <circle cx="42" cy="44" r="2.5" fill={secondaryColor} opacity={0.6} />
          <circle cx="37" cy="52" r="2" fill={secondaryColor} opacity={0.6} />
          {/* Head */}
          <ellipse cx="40" cy="18" rx="12" ry="10" fill={primaryColor} />
          {/* Ossicones (horns) */}
          <line
            x1="34"
            y1="10"
            x2="34"
            y2="4"
            stroke={secondaryColor}
            strokeWidth="3"
            strokeLinecap="round"
          />
          <line
            x1="46"
            y1="10"
            x2="46"
            y2="4"
            stroke={secondaryColor}
            strokeWidth="3"
            strokeLinecap="round"
          />
          <circle cx="34" cy="4" r="2.5" fill={secondaryColor} />
          <circle cx="46" cy="4" r="2.5" fill={secondaryColor} />
          {/* Eyes */}
          <circle cx="35" cy="17" r="3" fill="#FFFFFF" />
          <circle cx="45" cy="17" r="3" fill="#FFFFFF" />
          <circle cx="36" cy="17" r="1.8" fill="#333333" />
          <circle cx="46" cy="17" r="1.8" fill="#333333" />
          {/* Mouth */}
          <path
            d="M 37 23 Q 40 26 43 23"
            fill="none"
            stroke="#333333"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          {/* Body */}
          <ellipse cx="40" cy="68" rx="18" ry="10" fill={primaryColor} />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "frog":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Body */}
          <ellipse cx="40" cy="50" rx="24" ry="18" fill={primaryColor} />
          {/* Belly */}
          <ellipse cx="40" cy="54" rx="16" ry="12" fill="#A5D6A7" />
          {/* Head */}
          <ellipse cx="40" cy="32" rx="20" ry="14" fill={primaryColor} />
          {/* Eye bumps */}
          <circle cx="28" cy="24" r="10" fill={primaryColor} />
          <circle cx="52" cy="24" r="10" fill={primaryColor} />
          {/* Eyes */}
          <circle cx="28" cy="24" r="6" fill="#FFFFFF" />
          <circle cx="52" cy="24" r="6" fill="#FFFFFF" />
          <circle cx="29" cy="24" r="3" fill="#333333" />
          <circle cx="53" cy="24" r="3" fill="#333333" />
          {/* Mouth */}
          <path
            d="M 26 38 Q 40 46 54 38"
            fill="none"
            stroke={secondaryColor}
            strokeWidth="2"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "butterfly":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Left wings */}
          <ellipse cx="22" cy="30" rx="16" ry="12" fill={primaryColor} />
          <ellipse
            cx="24"
            cy="50"
            rx="12"
            ry="10"
            fill={primaryColor}
            opacity={0.8}
          />
          {/* Right wings */}
          <ellipse cx="58" cy="30" rx="16" ry="12" fill={primaryColor} />
          <ellipse
            cx="56"
            cy="50"
            rx="12"
            ry="10"
            fill={primaryColor}
            opacity={0.8}
          />
          {/* Wing patterns */}
          <circle cx="22" cy="30" r="5" fill={secondaryColor} opacity={0.6} />
          <circle cx="58" cy="30" r="5" fill={secondaryColor} opacity={0.6} />
          <circle cx="24" cy="50" r="3.5" fill={secondaryColor} opacity={0.6} />
          <circle cx="56" cy="50" r="3.5" fill={secondaryColor} opacity={0.6} />
          {/* Body */}
          <ellipse cx="40" cy="40" rx="4" ry="18" fill="#333333" />
          {/* Antennae */}
          <line
            x1="38"
            y1="24"
            x2="32"
            y2="14"
            stroke="#333333"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <line
            x1="42"
            y1="24"
            x2="48"
            y2="14"
            stroke="#333333"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx="32" cy="14" r="2" fill="#333333" />
          <circle cx="48" cy="14" r="2" fill="#333333" />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "bee":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Wings */}
          <ellipse
            cx="28"
            cy="24"
            rx="14"
            ry="10"
            fill="#E3F2FD"
            opacity={0.7}
          />
          <ellipse
            cx="52"
            cy="24"
            rx="14"
            ry="10"
            fill="#E3F2FD"
            opacity={0.7}
          />
          {/* Body */}
          <ellipse cx="40" cy="38" rx="18" ry="16" fill={primaryColor} />
          {/* Stripes */}
          <rect
            x="24"
            y="32"
            width="32"
            height="4"
            rx="2"
            fill={secondaryColor}
          />
          <rect
            x="26"
            y="40"
            width="28"
            height="4"
            rx="2"
            fill={secondaryColor}
          />
          <rect
            x="28"
            y="48"
            width="24"
            height="3"
            rx="1.5"
            fill={secondaryColor}
          />
          {/* Eyes */}
          <circle cx="34" cy="30" r="3" fill="#FFFFFF" />
          <circle cx="46" cy="30" r="3" fill="#FFFFFF" />
          <circle cx="35" cy="30" r="1.8" fill="#333333" />
          <circle cx="47" cy="30" r="1.8" fill="#333333" />
          {/* Antennae */}
          <line
            x1="36"
            y1="22"
            x2="30"
            y2="12"
            stroke="#333333"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <line
            x1="44"
            y1="22"
            x2="50"
            y2="12"
            stroke="#333333"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx="30" cy="12" r="2" fill="#333333" />
          <circle cx="50" cy="12" r="2" fill="#333333" />
          {/* Stinger */}
          <polygon points="38,54 42,54 40,60" fill={secondaryColor} />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "snake":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Body coil */}
          <path
            d="M 20 20 Q 60 20 60 36 Q 60 52 20 52 Q 20 68 60 68"
            fill="none"
            stroke={primaryColor}
            strokeWidth="10"
            strokeLinecap="round"
          />
          {/* Belly highlight */}
          <path
            d="M 20 20 Q 60 20 60 36 Q 60 52 20 52 Q 20 68 60 68"
            fill="none"
            stroke="#A5D6A7"
            strokeWidth="4"
            strokeLinecap="round"
          />
          {/* Head */}
          <ellipse cx="20" cy="16" rx="8" ry="6" fill={primaryColor} />
          {/* Eyes */}
          <circle cx="17" cy="14" r="2.5" fill="#FFFFFF" />
          <circle cx="24" cy="14" r="2.5" fill="#FFFFFF" />
          <circle cx="17" cy="14" r="1.3" fill="#333333" />
          <circle cx="24" cy="14" r="1.3" fill="#333333" />
          {/* Tongue */}
          <line
            x1="12"
            y1="18"
            x2="6"
            y2="16"
            stroke="#E53935"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <line
            x1="12"
            y1="18"
            x2="6"
            y2="20"
            stroke="#E53935"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          {/* Pattern dots */}
          <circle cx="40" cy="28" r="3" fill={secondaryColor} opacity={0.5} />
          <circle cx="40" cy="44" r="3" fill={secondaryColor} opacity={0.5} />
          <circle cx="40" cy="60" r="3" fill={secondaryColor} opacity={0.5} />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "turtle":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Shell */}
          <ellipse cx="40" cy="42" rx="24" ry="18" fill={primaryColor} />
          {/* Shell pattern */}
          <path
            d="M 28 42 Q 40 30 52 42"
            fill="none"
            stroke="#388E3C"
            strokeWidth="1.5"
          />
          <path
            d="M 24 42 Q 40 50 56 42"
            fill="none"
            stroke="#388E3C"
            strokeWidth="1.5"
          />
          <line
            x1="40"
            y1="26"
            x2="40"
            y2="58"
            stroke="#388E3C"
            strokeWidth="1"
          />
          {/* Head */}
          <circle cx="16" cy="38" r="8" fill="#66BB6A" />
          {/* Eyes */}
          <circle cx="13" cy="36" r="2.5" fill="#FFFFFF" />
          <circle cx="14" cy="36" r="1.5" fill="#333333" />
          {/* Legs */}
          <ellipse cx="26" cy="58" rx="5" ry="4" fill="#66BB6A" />
          <ellipse cx="54" cy="58" rx="5" ry="4" fill="#66BB6A" />
          {/* Tail */}
          <polygon points="64,44 70,42 64,46" fill="#66BB6A" />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "owl":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Ear tufts */}
          <polygon points="24,18 20,4 30,14" fill={primaryColor} />
          <polygon points="56,18 60,4 50,14" fill={primaryColor} />
          {/* Body */}
          <ellipse cx="40" cy="48" rx="22" ry="22" fill={primaryColor} />
          {/* Belly */}
          <ellipse cx="40" cy="54" rx="14" ry="14" fill="#D7CCC8" />
          {/* Belly pattern */}
          <path
            d="M 32 48 Q 36 52 32 56"
            fill="none"
            stroke={primaryColor}
            strokeWidth="1"
            opacity={0.4}
          />
          <path
            d="M 40 46 Q 44 50 40 54"
            fill="none"
            stroke={primaryColor}
            strokeWidth="1"
            opacity={0.4}
          />
          <path
            d="M 48 48 Q 52 52 48 56"
            fill="none"
            stroke={primaryColor}
            strokeWidth="1"
            opacity={0.4}
          />
          {/* Eye circles */}
          <circle cx="30" cy="32" r="10" fill="#FFFFFF" />
          <circle cx="50" cy="32" r="10" fill="#FFFFFF" />
          {/* Eyes */}
          <circle cx="30" cy="32" r="5" fill={secondaryColor} />
          <circle cx="50" cy="32" r="5" fill={secondaryColor} />
          <circle cx="30" cy="32" r="2.5" fill="#333333" />
          <circle cx="50" cy="32" r="2.5" fill="#333333" />
          {/* Beak */}
          <polygon points="37,40 43,40 40,46" fill="#FF8F00" />
          {/* Wings */}
          <path
            d="M 16 44 Q 10 36 16 30 Q 18 38 20 44"
            fill={secondaryColor}
            opacity={0.3}
          />
          <path
            d="M 64 44 Q 70 36 64 30 Q 62 38 60 44"
            fill={secondaryColor}
            opacity={0.3}
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "horse":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Neck */}
          <path
            d="M 30 38 Q 28 24 34 14 L 46 14 Q 52 24 50 38 Z"
            fill={primaryColor}
          />
          {/* Head */}
          <ellipse cx="40" cy="14" rx="14" ry="10" fill={primaryColor} />
          {/* Mane */}
          <path d="M 32 14 Q 28 20 30 28 Q 32 20 34 14" fill={secondaryColor} />
          <path d="M 34 12 Q 30 18 32 26 Q 34 18 36 12" fill={secondaryColor} />
          {/* Eyes */}
          <circle cx="34" cy="12" r="3" fill="#FFFFFF" />
          <circle cx="46" cy="12" r="3" fill="#FFFFFF" />
          <circle cx="35" cy="12" r="1.8" fill="#333333" />
          <circle cx="47" cy="12" r="1.8" fill="#333333" />
          {/* Nostrils */}
          <circle cx="30" cy="18" r="1.5" fill={secondaryColor} />
          <circle cx="36" cy="18" r="1.5" fill={secondaryColor} />
          {/* Body */}
          <ellipse cx="40" cy="56" rx="22" ry="14" fill={primaryColor} />
          {/* Legs */}
          <rect
            x="24"
            y="66"
            width="5"
            height="10"
            rx="2"
            fill={primaryColor}
          />
          <rect
            x="35"
            y="66"
            width="5"
            height="10"
            rx="2"
            fill={primaryColor}
          />
          <rect
            x="46"
            y="66"
            width="5"
            height="10"
            rx="2"
            fill={primaryColor}
          />
          <rect
            x="55"
            y="66"
            width="5"
            height="10"
            rx="2"
            fill={primaryColor}
          />
          {/* Hooves */}
          <rect
            x="23"
            y="74"
            width="7"
            height="3"
            rx="1"
            fill={secondaryColor}
          />
          <rect
            x="34"
            y="74"
            width="7"
            height="3"
            rx="1"
            fill={secondaryColor}
          />
          <rect
            x="45"
            y="74"
            width="7"
            height="3"
            rx="1"
            fill={secondaryColor}
          />
          <rect
            x="54"
            y="74"
            width="7"
            height="3"
            rx="1"
            fill={secondaryColor}
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "cow":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Ears */}
          <ellipse
            cx="18"
            cy="22"
            rx="8"
            ry="5"
            fill={primaryColor}
            transform="rotate(-30 18 22)"
          />
          <ellipse
            cx="62"
            cy="22"
            rx="8"
            ry="5"
            fill={primaryColor}
            transform="rotate(30 62 22)"
          />
          {/* Head */}
          <circle cx="40" cy="30" r="20" fill={primaryColor} />
          {/* Spots */}
          <circle cx="32" cy="24" r="6" fill={secondaryColor} />
          <circle cx="50" cy="28" r="5" fill={secondaryColor} />
          {/* Eyes */}
          <circle cx="32" cy="30" r="3.5" fill="#FFFFFF" />
          <circle cx="48" cy="30" r="3.5" fill="#FFFFFF" />
          <circle cx="33" cy="30" r="2" fill="#333333" />
          <circle cx="49" cy="30" r="2" fill="#333333" />
          {/* Muzzle */}
          <ellipse cx="40" cy="42" rx="10" ry="7" fill="#FFCCBC" />
          {/* Nostrils */}
          <circle cx="36" cy="42" r="2" fill="#BCAAA4" />
          <circle cx="44" cy="42" r="2" fill="#BCAAA4" />
          {/* Horns */}
          <path
            d="M 30 14 Q 28 6 24 4"
            fill="none"
            stroke="#BCAAA4"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <path
            d="M 50 14 Q 52 6 56 4"
            fill="none"
            stroke="#BCAAA4"
            strokeWidth="3"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "pig":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Ears */}
          <polygon points="20,20 14,8 28,14" fill={primaryColor} />
          <polygon points="60,20 66,8 52,14" fill={primaryColor} />
          {/* Head */}
          <circle cx="40" cy="34" r="22" fill={primaryColor} />
          {/* Snout */}
          <ellipse cx="40" cy="42" rx="10" ry="7" fill={secondaryColor} />
          {/* Nostrils */}
          <circle cx="36" cy="42" r="2.5" fill="#C2185B" />
          <circle cx="44" cy="42" r="2.5" fill="#C2185B" />
          {/* Eyes */}
          <circle cx="32" cy="30" r="4" fill="#FFFFFF" />
          <circle cx="48" cy="30" r="4" fill="#FFFFFF" />
          <circle cx="33" cy="30" r="2.2" fill="#333333" />
          <circle cx="49" cy="30" r="2.2" fill="#333333" />
          {/* Smile */}
          <path
            d="M 34 46 Q 40 50 46 46"
            fill="none"
            stroke="#C2185B"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "chicken":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Comb */}
          <path
            d="M 36 12 Q 34 6 38 8 Q 40 4 42 8 Q 46 6 44 12"
            fill="#E53935"
          />
          {/* Head */}
          <circle cx="40" cy="24" r="14" fill={primaryColor} />
          {/* Body */}
          <ellipse cx="40" cy="50" rx="20" ry="16" fill="#FFF9C4" />
          {/* Wing */}
          <ellipse
            cx="54"
            cy="48"
            rx="10"
            ry="12"
            fill={secondaryColor}
            opacity={0.3}
          />
          {/* Eyes */}
          <circle cx="34" cy="22" r="3" fill="#FFFFFF" />
          <circle cx="46" cy="22" r="3" fill="#FFFFFF" />
          <circle cx="35" cy="22" r="1.8" fill="#333333" />
          <circle cx="47" cy="22" r="1.8" fill="#333333" />
          {/* Beak */}
          <polygon points="44,28 52,26 44,32" fill="#FF8F00" />
          {/* Wattle */}
          <ellipse cx="42" cy="34" rx="3" ry="4" fill="#E53935" />
          {/* Tail */}
          <path d="M 58 44 Q 66 36 68 42 Q 64 38 62 46" fill={secondaryColor} />
          {/* Legs */}
          <line
            x1="34"
            y1="64"
            x2="30"
            y2="74"
            stroke="#FF8F00"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <line
            x1="46"
            y1="64"
            x2="50"
            y2="74"
            stroke="#FF8F00"
            strokeWidth="2"
            strokeLinecap="round"
          />
          {/* Feet */}
          <path
            d="M 26 74 L 30 74 L 34 74"
            fill="none"
            stroke="#FF8F00"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path
            d="M 46 74 L 50 74 L 54 74"
            fill="none"
            stroke="#FF8F00"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    case "banana":
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Banana body */}
          <path
            d="M 20 56 Q 10 30 34 14 Q 42 10 48 16 Q 30 20 28 54 Z"
            fill={primaryColor}
          />
          <path
            d="M 20 56 Q 10 30 34 14 Q 42 10 48 16 Q 30 20 28 54 Z"
            fill="none"
            stroke={secondaryColor}
            strokeWidth="1.5"
          />
          {/* Second banana */}
          <path
            d="M 28 56 Q 18 34 38 18 Q 46 14 52 20 Q 36 24 34 54 Z"
            fill={primaryColor}
            opacity={0.85}
          />
          <path
            d="M 28 56 Q 18 34 38 18 Q 46 14 52 20 Q 36 24 34 54 Z"
            fill="none"
            stroke={secondaryColor}
            strokeWidth="1"
          />
          {/* Tip */}
          <circle cx="50" cy="16" r="3" fill="#8D6E63" />
          {/* Stem */}
          <rect x="18" y="54" width="18" height="4" rx="2" fill="#8D6E63" />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );

    // circle, generic, and anything else fall through to the generic circle
    default:
      return (
        <svg
          width={size}
          height={size + 20}
          viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <circle cx="40" cy="36" r="30" fill={primaryColor} />
          <circle
            cx="40"
            cy="36"
            r="30"
            fill="none"
            stroke={secondaryColor}
            strokeWidth="2"
          />
          {label && (
            <text
              x="40"
              y={viewBoxH - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight={700}
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );
  }
};

const CHARACTER_SHAPES = new Set([
  "rabbit",
  "bear",
  "cat",
  "dog",
  "monkey",
  "panda",
  "penguin",
  "elephant",
  "lion",
  "giraffe",
  "frog",
  "butterfly",
  "bee",
  "snake",
  "turtle",
  "owl",
  "horse",
  "cow",
  "pig",
  "chicken",
]);

export const renderCharacter = (name: string, size: number, assetSrc?: string) => {
  if (assetSrc) {
    return (
      <Img
        src={assetSrc.startsWith("data:") ? assetSrc : staticFile(assetSrc)}
        alt={name}
        style={{ width: size, height: size, objectFit: "contain" }}
      />
    );
  }
  // 名称解析不到形象时会退到通用小朋友轮廓；保留 label，
  // 至少让画面能看出「这是谁」，不再是无字灰圆。
  const descriptor = resolveSvgItem(name);
  return CHARACTER_SHAPES.has(descriptor.shape) ? (
    <ItemSvg descriptor={descriptor} size={size} />
  ) : (
    <CharacterSvg descriptor={descriptor} size={size} />
  );
};

/** Render an item descriptor — uses shape-specific SVG */
export const renderItem = (
  name: string,
  size: number,
  flowerPart?: FlowerPart,
  colorProgress?: Record<FlowerPart, number>,
  showLabel = true,
) => {
  // 内置道具走 PropGlyph：与角色/道具舞台画同一份几何。否则「积木/滑梯/绘本」
  // 只在后端 prop-art 里有素材，story-scene 却按自己的词表画成灰圆。
  const propId = builtinPropIdFor(name);
  if (propId) {
    const glyph = builtinPropGlyph(propId, name, size);
    if (glyph) {
      const label = showLabel ? name.trim().slice(0, 4) : "";
      const height = size + (label ? 20 : 0);
      return (
        <svg
          width={size}
          height={height}
          viewBox={`0 0 ${size} ${height}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <g transform={`translate(${size / 2} ${size})`}>
            <PropGlyph glyph={glyph} height={size} />
          </g>
          {label && (
            <text
              x={size / 2}
              y={height - 4}
              textAnchor="middle"
              fontSize="12"
              fontFamily={FONT_FAMILY}
              fontWeight="700"
              fill="#333333"
            >
              {label}
            </text>
          )}
        </svg>
      );
    }
  }
  const resolved = resolveSvgItem(name);
  const descriptor = showLabel ? resolved : { ...resolved, label: "" };
  return (
    <ItemSvg
      descriptor={descriptor}
      size={size}
      flowerPart={flowerPart}
      colorProgress={colorProgress}
    />
  );
};

const speechCueFrame = (
  data: TeachingSlide,
  phrase: string,
): number | undefined => {
  const pages = data.subtitlePages;
  if (!pages?.length) return undefined;
  let spoken = "";
  for (const page of pages) {
    for (let index = 0; index < page.tokens.length; index += 1) {
      spoken += page.tokens[index];
      if (spoken.includes(phrase)) return page.starts[index];
    }
  }
  return undefined;
};

/** SVG background: wavy ground edge */
const WavyGroundSvg: React.FC<{
  width: number;
  height: number;
  groundY: number;
  color: string;
}> = ({ width, height, groundY, color }) => {
  const groundTop = groundY * height;
  const groundH = height - groundTop;
  // Create wavy top edge using a sine-like path
  const waveAmplitude = 8;
  const segments = 12;
  const segW = width / segments;
  let d = `M 0 ${groundTop}`;
  for (let i = 0; i < segments; i++) {
    const x1 = i * segW + segW / 4;
    const x2 = i * segW + (segW * 3) / 4;
    const x3 = (i + 1) * segW;
    const yOff = i % 2 === 0 ? -waveAmplitude : waveAmplitude;
    d += ` Q ${x1} ${groundTop + yOff} ${x2} ${groundTop}`;
    d += ` Q ${(x2 + x3) / 2} ${groundTop - yOff} ${x3} ${groundTop}`;
  }
  d += ` L ${width} ${height} L 0 ${height} Z`;

  return (
    <svg
      width={width}
      height={groundH + waveAmplitude}
      viewBox={`0 0 ${width} ${groundH + waveAmplitude}`}
      style={{
        position: "absolute",
        left: 0,
        top: groundTop - waveAmplitude,
        zIndex: 1,
      }}
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d={d} fill={color} />
    </svg>
  );
};

/** SVG indoor room background */
const IndoorRoomSvg: React.FC<{ width: number; height: number }> = ({
  width,
  height,
}) => (
  <svg
    width={width}
    height={height}
    style={{ position: "absolute", left: 0, top: 0, zIndex: 0 }}
    xmlns="http://www.w3.org/2000/svg"
  >
    {/* Back wall */}
    <rect x="0" y="0" width={width} height={height * 0.78} fill="#FFF3E0" />
    {/* Floor */}
    <rect
      x="0"
      y={height * 0.78}
      width={width}
      height={height * 0.22}
      fill="#D7CCC8"
    />
    {/* Wall-floor border */}
    <line
      x1="0"
      y1={height * 0.78}
      x2={width}
      y2={height * 0.78}
      stroke="#BCAAA4"
      strokeWidth="2"
    />
    {/* Window */}
    <rect
      x={width * 0.6}
      y={height * 0.12}
      width={width * 0.22}
      height={height * 0.3}
      rx="4"
      fill="#B3E5FC"
      stroke="#90A4AE"
      strokeWidth="2"
    />
    <line
      x1={width * 0.6 + width * 0.11}
      y1={height * 0.12}
      x2={width * 0.6 + width * 0.11}
      y2={height * 0.42}
      stroke="#90A4AE"
      strokeWidth="1.5"
    />
    <line
      x1={width * 0.6}
      y1={height * 0.27}
      x2={width * 0.6 + width * 0.22}
      y2={height * 0.27}
      stroke="#90A4AE"
      strokeWidth="1.5"
    />
    {/* Roof triangle */}
    <polygon
      points={`${width * 0.15},0 ${width * 0.5},${-60 + 10} ${width * 0.85},0`}
      fill="#A1887F"
    />
  </svg>
);

/** SVG gradient sky */
const SkyGradientSvg: React.FC<{
  width: number;
  height: number;
  isNight: boolean;
}> = ({ width, height, isNight }) => (
  <svg
    width={width}
    height={height}
    style={{ position: "absolute", left: 0, top: 0, zIndex: 0 }}
    xmlns="http://www.w3.org/2000/svg"
  >
    <defs>
      <linearGradient
        id={isNight ? "nightSky" : "daySky"}
        x1="0"
        y1="0"
        x2="0"
        y2="1"
      >
        {isNight ? (
          <>
            <stop offset="0%" stopColor="#0D1B2A" />
            <stop offset="100%" stopColor="#1B2838" />
          </>
        ) : (
          <>
            <stop offset="0%" stopColor="#64B5F6" />
            <stop offset="100%" stopColor="#87CEEB" />
          </>
        )}
      </linearGradient>
    </defs>
    <rect
      x="0"
      y="0"
      width={width}
      height={height}
      fill={`url(#${isNight ? "nightSky" : "daySky"})`}
    />
  </svg>
);

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export const StorySceneScene: React.FC<AnimatedSceneProps> = ({
  data,
  width,
  height,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const params: StorySceneParams = data.animationTemplate?.params ?? {};
  const bgType = params.bgType || "day";
  const characters = params.characters?.length
    ? params.characters
    : params.items?.length
      ? // 只有物品的幕不硬塞一个小男孩：实测里"蓝色圆脸 + 树 + 房子"就是这里的默认值
        []
      : [data.emoji || "boy"];
  const items = params.items?.length ? params.items : ["tree", "house"];
  const bgConfig = BG_CONFIGS[bgType] || BG_CONFIGS["day"];
  const durationFrames = data.durationFrames || 180;
  const flowerParts: FlowerPart[] = ["petals", "center", "stem", "leaves"];
  const firstItemShape = resolveSvgItem(items[0] || "").shape;
  const isFlowerShowcase = items.length === 1 && firstItemShape === "flower";
  const highlightedPart =
    params.showPartLabels && isFlowerShowcase
      ? flowerParts[
          Math.min(3, Math.floor(frame / Math.max(1, durationFrames / 4)))
        ]
      : undefined;
  const petalCue = speechCueFrame(data, "花瓣");
  const leafCue = speechCueFrame(data, "叶子");
  const centerCue = speechCueFrame(data, "花心");
  const petalsStart = Math.min(
    petalCue ?? durationFrames * 0.08,
    durationFrames * 0.14,
  );
  const leavesStart = Math.max(
    petalsStart + 12,
    Math.min(leafCue ?? durationFrames * 0.32, durationFrames * 0.4),
  );
  const centerStart = Math.max(
    leavesStart + 12,
    Math.min(centerCue ?? durationFrames * 0.56, durationFrames * 0.62),
  );
  const colorProgress: Record<FlowerPart, number> | undefined =
    params.coloring && isFlowerShowcase
      ? {
          petals: interpolate(frame, [petalsStart, leavesStart], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
          leaves: interpolate(
            frame,
            [leavesStart, Math.max(leavesStart + 12, centerStart - 8)],
            [0, 1],
            {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            },
          ),
          center: interpolate(
            frame,
            [
              centerStart,
              Math.min(durationFrames, centerStart + durationFrames * 0.28),
            ],
            [0, 1],
            {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            },
          ),
          stem: interpolate(frame, [0, Math.max(12, petalsStart)], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }
      : undefined;
  const artFlowerShowcase = Boolean(params.cleanBackground && isFlowerShowcase);
  const showcaseSize = artFlowerShowcase
    ? Math.max(params.itemSize || 0, params.showPartLabels ? 400 : 380)
    : params.showPartLabels
      ? Math.max(params.itemSize || 0, 210)
      : params.itemSize || 56;
  const showcaseX = artFlowerShowcase
    ? (width - showcaseSize) / 2
    : width * (params.itemX ?? 0.15);
  const showcaseY = artFlowerShowcase
    ? Math.min(
        bgConfig.groundY * height - showcaseSize * 0.72,
        height - showcaseSize - 54,
      ) -
      (params.celebrate
        ? interpolate(frame, [0, 35], [55, 0], { extrapolateRight: "clamp" })
        : 0)
    : bgConfig.groundY * height -
      showcaseSize * 0.72 -
      (params.celebrate
        ? interpolate(frame, [0, 35], [55, 0], { extrapolateRight: "clamp" })
        : 0);
  const partCallouts: Array<{
    part: FlowerPart;
    label: string;
    target: { x: number; y: number };
    labelAt: { x: number; y: number };
  }> = [
    {
      part: "petals",
      label: "花瓣",
      target: {
        x: showcaseX + showcaseSize * 0.43,
        y: showcaseY + showcaseSize * 0.18,
      },
      labelAt: {
        x: showcaseX + showcaseSize + 28,
        y: showcaseY + showcaseSize * 0.08,
      },
    },
    {
      part: "center",
      label: "花心",
      target: {
        x: showcaseX + showcaseSize * 0.5,
        y: showcaseY + showcaseSize * 0.305,
      },
      labelAt: {
        x: showcaseX + showcaseSize + 28,
        y: showcaseY + showcaseSize * 0.34,
      },
    },
    {
      part: "stem",
      label: "花茎",
      target: {
        x: showcaseX + showcaseSize * 0.5,
        y: showcaseY + showcaseSize * 0.82,
      },
      labelAt: { x: showcaseX - 54, y: showcaseY + showcaseSize * 0.82 },
    },
    {
      part: "leaves",
      label: "叶子",
      target: {
        x: showcaseX + showcaseSize * 0.64,
        y: showcaseY + showcaseSize * 0.65,
      },
      labelAt: {
        x: showcaseX + showcaseSize + 28,
        y: showcaseY + showcaseSize * 0.69,
      },
    },
  ];

  // Title entrance
  const titleSpring = spring({ frame, fps, config: SPRING_CONFIGS.snappy });
  const titleOpacity = interpolate(titleSpring, [0, 1], [0, 1]);

  const characterSize = Math.max(60, Math.min(140, params.characterSize || 60));
  const charBaseX = width * (params.characterX ?? (artFlowerShowcase ? 0.16 : 0.35));
  const charSlideX =
    Math.sin((frame / fps) * 1.45) * (artFlowerShowcase ? 10 : 28);

  const fullSpeech = params.speech || data.narration || "";
  const firstSentence = fullSpeech.split(/[。！？!?]/)[0] || fullSpeech;
  const speechText =
    firstSentence.length > 42 ? `${firstSentence.slice(0, 41)}…` : firstSentence;
  const speechTop =
    params.speechY === undefined
      ? bgConfig.groundY * height - 116
      : Math.max(120, Math.min(height - 170, height * params.speechY));
  const speechOpacity = interpolate(frame, [30, 45], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const speechScale = spring({
    frame: Math.max(0, frame - 30),
    fps,
    config: SPRING_CONFIGS.bouncy,
  });

  // Stars for night mode
  const nightStars =
    bgType === "night"
      ? Array.from({ length: 8 }).map((_, i) => ({
          x: 0.05 + ((i * 0.12) % 0.9),
          y: 0.05 + ((i * 0.17 + 0.03) % 0.55),
          size: 14 + (i % 3) * 6,
        }))
      : [];

  return (
    <AbsoluteFill
      style={{
        backgroundColor: bgConfig.skyColor,
        overflow: "hidden",
      }}
    >
      {/* Sky gradient background */}
      {data.backgroundAssetSrc ? (
        <Img src={data.backgroundAssetSrc.startsWith("data:") ? data.backgroundAssetSrc : staticFile(data.backgroundAssetSrc)}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%",
            objectFit: data.backgroundAssetSrc.startsWith("data:") ? "contain" : "cover" }} />
      ) : <>
      <SkyGradientSvg
        width={width}
        height={height}
        isNight={bgType === "night"}
      />

      {!params.cleanBackground && (
        <BackgroundBubbles width={width} height={height} />
      )}

      {/* Celestial body (sun or moon) */}
      {bgConfig.celestialType === "sun" && (
        <div
          style={{
            position: "absolute",
            left: bgConfig.celestialX * width - 30,
            top: bgConfig.celestialY * height - 30,
            zIndex: 1,
            userSelect: "none",
          }}
        >
          <SunSvg size={60} />
        </div>
      )}
      {bgConfig.celestialType === "moon" && (
        <div
          style={{
            position: "absolute",
            left: bgConfig.celestialX * width - 30,
            top: bgConfig.celestialY * height - 30,
            zIndex: 1,
            userSelect: "none",
          }}
        >
          <MoonSvg size={60} />
        </div>
      )}

      {/* Night stars */}
      {nightStars.map((star, i) => {
        const twinkle = interpolate(
          (Math.sin((frame / fps) * 2 + i * 1.5) + 1) / 2,
          [0, 1],
          [0.3, 1],
        );
        return (
          <div
            key={`star-${i}`}
            style={{
              position: "absolute",
              left: star.x * width,
              top: star.y * height,
              zIndex: 1,
              userSelect: "none",
            }}
          >
            <StarSvg size={star.size} opacity={twinkle} />
          </div>
        );
      })}

      {/* Indoor room */}
      {bgType === "indoor" && <IndoorRoomSvg width={width} height={height} />}

      {/* Ground with wavy top edge */}
      {bgType !== "indoor" ? (
        <WavyGroundSvg
          width={width}
          height={height}
          groundY={bgConfig.groundY}
          color={bgConfig.groundColor}
        />
      ) : (
        <div
          style={{
            position: "absolute",
            left: 0,
            top: bgConfig.groundY * height,
            width: "100%",
            height: height * (1 - bgConfig.groundY),
            backgroundColor: bgConfig.groundColor,
            zIndex: 1,
          }}
        />
      )}

      </>}
      {/* Scene items with staggered entrance */}
      {items.map((item, i) => {
        const requestedSize = params.itemSizes?.[i] ?? params.itemSize ?? 56;
        const itemSize = params.showPartLabels
          ? showcaseSize
          : Math.max(36, Math.min(180, Number.isFinite(requestedSize) ? requestedSize : 56));
        const itemStart = width * (params.itemX ?? 0.15);
        const itemStep =
          params.itemGap !== undefined
            ? width * params.itemGap
            : params.itemX !== undefined
              ? itemSize + 16
              : width * 0.25;
        const itemX = artFlowerShowcase
          ? (width - itemSize) / 2
          : Math.min(width - itemSize - 24, itemStart + i * itemStep);
        const itemY = artFlowerShowcase
          ? showcaseY
          : bgConfig.groundY * height -
            itemSize * 0.72 -
            (params.celebrate
              ? interpolate(frame, [0, 35], [55, 0], {
                  extrapolateRight: "clamp",
                })
              : 0);
        const entranceDelay = staggerDelay(i, 20, 10);
        const itemSpring = spring({
          frame: Math.max(0, frame - entranceDelay),
          fps,
          config: SPRING_CONFIGS.bouncy,
        });
        const itemYOffset = interpolate(itemSpring, [0, 1], [40, 0]);
        const pose = puppetPose(frame / fps, i, width * 0.5);
        const sway = pose.bodyTilt;
        const celebrateScale = params.celebrate
          ? interpolate(
              frame,
              [0, durationFrames * 0.45, durationFrames],
              [0.9, 1.09, 1],
              { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
            )
          : 1;

        return (
          <div
            key={`item-${i}`}
            style={{
              position: "absolute",
              left: itemX + pose.walkX,
              top: itemY + itemYOffset + pose.walkY,
              opacity: itemSpring,
              transform: `scale(${itemSpring * celebrateScale * pose.squash}, ${itemSpring * celebrateScale / pose.squash}) rotate(${sway}deg)`,
              zIndex: 2,
              userSelect: "none",
            }}
          >
            {isStarfish(item) ? <StarfishPuppet size={itemSize} angles={pose.limbAngles} /> : isShell(item) ? <ShellPuppet size={itemSize} angles={pose.limbAngles} /> : renderItem(
              item,
              itemSize,
              highlightedPart,
              colorProgress,
              params.showItemLabels !== false,
            )}
          </div>
        );
      })}

      {params.showPartLabels && isFlowerShowcase && (
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 4,
            pointerEvents: "none",
          }}
        >
          {partCallouts.map(({ part, label, target, labelAt }) => {
            const active = highlightedPart === part;
            return (
              <g key={part} opacity={active ? 1 : 0.9}>
                <line
                  x1={target.x}
                  y1={target.y}
                  x2={labelAt.x}
                  y2={labelAt.y}
                  stroke={active ? data.accentColor : "#6D6257"}
                  strokeWidth={active ? 4 : 2}
                  strokeLinecap="round"
                />
                <circle
                  cx={target.x}
                  cy={target.y}
                  r={active ? 7 : 4}
                  fill={active ? data.accentColor : "#6D6257"}
                />
                <rect
                  x={labelAt.x - 43}
                  y={labelAt.y - 21}
                  width="86"
                  height="42"
                  rx="21"
                  fill={active ? data.accentColor : "#FFFFFF"}
                  stroke={active ? data.accentColor : "#D7CCC8"}
                  strokeWidth="2"
                />
                <text
                  x={labelAt.x}
                  y={labelAt.y + 7}
                  textAnchor="middle"
                  fontFamily={FONT_FAMILY}
                  fontSize="23"
                  fontWeight="900"
                  fill={active ? "#FFFFFF" : "#3B3228"}
                >
                  {label}
                </text>
              </g>
            );
          })}
        </svg>
      )}

      {params.celebrate && isFlowerShowcase && (
        <>
          {[
            { x: showcaseX - 42, y: showcaseY + showcaseSize * 0.2 },
            {
              x: showcaseX + showcaseSize + 14,
              y: showcaseY + showcaseSize * 0.28,
            },
            { x: showcaseX + showcaseSize * 0.5 - 16, y: showcaseY - 118 },
          ].map((position, index) => (
            <div
              key={`celebrate-star-${index}`}
              style={{
                position: "absolute",
                left: position.x,
                top: position.y,
                zIndex: 3,
                opacity:
                  0.45 + Math.abs(Math.sin((frame + index * 13) / 12)) * 0.55,
              }}
            >
              <StarSvg size={26 + index * 5} />
            </div>
          ))}
          <div
            style={{
              position: "absolute",
              left: showcaseX + showcaseSize * 0.5 - 78,
              top: showcaseY - 62,
              zIndex: 3,
              padding: "8px 22px",
              borderRadius: 999,
              backgroundColor: "#FFFFFF",
              color: data.accentColor,
              fontFamily: FONT_FAMILY,
              fontSize: 22,
              fontWeight: 900,
              boxShadow: "0 6px 18px rgba(91,70,54,0.14)",
            }}
          >
            我的作品
          </div>
        </>
      )}

      {/* Characters on ground */}
      {characters.map((char, i) => {
        const pose = puppetPose(frame / fps, i, width * 0.5);
        const baseX = charBaseX + i * 90 + charSlideX + pose.walkX;
        const charY =
          bgConfig.groundY * height -
          characterSize * 1.05 +
          pose.walkY -
          (params.celebrate ? 18 : 0);
        const charEntrance = spring({
          frame: Math.max(0, frame - 10 - i * 6),
          fps,
          config: SPRING_CONFIGS.bouncy,
        });

        return (
          <div
            key={`char-${i}`}
            style={{
              position: "absolute",
              left: baseX,
              top: charY,
              opacity: charEntrance,
              transform: `scale(${charEntrance}) rotate(${params.celebrate ? Math.sin((frame / fps) * 2.4) * 3 : 0}deg)`,
              zIndex: 3,
              userSelect: "none",
            }}
          >
            {isStarfish(char) ? <StarfishPuppet size={characterSize} angles={pose.limbAngles} /> : isShell(char) ? <ShellPuppet size={characterSize} angles={pose.limbAngles} /> : renderCharacter(char, characterSize, data.characterAssets?.[char])}
          </div>
        );
      })}

      {/* Speech bubble */}
      {speechText && speechOpacity > 0 && (
        <div
          style={{
            position: "absolute",
            left: Math.min(
              width - 360,
              Math.max(20, charBaseX + charSlideX + 20),
            ),
            top: speechTop,
            width: 340,
            zIndex: 4,
            opacity: speechOpacity,
            transform: `scale(${speechScale})`,
          }}
        >
          {/* Bubble body */}
          <div
            style={{
              backgroundColor: PALETTE.white,
              borderRadius: 16,
              padding: "8px 16px",
              fontFamily: FONT_FAMILY,
              fontSize: 20,
              fontWeight: 700,
              color: PALETTE.dark,
              lineHeight: 1.35,
              boxShadow: "0 2px 12px rgba(0,0,0,0.12)",
            }}
          >
            {speechText}
          </div>
          {/* Bubble tail */}
          <div
            style={{
              position: "absolute",
              left: 16,
              bottom: -8,
              width: 0,
              height: 0,
              borderLeft: "8px solid transparent",
              borderRight: "8px solid transparent",
              borderTop: `8px solid ${PALETTE.white}`,
            }}
          />
        </div>
      )}

      {/* Title overlay */}
      <div
        style={{
          position: "absolute",
          top: height * 0.06,
          width: "100%",
          textAlign: "center",
          fontFamily: FONT_FAMILY,
          fontSize: FONT_SIZES.subtitle,
          fontWeight: 900,
          color: params.cleanBackground ? "#FFFFFF" : data.accentColor,
          opacity: titleOpacity,
          zIndex: 5,
          textShadow: params.cleanBackground
            ? "0 2px 0 rgba(25,80,120,0.28), 0 5px 16px rgba(25,80,120,0.24)"
            : `0 2px 8px ${data.accentColor}33`,
        }}
      >
        {data.title}
      </div>
    </AbsoluteFill>
  );
};
