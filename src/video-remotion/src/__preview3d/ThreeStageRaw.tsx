import { AbsoluteFill, useCurrentFrame } from "remotion";
import { ThreeActionStage, type ThreeStageScene } from "../three/ThreeActionStage";

/**
 * Stage-only A/B shell: same sky/ground split as ThreeStagePreview, without the
 * title and subtitle overlays, so the Blender and Three.js renders can be compared
 * on the 3D scene itself.
 */
export const ThreeStageRaw: React.FC<{ scene: ThreeStageScene; world?: unknown }> = ({ scene, world }) => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ backgroundColor: "#f7fff9" }}>
      <AbsoluteFill
        style={{
          background: "linear-gradient(180deg, #a7e8ff 0%, #d8f6e0 62%, #bfe8a8 62.2%, #a8dc8e 100%)",
        }}
      />
      <ThreeActionStage scene={scene} frame={frame} world={world} />
    </AbsoluteFill>
  );
};
