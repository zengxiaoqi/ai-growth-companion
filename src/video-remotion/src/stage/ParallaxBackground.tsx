import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { resolveTheme, type ThemeSpec } from "./themes";
import type { CameraState } from "./camera";

/**
 * 2.5D 视差背景：五层 SVG 以不同速度跟随镜头平移。
 *
 * 渲染确定性：所有"随机"位置来自固定种子的伪随机数（mulberry32），
 * 绝不使用 Math.random / Date.now —— 同一份 props 每次渲染逐帧一致。
 */

const W = 2400; // 图层宽度（比屏幕宽 25%，给平移留余量）
const H = 1080;

const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** 各层跟随镜头平移的系数：越远越小 */
const FACTORS = { sky: 0.12, far: 0.3, mid: 0.6, ground: 1, fore: 1.5 } as const;

const Layer: React.FC<{
  factor: number;
  camera: CameraState;
  children: React.ReactNode;
}> = ({ factor, camera, children }) => (
  <AbsoluteFill
    style={{
      transform: `translateX(${-camera.panX * factor * 100}%) translateY(${-camera.panY * factor * 40}%)`,
    }}
  >
    <svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="xMidYMid slice"
      style={{ overflow: "visible" }}
    >
      {children}
    </svg>
  </AbsoluteFill>
);

const Sky: React.FC<{ theme: ThemeSpec; frame: number }> = ({ theme, frame }) => {
  const r = rng(11);
  const { kind } = theme.sky;
  const clouds = Array.from({ length: 6 }, (_, i) => ({
    x: r() * W,
    y: 80 + r() * 260,
    s: 0.7 + r() * 0.8,
  }));
  const stars = Array.from({ length: 46 }, () => ({ x: r() * W, y: r() * H * 0.55, s: 1.5 + r() * 3 }));
  return (
    <>
      <defs>
        <linearGradient id="sky-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={theme.sky.top} />
          <stop offset="1" stopColor={theme.sky.bottom} />
        </linearGradient>
      </defs>
      <rect x={-W * 0.2} y={-200} width={W * 1.4} height={H + 400} fill="url(#sky-grad)" />
      {(kind === "sun-clouds" || kind === "sunset") && (
        <g>
          <circle cx={1750} cy={190} r={120} fill="#FFE27A" opacity={0.35} />
          <circle cx={1750} cy={190} r={78} fill="#FFD43B" />
        </g>
      )}
      {kind === "moon-stars" && (
        <g>
          {stars.map((s, i) => (
            <circle
              key={i}
              cx={s.x}
              cy={s.y}
              r={s.s * (0.8 + 0.2 * Math.sin(frame / 18 + i))}
              fill="#FFFFFF"
              opacity={0.85}
            />
          ))}
          <circle cx={1750} cy={200} r={84} fill="#FFF3C2" />
          <circle cx={1782} cy={180} r={72} fill={theme.sky.top} opacity={0.0} />
        </g>
      )}
      {(kind === "sun-clouds" || kind === "clouds" || kind === "sunset") &&
        clouds.map((c, i) => {
          // 云缓慢向右漂，循环出现；位移只取决于 frame，保证确定
          const x = ((c.x + frame * (0.25 + 0.12 * c.s)) % (W + 400)) - 200;
          return (
            <g key={i} transform={`translate(${x} ${c.y}) scale(${c.s})`} opacity={0.92}>
              <ellipse cx="0" cy="0" rx="90" ry="38" fill="#FFFFFF" />
              <ellipse cx="-50" cy="8" rx="60" ry="30" fill="#FFFFFF" />
              <ellipse cx="54" cy="10" rx="64" ry="30" fill="#FFFFFF" />
            </g>
          );
        })}
      {kind === "wall" && (
        <g opacity={0.5}>
          {Array.from({ length: 14 }, (_, i) => (
            <rect key={i} x={i * 180 - 60} y={0} width={4} height={H * theme.horizon} fill="#FFFFFF" opacity={0.5} />
          ))}
        </g>
      )}
    </>
  );
};

const Far: React.FC<{ theme: ThemeSpec }> = ({ theme }) => {
  const y = H * theme.horizon;
  const { kind, color, color2 } = theme.far;
  if (kind === "hills") {
    return (
      <>
        <path
          d={`M-300 ${y} C 200 ${y - 220}, 600 ${y - 60}, 1000 ${y - 180} S 1700 ${y - 230}, 2100 ${y - 110} S 2500 ${y - 160}, 2800 ${y} Z`}
          fill={color2}
        />
        <path
          d={`M-300 ${y} C 100 ${y - 120}, 520 ${y - 150}, 900 ${y - 70} S 1500 ${y - 150}, 1900 ${y - 60} S 2400 ${y - 120}, 2800 ${y} Z`}
          fill={color}
        />
      </>
    );
  }
  if (kind === "waves") {
    return (
      <>
        <rect x={-300} y={y - 150} width={W + 600} height={170} fill={color} />
        {Array.from({ length: 10 }, (_, i) => (
          <path
            key={i}
            d={`M${i * 260 - 100} ${y - 90} q 60 -28 120 0 t 120 0`}
            stroke={color2}
            strokeWidth={8}
            fill="none"
            strokeLinecap="round"
            opacity={0.7}
          />
        ))}
      </>
    );
  }
  if (kind === "window") {
    return (
      <g>
        <rect x={880} y={120} width={520} height={400} rx={18} fill="#B07A3C" />
        <rect x={900} y={140} width={480} height={360} rx={10} fill={color} />
        <rect x={1134} y={140} width={12} height={360} fill="#FFFFFF" />
        <rect x={900} y={310} width={480} height={12} fill="#FFFFFF" />
        <circle cx={1000} cy={220} r={26} fill="#FFFFFF" opacity={0.8} />
      </g>
    );
  }
  if (kind === "skyline") {
    const r = rng(5);
    return (
      <>
        {Array.from({ length: 16 }, (_, i) => {
          const h = 120 + r() * 220;
          return <rect key={i} x={i * 160 - 100} y={y - h} width={130} height={h + 10} fill={i % 2 ? color : color2} />;
        })}
      </>
    );
  }
  return null;
};

const Mid: React.FC<{ theme: ThemeSpec }> = ({ theme }) => {
  const y = H * theme.horizon;
  const { kind, color, color2 } = theme.mid;
  const r = rng(23);
  if (kind === "trees") {
    return (
      <>
        {Array.from({ length: 9 }, (_, i) => {
          const x = i * 300 + r() * 80 - 60;
          const s = 0.8 + r() * 0.6;
          return (
            <g key={i} transform={`translate(${x} ${y + 10}) scale(${s})`}>
              <rect x={-18} y={-120} width={36} height={130} rx={10} fill="#8B5E34" />
              <circle cx={0} cy={-190} r={110} fill={i % 2 ? color : color2} />
              <circle cx={-70} cy={-140} r={70} fill={i % 2 ? color2 : color} />
              <circle cx={70} cy={-145} r={72} fill={i % 2 ? color2 : color} />
            </g>
          );
        })}
      </>
    );
  }
  if (kind === "bushes") {
    return (
      <>
        {Array.from({ length: 12 }, (_, i) => {
          const x = i * 220 + r() * 60 - 80;
          const s = 0.7 + r() * 0.7;
          return (
            <g key={i} transform={`translate(${x} ${y + 24}) scale(${s})`}>
              <ellipse cx={0} cy={-30} rx={96} ry={62} fill={i % 2 ? color : color2} />
              <ellipse cx={-62} cy={-18} rx={58} ry={42} fill={i % 2 ? color2 : color} />
              <ellipse cx={64} cy={-16} rx={60} ry={44} fill={i % 2 ? color2 : color} />
            </g>
          );
        })}
      </>
    );
  }
  if (kind === "palms") {
    return (
      <>
        {[260, 1500, 2050].map((x, i) => (
          <g key={i} transform={`translate(${x} ${y + 30}) scale(${1 + i * 0.1})`}>
            <path d="M0 0 C 20 -120, -10 -240, 24 -330" stroke="#9A6B3C" strokeWidth={26} fill="none" strokeLinecap="round" />
            {[-70, -35, 0, 35, 70].map((a) => (
              <path
                key={a}
                d="M24 -330 q 90 -40 150 20"
                transform={`rotate(${a} 24 -330)`}
                stroke={color}
                strokeWidth={22}
                fill="none"
                strokeLinecap="round"
              />
            ))}
          </g>
        ))}
      </>
    );
  }
  if (kind === "shelves") {
    return (
      <g>
        <rect x={120} y={y - 360} width={520} height={360} rx={14} fill={color2} />
        {[0, 1, 2].map((i) => (
          <rect key={i} x={140} y={y - 340 + i * 112} width={480} height={14} fill={color} />
        ))}
        {[0, 1, 2].map((i) =>
          Array.from({ length: 5 }, (_, j) => (
            <rect
              key={`${i}-${j}`}
              x={170 + j * 90}
              y={y - 340 + i * 112 - 70 + 14}
              width={60}
              height={70}
              rx={6}
              fill={["#FF8A80", "#82B1FF", "#FFD180", "#B9F6CA", "#EA80FC"][(i + j) % 5]}
            />
          )),
        )}
      </g>
    );
  }
  if (kind === "blackboard") {
    return (
      <g>
        <rect x={520} y={y - 470} width={1360} height={430} rx={18} fill={color2} />
        <rect x={546} y={y - 446} width={1308} height={382} rx={10} fill={color} />
        <rect x={546} y={y - 52} width={1308} height={14} fill="#FFFFFF" opacity={0.6} />
      </g>
    );
  }
  return null;
};

const Ground: React.FC<{ theme: ThemeSpec }> = ({ theme }) => {
  const y = H * theme.horizon;
  const { kind, color, color2 } = theme.ground;
  const r = rng(41);
  return (
    <>
      <rect x={-W * 0.2} y={y} width={W * 1.4} height={H - y + 200} fill={color} />
      <rect x={-W * 0.2} y={y + (H - y) * 0.45} width={W * 1.4} height={(H - y) * 0.6 + 200} fill={color2} opacity={0.55} />
      {kind === "grass" &&
        Array.from({ length: 36 }, (_, i) => {
          const x = r() * W;
          const gy = y + 30 + r() * (H - y - 40);
          return (
            <path
              key={i}
              d={`M${x} ${gy} l -8 -22 M${x} ${gy} l 0 -28 M${x} ${gy} l 8 -22`}
              stroke={color2}
              strokeWidth={5}
              strokeLinecap="round"
              fill="none"
            />
          );
        })}
      {(kind === "floor") &&
        Array.from({ length: 8 }, (_, i) => (
          <rect key={i} x={-W * 0.2} y={y + 20 + i * ((H - y) / 7)} width={W * 1.4} height={4} fill={color2} opacity={0.8} />
        ))}
      {kind === "sand" &&
        Array.from({ length: 30 }, (_, i) => (
          <circle key={i} cx={r() * W} cy={y + 20 + r() * (H - y)} r={3 + r() * 4} fill={color2} opacity={0.7} />
        ))}
      {kind === "carpet" && (
        <ellipse cx={W / 2} cy={y + (H - y) * 0.5} rx={760} ry={(H - y) * 0.42} fill={color2} opacity={0.6} />
      )}
    </>
  );
};

const Foreground: React.FC<{ theme: ThemeSpec }> = ({ theme }) => {
  const kind = theme.ground.kind;
  if (kind !== "grass" && kind !== "sand") return null;
  const c = kind === "grass" ? theme.ground.color2 : theme.ground.color2;
  return (
    <g opacity={0.9}>
      {[0, 1, 2, 3, 4].map((i) => (
        <path
          key={`l${i}`}
          d={`M${40 + i * 46} ${H + 20} q ${-10 + i * 6} -${110 + i * 16} ${18} -${170 + i * 20}`}
          stroke={c}
          strokeWidth={16}
          fill="none"
          strokeLinecap="round"
        />
      ))}
      {[0, 1, 2, 3, 4].map((i) => (
        <path
          key={`r${i}`}
          d={`M${W - 60 - i * 46} ${H + 20} q ${10 - i * 6} -${110 + i * 16} -18 -${170 + i * 20}`}
          stroke={c}
          strokeWidth={16}
          fill="none"
          strokeLinecap="round"
        />
      ))}
    </g>
  );
};

export const ParallaxBackground: React.FC<{
  themeId?: string;
  /** 已变换的主题（如时段变换后的 ThemeSpec）；提供时不再按 themeId 重新解析 */
  theme?: ThemeSpec;
  camera: CameraState;
}> = ({ themeId, theme: themeOverride, camera }) => {
  const frame = useCurrentFrame();
  const theme = themeOverride ?? resolveTheme(themeId);
  return (
    <AbsoluteFill>
      <Layer factor={FACTORS.sky} camera={camera}>
        <Sky theme={theme} frame={frame} />
      </Layer>
      <Layer factor={FACTORS.far} camera={camera}>
        <Far theme={theme} />
      </Layer>
      <Layer factor={FACTORS.mid} camera={camera}>
        <Mid theme={theme} />
      </Layer>
      <Layer factor={FACTORS.ground} camera={camera}>
        <Ground theme={theme} />
      </Layer>
      <Layer factor={FACTORS.fore} camera={camera}>
        <Foreground theme={theme} />
      </Layer>
    </AbsoluteFill>
  );
};
