import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { FONT_FAMILY } from "../../../theme/fonts";
import type { TeachingSlide } from "../../../data/topic-video";
import { labelsOf } from "../../../stage/scene-labels";

type Props = {
  data: TeachingSlide;
  width: number;
  height: number;
};

type ConceptMode = "observe" | "materials" | "experiment" | "summary";

type ConceptParams = {
  kind?: string;
  mode?: ConceptMode;
  focus?: "attract" | "distance";
  steps?: string[];
  paper?: string;
};

const toText = (value: unknown, fallback = ""): string =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;

// 画面上的状态/页脚文字与 scene-labels 同源，后端按同一份文字核对引用
const CONCEPT_LABELS = labelsOf("science.concept-card");

const Nail: React.FC<{ x: number; y: number; scale?: number; opacity?: number; rotation?: number }> = ({
  x,
  y,
  scale = 1,
  opacity = 1,
  rotation = 0,
}) => (
  <g transform={`translate(${x} ${y}) scale(${scale}) rotate(${rotation})`} opacity={opacity}>
    <defs>
      <linearGradient id="nail-metal" x1="0" x2="1">
        <stop offset="0" stopColor="#90A4AE" />
        <stop offset="0.45" stopColor="#ECEFF1" />
        <stop offset="1" stopColor="#607D8B" />
      </linearGradient>
    </defs>
    <ellipse cx="0" cy="0" rx="20" ry="8" fill="#78909C" stroke="#455A64" strokeWidth="3" />
    <rect x="-7" y="5" width="14" height="72" rx="5" fill="url(#nail-metal)" stroke="#455A64" strokeWidth="2" />
    <path d="M-8 74 L0 96 L8 74 Z" fill="#90A4AE" stroke="#455A64" strokeWidth="2" />
    <path d="M-3 12 V66" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" opacity="0.75" />
  </g>
);

const MagnetDiagram: React.FC<{
  mode: ConceptMode;
  focus: "attract" | "distance";
  progress: number;
  activeStep: number;
}> = ({ mode, focus, progress, activeStep }) => {
  const showComparison = mode !== "observe";
  const showWood = mode === "materials" || mode === "summary";
  const isDistance = mode === "experiment" && focus === "distance";
  const approach = mode === "observe"
    ? interpolate(progress, [0.08, 0.78], [0, 1])
    : mode === "materials"
      ? 1
      : mode === "experiment"
        ? isDistance
          ? activeStep === 0
            ? interpolate(progress, [0, 0.32], [1, 0.55])
            : activeStep === 1
              ? interpolate(progress, [0.34, 0.64], [0.55, 0.08])
              : 0.08
          : activeStep === 0
            ? interpolate(progress, [0, 0.32], [0, 1])
            : activeStep === 1
              ? 1
              : interpolate(progress, [0.67, 0.88], [1, 0.08])
        : 1;
  const nailX = 430 - approach * 92;
  const attached = mode !== "summary" && approach > 0.94;
  const pullingAway = mode === "experiment" && approach < 0.94;
  const fieldOpacity = pullingAway ? 0.4 : 0.72;
  const comparisonOpacity = mode === "observe"
    ? interpolate(progress, [0.7, 0.86], [0, 1])
    : mode === "experiment"
      ? 0.38
      : mode === "summary"
        ? 0.72
        : 1;
  const distanceStart = 320;
  const distanceEnd = Math.max(distanceStart + 28, nailX - 28);
  const statusText = mode === "observe"
    ? progress > 0.8 ? CONCEPT_LABELS[0] : CONCEPT_LABELS[1]
    : mode === "materials"
      ? CONCEPT_LABELS[8]
      : mode === "experiment"
        ? isDistance
          ? activeStep === 0 ? CONCEPT_LABELS[2] : activeStep === 1 ? CONCEPT_LABELS[3] : CONCEPT_LABELS[4]
          : activeStep === 0 ? CONCEPT_LABELS[5] : activeStep === 1 ? CONCEPT_LABELS[0] : CONCEPT_LABELS[6]
        : CONCEPT_LABELS[7];
  const nailLabelX = isDistance ? 54 : 398;
  const nailLabelCenter = nailLabelX + 43;
  const nailLeader = isDistance
    ? `M${nailX - 34} 184 H150 V230 H140`
    : `M${nailX + 34} 184 H390 V230 H398`;
  return (
    <svg width="100%" height="100%" viewBox="0 0 520 360">
      <defs>
        <filter id="concept-shadow" x="-30%" y="-30%" width="160%" height="170%">
          <feDropShadow dx="0" dy="7" stdDeviation="7" floodColor="#5B4636" floodOpacity="0.16" />
        </filter>
        <filter id="pole-glow" x="-80%" y="-80%" width="260%" height="260%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
      </defs>
      <ellipse cx="245" cy="315" rx="178" ry="18" fill="#D7CCC8" opacity="0.35" />
      {showComparison && (
        <g fill="none" stroke="#78909C" strokeWidth="5" strokeDasharray="9 10" opacity={fieldOpacity}>
          <path d="M92 218 C58 92 392 92 358 218" />
          <path d="M72 236 C28 62 412 62 378 236" opacity="0.55" />
        </g>
      )}
      {mode === "summary" && (
        <g opacity={interpolate(progress, [0.05, 0.35], [0, 1])}>
          <circle cx="145" cy="112" r="30" fill="#FFD43B" opacity="0.72" filter="url(#pole-glow)" />
          <circle cx="285" cy="112" r="30" fill="#FFD43B" opacity="0.72" filter="url(#pole-glow)" />
          <circle cx="145" cy="112" r="34" fill="none" stroke="#F9A825" strokeWidth="4" />
          <circle cx="285" cy="112" r="34" fill="none" stroke="#F9A825" strokeWidth="4" />
        </g>
      )}
      <g filter="url(#concept-shadow)">
        <path
          d="M145 82 V218 Q145 292 215 292 Q285 292 285 218 V82"
          fill="none"
          stroke="#455A64"
          strokeWidth="58"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M145 82 V154" stroke="#E53935" strokeWidth="50" strokeLinecap="round" />
        <path d="M285 82 V154" stroke="#1E88E5" strokeWidth="50" strokeLinecap="round" />
      </g>
      <text x="145" y="60" textAnchor="middle" fill="#FFFFFF" stroke="#C62828" strokeWidth="4" paintOrder="stroke" fontSize="28" fontWeight="900">N</text>
      <text x="285" y="60" textAnchor="middle" fill="#FFFFFF" stroke="#1565C0" strokeWidth="4" paintOrder="stroke" fontSize="28" fontWeight="900">S</text>
      <g opacity={comparisonOpacity}>
        <Nail x={178} y={150} scale={1} />
        <Nail x={252} y={150} scale={1} />
      </g>
      {mode === "experiment" && (
        <g>
          <path d={`M${distanceStart} 108 H${distanceEnd}`} stroke={pullingAway ? "#607D8B" : "#2E7D32"} strokeWidth="6" strokeDasharray="8 7" />
          <path d={`M${distanceStart + 12} 99 L${distanceStart} 108 L${distanceStart + 12} 117 M${distanceEnd - 12} 99 L${distanceEnd} 108 L${distanceEnd - 12} 117`} fill="none" stroke={pullingAway ? "#607D8B" : "#2E7D32"} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          <rect x={(distanceStart + distanceEnd) / 2 - 38} y="62" width="76" height="34" rx="15" fill="#FFFFFF" stroke="#CFD8DC" strokeWidth="2" />
          <text x={(distanceStart + distanceEnd) / 2} y="87" textAnchor="middle" fill="#37474F" fontSize="23" fontWeight="900">距离</text>
        </g>
      )}
      {mode === "observe" && (
        <g>
          <path d={`M${nailX + 30} 128 H322`} stroke="#2E7D32" strokeWidth="6" strokeLinecap="round" />
          <path d="M322 128 L342 114 M322 128 L342 142" fill="none" stroke="#2E7D32" strokeWidth="6" strokeLinecap="round" />
        </g>
      )}
      {pullingAway && (
        <g>
          <path d={`M${nailX - 34} 74 H${nailX + 36}`} stroke="#607D8B" strokeWidth="6" strokeLinecap="round" />
          <path d={`M${nailX + 36} 74 L${nailX + 18} 60 M${nailX + 36} 74 L${nailX + 18} 88`} fill="none" stroke="#607D8B" strokeWidth="6" strokeLinecap="round" />
          <text x={nailX + 2} y="49" textAnchor="middle" fill="#455A64" fontSize="20" fontWeight="900">拉开</text>
        </g>
      )}
      {pullingAway && nailX - 30 > 322 && (
        <g opacity={interpolate(approach, [0.08, 0.55], [0.18, 0.78])}>
          <path d={`M${nailX - 30} 150 H334`} fill="none" stroke="#2E7D32" strokeWidth={interpolate(approach, [0.08, 0.55], [2, 6])} strokeLinecap="round" />
          <path d="M346 141 L334 150 L346 159" fill="none" stroke="#2E7D32" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          <rect
            x={(nailX - 30 + 334) / 2 - 36}
            y="108"
            width="72"
            height="32"
            rx="14"
            fill="#FFFFFF"
            stroke="#A5D6A7"
            strokeWidth="2"
          />
          <text x={(nailX - 30 + 334) / 2} y="132" textAnchor="middle" fill="#1B5E20" fontSize="22" fontWeight="900">吸力</text>
        </g>
      )}
      {mode !== "summary" && (
        <>
          {attached && <ellipse cx={nailX} cy="177" rx="35" ry="61" fill="none" stroke="#2E7D32" strokeWidth="5" opacity="0.9" />}
          <Nail x={nailX} y={126} scale={1.16} rotation={pullingAway ? 16 : attached ? -3 : 0} />
          <path d={nailLeader} fill="none" stroke="#78909C" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          <rect x={nailLabelX} y="212" width="86" height="36" rx="16" fill="#FFFFFF" stroke="#B0BEC5" strokeWidth="2" />
          <text x={nailLabelCenter} y="237" textAnchor="middle" fill="#37474F" fontSize="20" fontWeight="900">铁钉</text>
        </>
      )}
      {showWood && (
        <g>
          <rect x="342" y="264" width="104" height="62" rx="10" fill="#D7A86E" stroke="#8D6E63" strokeWidth="4" />
          <path d="M359 281 H429 M359 301 Q391 288 429 301" fill="none" stroke="#A1887F" strokeWidth="3" opacity="0.7" />
          <rect x="350" y="324" width="88" height="28" rx="13" fill="#5D4037" />
          <text x="394" y="345" textAnchor="middle" fill="#FFFFFF" fontSize="18" fontWeight="900">木块</text>
          <circle cx="464" cy="276" r="15" fill="#FFF3F2" stroke="#E53935" strokeWidth="3" />
          <path d="M457 269 L471 283 M471 269 L457 283" stroke="#E53935" strokeWidth="3" strokeLinecap="round" />
        </g>
      )}
      <g transform="translate(34 304)">
        <rect width={mode === "materials" ? 186 : 184} height="38" rx="19" fill="#E8F5E9" stroke="#6BCB77" strokeWidth="2" />
        <text x={mode === "materials" ? 93 : 92} y="27" textAnchor="middle" fill="#1B5E20" fontSize="19" fontWeight="900">{statusText}</text>
      </g>
      {mode === "materials" && (
        <g transform="translate(342 18)">
          <rect width="142" height="40" rx="20" fill="#ECEFF1" stroke="#90A4AE" strokeWidth="2" />
          <text x="71" y="28" textAnchor="middle" fill="#37474F" fontSize="20" fontWeight="900">木块吸不住</text>
        </g>
      )}
    </svg>
  );
};

const GenericDiagram: React.FC<{ kind: string; progress: number }> = ({ kind, progress }) => {
  const reveal = interpolate(progress, [0, 1], [0.55, 1]);
  return (
    <svg width="100%" height="100%" viewBox="0 0 520 360" opacity={reveal}>
      <ellipse cx="260" cy="315" rx="170" ry="17" fill="#D7CCC8" opacity="0.32" />
      {kind === "water-cycle" && (
        <g>
          <circle cx="400" cy="78" r="40" fill="#FFD43B" stroke="#C98A00" strokeWidth="5" />
          <path d="M120 260 Q260 220 400 260" fill="none" stroke="#4DABF7" strokeWidth="12" strokeLinecap="round" />
          <path d="M180 238 C145 170 208 112 262 126 C302 68 386 111 368 160 C420 190 371 226 336 202 C303 236 231 218 224 190 C197 207 165 208 146 190" fill="#FFFFFF" stroke="#90A4AE" strokeWidth="5" />
          {[210, 260, 310].map((x) => <path key={x} d={`M${x} 222 C${x - 18} 246 ${x - 16} 262 ${x} 278 C${x + 16} 262 ${x + 18} 246 ${x} 222 Z`} fill="#4DABF7" />)}
          <path d="M150 210 V158 M395 210 V158" stroke="#4DABF7" strokeWidth="6" strokeLinecap="round" />
          <path d="M150 158 L138 176 M150 158 L162 176 M395 158 L383 176 M395 158 L407 176" stroke="#4DABF7" strokeWidth="6" strokeLinecap="round" />
        </g>
      )}
      {kind === "plant-growth" && (
        <g>
          <path d="M120 276 H400" stroke="#8D6E63" strokeWidth="10" strokeLinecap="round" />
          <ellipse cx="260" cy="260" rx="34" ry="20" fill="#A1887F" transform="rotate(-18 260 260)" />
          <path d="M260 252 Q246 178 268 102" fill="none" stroke="#2E7D32" strokeWidth="12" strokeLinecap="round" />
          <path d="M254 194 C190 196 174 142 182 116 C236 116 264 146 254 194 Z" fill="#6BCB77" stroke="#2E7D32" strokeWidth="4" />
          <path d="M262 154 C316 154 344 108 336 82 C286 82 254 112 262 154 Z" fill="#81C784" stroke="#2E7D32" strokeWidth="4" />
          {[0, 72, 144, 216, 288].map((angle) => <ellipse key={angle} cx="268" cy="68" rx="25" ry="43" fill="#F06292" transform={`rotate(${angle} 268 105)`} />)}
          <circle cx="268" cy="105" r="25" fill="#FFD43B" stroke="#C98A00" strokeWidth="4" />
        </g>
      )}
      {kind === "day-night" && (
        <g>
          <circle cx="250" cy="184" r="104" fill="#4DABF7" stroke="#1565C0" strokeWidth="6" />
          <path d="M250 80 A104 104 0 0 0 250 288 Z" fill="#1976D2" />
          <path d="M216 142 L246 128 L269 151 L239 174 Z M278 218 L311 201 L329 229 L296 247 Z" fill="#6BCB77" />
          <circle cx="412" cy="82" r="38" fill="#FFD43B" stroke="#C98A00" strokeWidth="5" />
          <path d="M92 104 A42 42 0 1 0 126 146 A36 36 0 1 1 92 104 Z" fill="#FFF9C4" stroke="#C98A00" strokeWidth="4" />
          <path d="M154 222 C104 294 354 322 348 212" fill="none" stroke="#6D4C41" strokeWidth="6" strokeDasharray="10 9" />
        </g>
      )}
      {kind === "seasons" && (
        <g>
          {["#F8BBD0", "#6BCB77", "#FFB74D", "#BBDEFB"].map((color, index) => (
            <g key={color} transform={`translate(${78 + index * 122} 0)`}>
              <circle cx="60" cy="160" r="48" fill={color} stroke="#8D7D6D" strokeWidth="4" />
              <text x="60" y="170" textAnchor="middle" fill="#3B3228" fontSize="27" fontWeight="900">{["春", "夏", "秋", "冬"][index]}</text>
              <path d="M60 236 V292" stroke="#8D6E63" strokeWidth="9" strokeLinecap="round" />
            </g>
          ))}
          <path d="M472 70 V112 M452 82 H492 M458 68 L486 96 M486 68 L458 96" stroke="#64B5F6" strokeWidth="5" strokeLinecap="round" />
        </g>
      )}
      {kind === "rainbow" && (
        <g>
          <path d="M74 186 H196" stroke="#FFD43B" strokeWidth="14" strokeLinecap="round" />
          <path d="M196 186 L178 172 M196 186 L178 200" stroke="#FFD43B" strokeWidth="10" strokeLinecap="round" />
          <path d="M220 94 L292 266 L148 266 Z" fill="#E1F5FE" stroke="#455A64" strokeWidth="5" />
          {["#F44336", "#FF9800", "#FFEB3B", "#4CAF50", "#2196F3", "#3F51B5", "#9C27B0"].map((color, index) => (
            <path key={color} d={`M280 188 L432 ${104 + index * 25}`} stroke={color} strokeWidth="8" strokeLinecap="round" />
          ))}
        </g>
      )}
      {kind === "states" && (
        <g>
          <rect x="84" y="152" width="126" height="126" rx="16" fill="#BBDEFB" stroke="#1976D2" strokeWidth="6" />
          <path d="M110 184 L142 164 L176 192" fill="none" stroke="#FFFFFF" strokeWidth="8" strokeLinecap="round" />
          <path d="M252 278 C206 224 230 178 274 142 C318 178 342 224 296 278 Z" fill="#4DABF7" stroke="#1976D2" strokeWidth="5" />
          <path d="M374 276 C350 242 384 214 396 190 C426 224 432 252 414 276" fill="none" stroke="#90A4AE" strokeWidth="8" strokeLinecap="round" />
          <path d="M218 120 H306 M218 120 L236 104 M218 120 L236 136 M306 120 L288 104 M306 120 L288 136" stroke="#E53935" strokeWidth="6" strokeLinecap="round" />
        </g>
      )}
      {(kind !== "water-cycle" && kind !== "plant-growth" && kind !== "day-night" && kind !== "seasons" && kind !== "rainbow" && kind !== "states") && (
        <g>
          <circle cx="224" cy="158" r="82" fill="#EAF4FF" stroke="#4DABF7" strokeWidth="12" />
          <path d="M282 216 L356 290" stroke="#455A64" strokeWidth="22" strokeLinecap="round" />
          <path d="M260 86 L272 119 L306 131 L272 143 L260 176 L248 143 L214 131 L248 119 Z" fill="#FFD43B" stroke="#C98A00" strokeWidth="4" />
          <circle cx="118" cy="248" r="24" fill="#6BCB77" />
          <circle cx="384" cy="104" r="18" fill="#F06292" />
        </g>
      )}
    </svg>
  );
};

export const ScienceConceptCardScene: React.FC<Props> = ({ data, width, height }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const params = (data.animationTemplate?.params || {}) as ConceptParams;
  const kind = toText(params.kind, "process");
  const mode: ConceptMode = ["observe", "materials", "experiment", "summary"].includes(params.mode || "")
    ? params.mode as ConceptMode
    : "experiment";
  const focus: "attract" | "distance" = params.focus === "distance" ? "distance" : "attract";
  const steps = Array.isArray(params.steps)
    ? params.steps.map((step) => toText(step)).filter(Boolean).slice(0, 3)
    : [];
  const safeSteps = steps.length > 0 ? steps : ["仔细观察", "动手实验", "说出发现"];
  const paper = /^#[0-9a-f]{6}$/i.test(toText(params.paper)) ? toText(params.paper) : "#F7F1E3";
  const durationFrames = data.durationFrames || 540;
  const progress = Math.min(1, frame / Math.max(1, durationFrames * 0.82));
  const activeStep = Math.min(safeSteps.length - 1, Math.floor(progress * safeSteps.length));
  const entrance = spring({ frame, fps, config: { damping: 20, stiffness: 120, mass: 0.8 } });
  const opacity = interpolate(entrance, [0, 1], [0, 1]);
  const rise = interpolate(entrance, [0, 1], [22, 0]);
  const float = Math.sin((frame / fps) * 1.7) * 3;
  const compact = width < 1000;
  const footer = kind === "magnet"
    ? mode === "observe"
      ? CONCEPT_LABELS[12]
      : mode === "materials"
        ? CONCEPT_LABELS[13]
        : mode === "experiment"
          ? focus === "distance"
            ? activeStep === 0 ? CONCEPT_LABELS[9] : CONCEPT_LABELS[10]
            : activeStep === 0 ? CONCEPT_LABELS[5] : activeStep === 1 ? CONCEPT_LABELS[0] : CONCEPT_LABELS[11]
          : CONCEPT_LABELS[14]
    : mode === "observe"
      ? CONCEPT_LABELS[15]
      : mode === "summary"
        ? CONCEPT_LABELS[16]
        : CONCEPT_LABELS[17];

  return (
    <AbsoluteFill style={{ backgroundColor: paper, color: "#3B3228", fontFamily: FONT_FAMILY, overflow: "hidden" }}>
      <div style={{ position: "absolute", top: 34, left: 0, right: 0, textAlign: "center", opacity, transform: `translateY(${rise}px)` }}>
        <div style={{ fontSize: 18, fontWeight: 900, color: data.accentColor, letterSpacing: "0.12em" }}>科学探索课</div>
        <div style={{ marginTop: 8, fontSize: compact ? 34 : 42, fontWeight: 900 }}>{data.title}</div>
      </div>
      <div style={{ position: "absolute", top: height * 0.22, bottom: height * 0.25, left: width * 0.055, right: width * 0.055, display: "flex", gap: width * 0.035, opacity, transform: `translateY(${rise}px)` }}>
        <div style={{ flex: 0.92, display: "flex", flexDirection: "column", justifyContent: "center", gap: 16 }}>
          {safeSteps.map((step, index) => {
            const active = index === activeStep;
            const completed = index < activeStep || progress >= 1;
            return (
              <div key={`${index}-${step}`} style={{ display: "flex", alignItems: "center", gap: 14, minHeight: compact ? 72 : 88, padding: compact ? "12px 15px" : "16px 20px", borderRadius: 22, backgroundColor: active ? "#FFFFFF" : "rgba(255,255,255,0.58)", border: `3px solid ${active ? data.accentColor : "rgba(141,110,99,0.16)"}`, boxShadow: active ? "0 10px 24px rgba(91,70,54,0.10)" : "none", transform: `translateX(${active ? 8 : 0}px)` }}>
                <div style={{ width: 44, height: 44, flexShrink: 0, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", backgroundColor: completed ? "#6BCB77" : active ? data.accentColor : "#E7DED1", color: completed || active ? "#FFFFFF" : "#8D7D6D", fontSize: 22, fontWeight: 900 }}>{completed ? "✓" : index + 1}</div>
                <div style={{ fontSize: compact ? 20 : 24, fontWeight: active ? 900 : 750, color: active ? "#2E3B32" : "#5D5147" }}>{step}</div>
              </div>
            );
          })}
          <div style={{ height: 10, borderRadius: 999, backgroundColor: "#E7DED1", overflow: "hidden" }}>
            <div style={{ width: `${progress * 100}%`, height: "100%", borderRadius: 999, backgroundColor: data.accentColor }} />
          </div>
        </div>
        <div style={{ flex: 1.08, position: "relative", display: "flex", alignItems: "center", justifyContent: "center", transform: `translateY(${float}px)` }}>
          <div style={{ position: "absolute", inset: "2% 4%", borderRadius: 30, backgroundColor: "#FFFDF8", border: "3px solid #E4D7C5", boxShadow: "0 14px 34px rgba(91,70,54,0.12)" }} />
          <div style={{ position: "relative", width: "94%", height: "94%" }}>
            {kind === "magnet" ? <MagnetDiagram mode={mode} focus={focus} progress={progress} activeStep={activeStep} /> : <GenericDiagram kind={kind} progress={progress} />}
          </div>
        </div>
      </div>
      <div style={{ position: "absolute", left: 0, right: 0, top: height - 176, display: "flex", justifyContent: "center", opacity }}>
        <div style={{ padding: "8px 26px", borderRadius: 999, backgroundColor: data.accentColor, color: "#FFFFFF", fontSize: compact ? 20 : 22, fontWeight: 900, boxShadow: "0 8px 20px rgba(55,71,79,0.14)" }}>{footer}</div>
      </div>
    </AbsoluteFill>
  );
};
