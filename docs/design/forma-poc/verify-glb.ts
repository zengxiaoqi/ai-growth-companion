/**
 * P0-F 验收脚本：用与现有 Three.js 预览相同版本的 three 加载 Forma 导出的 GLB，
 * 校验尺寸/朝向/材质，并用现有 slidePose / dribblePose 动作函数驱动场景变换。
 *
 * 运行方式（仓库根目录）：
 *   NODE_PATH=src/video-remotion/node_modules npx esbuild docs/design/forma-poc/verify-glb.ts \
 *     --bundle --platform=node --format=esm --outfile=docs/design/forma-poc/.tmp/verify-glb.mjs
 *   node docs/design/forma-poc/verify-glb.mjs
 */
import { promises as fs } from 'fs';
import * as path from 'path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { slidePose, dribblePose } from '../../../src/video-remotion/src/character/pose';

const here = path.resolve(process.argv[2] || 'docs/design/forma-poc');
const outDir = path.join(here, 'out');

const EXPECTED: Record<
  string,
  {
    size: [number, number, number]; // glTF Y-up 期望尺寸（米）
    minY: number;
    materials: Record<string, string>; // 材质名 → 期望 sRGB 十六进制
    motion: 'slide' | 'dribble' | 'hand';
  }
> = {
  'slider-frame': {
    size: [0.55, 0.99, 0.62],
    minY: 0,
    materials: { frame_blue: '#388cd9', platform_wood: '#f2b852', safety_yellow: '#facc33' },
    motion: 'slide',
  },
  ramp: {
    size: [0.42, 0.8695, 1.6821],
    minY: 0.006,
    materials: { slide_yellow: '#facc33', slide_blue: '#388cd9' },
    motion: 'dribble',
  },
  magnet: {
    size: [0.184, 0.129, 0.044],
    minY: 0,
    materials: { magnet_steel: '#9ea8b8', pole_north: '#e64038', pole_south: '#3373e6' },
    motion: 'hand',
  },
};

function pngSize(buf: Buffer): { width: number; height: number } {
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function loadGlb(file: string): Promise<THREE.Group> {
  const buf = await fs.readFile(file);
  const loader = new GLTFLoader();
  return await new Promise<THREE.Group>((resolve, reject) => {
    loader.parse(
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      '',
      (gltf) => resolve(gltf.scene),
      reject,
    );
  });
}

function inspect(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  box.getSize(size);
  const center = new THREE.Vector3();
  box.getCenter(center);
  const materials = new Map<string, THREE.MeshStandardMaterial>();
  const nodes: string[] = [];
  let meshes = 0;
  root.traverse((node) => {
    if (node.name) nodes.push(node.name);
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    meshes += 1;
    const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    if (mat?.name) materials.set(mat.name, mat);
  });
  return { box, size, center, materials, nodes, meshes };
}

function round(v: number, digits = 4): number {
  return Number(v.toFixed(digits));
}

async function main() {
  const failures: string[] = [];
  const report: Record<string, unknown> = {};
  for (const [name, expected] of Object.entries(EXPECTED)) {
    const glbPath = path.join(outDir, `${name}.glb`);
    const pngPath = path.join(outDir, `${name}.png`);
    const root = await loadGlb(glbPath);
    const info = inspect(root);
    const png = pngSize(await fs.readFile(pngPath));

    const dims = [info.size.x, info.size.y, info.size.z];
    dims.forEach((value, i) => {
      if (Math.abs(value - expected.size[i]) > 0.005) {
        failures.push(`${name}: size[${i}]=${round(value)} expected ${expected.size[i]}`);
      }
    });
    // Z-up → Y-up：三轴尺寸与落地高度逐一比对（高度落在 Y 轴、深度落在 Z 轴）
    if (Math.abs(info.box.min.y - expected.minY) > 0.003) {
      failures.push(`${name}: ground minY=${round(info.box.min.y)} expected ${expected.minY}`);
    }
    for (const matName of Object.keys(expected.materials)) {
      if (!info.materials.has(matName)) failures.push(`${name}: missing material ${matName}`);
    }

    // 材质颜色/粗糙度可读，且不是纯白占位
    const materialReport: Record<string, unknown> = {};
    for (const [matName, mat] of info.materials) {
      // getHexString 默认按 sRGB 输出（three 内部工作色为线性）
      const hex = `#${mat.color.getHexString()}`;
      materialReport[matName] = {
        color: hex,
        metallic: round(mat.metalness, 3),
        roughness: round(mat.roughness, 3),
      };
      const want = expected.materials[matName];
      if (want && hex !== want) {
        failures.push(`${name}: material ${matName} color ${hex} expected ${want}`);
      }
      if (!Number.isFinite(mat.roughness) || hex === '#ffffff') {
        failures.push(`${name}: material ${matName} looks invalid`);
      }
    }

    // 现有动作驱动：把 GLB 放进动作组，按 stage 相同的变换写法逐帧更新
    const group = new THREE.Group();
    group.add(root);
    const frames: Record<string, unknown> = {};
    const sampleFrames = [0, 15, 30, 45, 60, 90];
    const positions: THREE.Vector3[] = [];
    for (const frame of sampleFrames) {
      let pose;
      if (expected.motion === 'slide') {
        pose = slidePose({ motion: 'slide', durationFrames: 90, start: [-3.1, 2.7, 0], end: [2.9, 0.3, 0] }, frame);
      } else if (expected.motion === 'dribble') {
        pose = dribblePose({ motion: 'dribble', durationFrames: 90, bounce: { periodFrames: 18, height: 0.62 } }, frame).pose;
      } else {
        // 手持道具：挂到拍球右手位置（与 ThreeActionStage 相同的 root + 局部手位换算）
        const d = dribblePose({ motion: 'dribble', durationFrames: 90, bounce: { periodFrames: 18, height: 0.62 } }, frame);
        const [hx, hy, hz] = d.pose.handR;
        pose = {
          root: [d.pose.root[0] + hx, d.pose.root[1] + hy, d.pose.root[2] + hz],
          rotY: d.pose.rotY,
          rotZ: 0,
        };
      }
      group.position.set(pose.root[0], pose.root[1], pose.root[2]);
      group.rotation.set(0, pose.rotY, pose.rotZ);
      group.updateMatrixWorld(true);
      const worldBox = new THREE.Box3().setFromObject(group);
      if (![...worldBox.min.toArray(), ...worldBox.max.toArray()].every(Number.isFinite)) {
        failures.push(`${name}: non-finite bbox at frame ${frame}`);
      }
      positions.push(group.position.clone());
      frames[String(frame)] = {
        root: pose.root.map((v) => round(v, 3)),
        rotZ: round(pose.rotZ, 3),
        worldMinY: round(worldBox.min.y, 3),
      };
    }
    const moved = positions.some((p, i) => i > 0 && p.distanceTo(positions[0]) > 0.05);
    if (!moved) failures.push(`${name}: motion did not move the asset (${expected.motion})`);
    // 滑梯动作末段应站起、旋转角减小
    if (expected.motion === 'slide') {
      const firstRot = Number((frames['0'] as any).rotZ);
      const lastRot = Number((frames['90'] as any).rotZ);
      if (!(Math.abs(lastRot) < Math.abs(firstRot))) {
        failures.push(`${name}: slidePose did not transition to standing pose`);
      }
    }

    report[name] = {
      glb: `${name}.glb`,
      png: { file: `${name}.png`, ...png },
      nodes: info.nodes,
      meshes: info.meshes,
      sizeMeters: dims.map((v) => round(v)),
      bboxMinY: round(info.box.min.y),
      materials: materialReport,
      motion: expected.motion,
      motionFrames: frames,
    };
  }
  console.log(JSON.stringify({ ok: failures.length === 0, failures, report }, null, 2));
  if (failures.length) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
