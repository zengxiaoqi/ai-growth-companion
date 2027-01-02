import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  eruptionParticlesAt,
  isMorphScene,
  morphStageAt,
  resolveSubjectMotionKind,
  subjectPoseAt,
  type SubjectMotionKind,
} from "./subject-motion";

describe("resolveSubjectMotionKind 通用解析（非主题硬编码）", () => {
  it("三验收主题 + 样片主题落到各自原语", () => {
    assert.equal(resolveSubjectMotionKind("蜜蜂", "蜜蜂采蜜"), "fly");
    assert.equal(
      resolveSubjectMotionKind("小蝌蚪", "小蝌蚪慢慢长大，变成青蛙"),
      "morph",
    );
    assert.equal(resolveSubjectMotionKind("火山", "火山喷发了"), "erupt");
    assert.equal(resolveSubjectMotionKind("海星", "海星爬行"), "crawl");
    assert.equal(resolveSubjectMotionKind("青蛙", "青蛙跳来跳去"), "hop");
    assert.equal(resolveSubjectMotionKind("小鱼", "小鱼游来游去"), "swim");
  });

  it("同类新主题不改代码也能解析", () => {
    assert.equal(resolveSubjectMotionKind("蝴蝶"), "fly");
    assert.equal(resolveSubjectMotionKind("蜗牛"), "crawl");
    assert.equal(resolveSubjectMotionKind("兔子"), "hop");
    assert.equal(resolveSubjectMotionKind("鲸鱼"), "swim");
    assert.equal(resolveSubjectMotionKind("毛毛虫", "毛毛虫变成蝴蝶"), "morph");
    assert.equal(resolveSubjectMotionKind("间歇泉"), "erupt");
  });

  it("蝌蚪无变化语境时是游动，不是形态变化", () => {
    assert.equal(resolveSubjectMotionKind("小蝌蚪", "蝌蚪在水里游"), "swim");
  });

  it("未知主体回退 float，显式 hint 优先，非法 hint 忽略", () => {
    assert.equal(resolveSubjectMotionKind("积木"), "float");
    assert.equal(resolveSubjectMotionKind("积木", "", "hop"), "hop");
    assert.equal(resolveSubjectMotionKind("蜜蜂", "", "bogus"), "fly");
  });

  it("isMorphScene 需要变化语境 + 至少两阶段", () => {
    assert.equal(isMorphScene(["小蝌蚪", "青蛙"], "蝌蚪变成青蛙"), true);
    assert.equal(isMorphScene(["小蝌蚪"], "蝌蚪变成青蛙"), false);
    assert.equal(isMorphScene(["小蝌蚪", "青蛙"], "池塘里有蝌蚪和青蛙"), false);
  });
});

const range = (values: number[]) =>
  Math.max(...values) - Math.min(...values);

describe("subjectPoseAt 主体本身在动（位移+变形）", () => {
  const sample = (kind: SubjectMotionKind) =>
    Array.from({ length: 240 }, (_, i) =>
      subjectPoseAt(kind, i / 30, i / 239, 0),
    );

  it("fly：水平巡航幅度大、转向翻面、翅膀压扁", () => {
    const poses = sample("fly");
    assert.ok(range(poses.map((p) => p.xRatio)) > 0.4, "巡航跨度");
    assert.ok(poses.some((p) => p.scaleX < 0), "掉头镜像");
    assert.ok(range(poses.map((p) => p.scaleY)) > 0.08, "扇翅形变");
    assert.ok(range(poses.map((p) => p.rotateDeg)) > 15, "银行倾斜");
  });

  it("swim：单调推进 + 脊柱弯曲 skew", () => {
    const poses = sample("swim");
    assert.ok(poses[239].xRatio - poses[0].xRatio > 0.3, "游过画面");
    assert.ok(range(poses.map((p) => p.skewXDeg)) > 10, "摆尾弯曲");
  });

  it("crawl：蠕动拉长缩短 + 步进位移", () => {
    const poses = sample("crawl");
    assert.ok(range(poses.map((p) => p.scaleX)) > 0.12, "伸缩蠕动");
    assert.ok(poses[239].xRatio - poses[0].xRatio > 0.3, "爬过画面");
  });

  it("hop：腾空高度 + 落地压扁", () => {
    const poses = sample("hop");
    assert.ok(Math.min(...poses.map((p) => p.yRatio)) < -0.14, "腾空");
    assert.ok(Math.min(...poses.map((p) => p.scaleY)) < 0.85, "落地压扁");
    assert.ok(Math.max(...poses.map((p) => p.scaleY)) > 1.04, "腾空拉伸");
  });

  it("morph 单阶段：持续生长", () => {
    const poses = sample("morph");
    assert.ok(poses[239].scaleX - poses[0].scaleX > 0.3, "长大");
  });

  it("erupt：本体锚定微震（不平移）", () => {
    const poses = sample("erupt");
    assert.ok(range(poses.map((p) => p.xRatio)) < 0.01, "本体不漂移");
    assert.ok(range(poses.map((p) => p.scaleY)) > 0.03, "脉动");
  });

  it("确定性：同输入同输出", () => {
    assert.deepEqual(
      subjectPoseAt("fly", 1.23, 0.4, 1),
      subjectPoseAt("fly", 1.23, 0.4, 1),
    );
  });
});

describe("morphStageAt / eruptionParticlesAt", () => {
  it("形态变化首尾阶段交接", () => {
    const start = morphStageAt(0, 2);
    const mid = morphStageAt(0.5, 2);
    const end = morphStageAt(1, 2);
    assert.ok(start[0].opacity > 0.9 && start[1].opacity < 0.1);
    assert.ok(mid[0].opacity > 0.2 && mid[1].opacity > 0.2, "中段交叉淡化");
    assert.ok(end[0].opacity < 0.1 && end[1].opacity > 0.9);
    assert.ok(end[1].scale > start[1].scale, "新阶段长大入场");
  });

  it("喷发粒子：熔岩升空、烟柱上升扩散", () => {
    const particles = eruptionParticlesAt(2.0, 7);
    const lava = particles.filter((p) => p.kind === "lava");
    const smoke = particles.filter((p) => p.kind === "smoke");
    assert.ok(lava.length >= 30 && smoke.length >= 10);
    assert.ok(Math.min(...lava.map((p) => p.yRatio)) < -0.15, "熔岩喷高");
    assert.ok(Math.min(...smoke.map((p) => p.yRatio)) < -0.25, "烟柱上升");
    assert.deepEqual(eruptionParticlesAt(2.0, 7), particles, "确定性");
  });
});
