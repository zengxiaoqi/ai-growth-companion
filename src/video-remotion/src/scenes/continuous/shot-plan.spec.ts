import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cameraAtShot,
  resolveEnvironmentKind,
  shotAtFrame,
  splitShots,
  subjectTravel,
} from "./shot-plan";

// 运行：npm run test:shot-plan（tsc 编译到临时目录后 node --test）
describe("splitShots 镜头切分", () => {
  it("总帧数严格守恒，镜头首尾相接", () => {
    for (const total of [30, 60, 90, 180, 271, 360, 540]) {
      const shots = splitShots(total, 30, 0);
      assert.equal(
        shots.reduce((sum, s) => sum + s.durationFrames, 0),
        total,
      );
      let cursor = 0;
      for (const shot of shots) {
        assert.equal(shot.startFrame, cursor);
        cursor += shot.durationFrames;
      }
    }
  });

  it("旁白 ≥4 秒时每镜落在 2–4 秒", () => {
    for (const total of [120, 180, 240, 300, 421, 540]) {
      for (const shot of splitShots(total, 30, 1)) {
        assert.ok(shot.durationFrames >= 60, `${total} -> ${shot.durationFrames}`);
        assert.ok(shot.durationFrames <= 120, `${total} -> ${shot.durationFrames}`);
      }
    }
  });

  it("短旁白单镜，不切碎", () => {
    assert.equal(splitShots(45, 30, 0).length, 1);
    assert.equal(splitShots(90, 30, 0).length, 1);
  });

  it("镜头数随旁白时长增长（约 3 秒/镜）", () => {
    assert.equal(splitShots(180, 30, 0).length, 2);
    assert.equal(splitShots(360, 30, 0).length, 4);
    assert.ok(splitShots(540, 30, 0).length >= 5);
  });

  it("机位确定性轮换：同输入同输出，相邻镜不同机位，slide 偏移错开", () => {
    const a = splitShots(360, 30, 0).map((s) => s.camera);
    const b = splitShots(360, 30, 0).map((s) => s.camera);
    assert.deepEqual(a, b);
    for (let i = 1; i < a.length; i += 1) assert.notEqual(a[i], a[i - 1]);
    const nextSlide = splitShots(360, 30, 1).map((s) => s.camera);
    assert.notEqual(nextSlide[0], a[0]);
  });

  it("特写镜头缩放可达 1.5–1.8，运镜幅度大于旧 ±12%", () => {
    const shots = splitShots(720, 30, 0);
    const closeUp = shots.find((s) => s.camera === "close-up");
    assert.ok(closeUp);
    assert.ok(closeUp.scaleTo >= 1.5 && closeUp.scaleTo <= 1.8);
    const wide = shots.find((s) => s.camera === "wide-push");
    assert.ok(wide);
    assert.ok(wide.scaleTo - wide.scaleFrom > 0.12);
  });

  it("shotAtFrame 硬切边界", () => {
    const shots = splitShots(360, 30, 0);
    assert.equal(shotAtFrame(shots, 0).index, 0);
    assert.equal(shotAtFrame(shots, shots[1].startFrame - 1).index, 0);
    assert.equal(shotAtFrame(shots, shots[1].startFrame).index, 1);
    assert.equal(shotAtFrame(shots, 359).index, shots.length - 1);
  });

  it("cameraAtShot 起止点与镜头参数一致", () => {
    const [shot] = splitShots(180, 30, 0);
    const start = cameraAtShot(shot, shot.startFrame);
    const end = cameraAtShot(shot, shot.startFrame + shot.durationFrames - 1);
    assert.equal(start.scale, shot.scaleFrom);
    assert.equal(end.scale, shot.scaleTo);
  });
});

describe("resolveEnvironmentKind 环境层选择", () => {
  it("水下/海洋类 bgType 走 underwater", () => {
    for (const bg of ["ocean", "underwater", "beach", "tidepool", "river", "海底"]) {
      assert.equal(resolveEnvironmentKind(bg), "underwater", bg);
    }
  });
  it("陆地/未声明走 land", () => {
    for (const bg of ["day", "spring", "indoor", "forest", "", undefined, null]) {
      assert.equal(resolveEnvironmentKind(bg), "land", String(bg));
    }
  });
});

describe("subjectTravel 主体推进", () => {
  it("单调推进且总位移 ≥16% 画面宽", () => {
    let prev = -Infinity;
    for (let p = 0; p <= 1.0001; p += 0.1) {
      const { xRatio } = subjectTravel(Math.min(1, p), 0, 0);
      assert.ok(xRatio >= prev);
      prev = xRatio;
    }
    const span =
      subjectTravel(1, 0, 0).xRatio - subjectTravel(0, 0, 0).xRatio;
    assert.ok(span >= 0.16);
  });
  it("方向按 slide 奇偶交替", () => {
    assert.equal(subjectTravel(0.5, 0, 0).direction, 1);
    assert.equal(subjectTravel(0.5, 1, 0).direction, -1);
  });
});
