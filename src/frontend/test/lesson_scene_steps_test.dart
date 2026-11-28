import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingxi_companion/screens/learning/lesson_scene_models.dart';
import 'package:lingxi_companion/screens/learning/scene_renderer.dart';

LessonScene stepScene() {
  return LessonScene.fromJson({
    'id': 'watch-scene-2',
    'title': '折纸飞机',
    'narration': '我们一起看看《折纸飞机》。飞得很远的纸飞机',
    'onScreenText': '折纸飞机',
    'visual': {
      'caption': '折纸飞机',
      'templateId': 'art.drawing-steps',
      'background': {'type': 'day'},
      'steps': [
        {'index': 1, 'label': '准备正方形纸'},
        {'index': 2, 'label': '对折成三角形'},
        {'index': 3, 'label': '两边向中线折'},
        {'index': 4, 'label': '翻过来折翅膀'},
      ],
    },
  });
}

Widget host(LessonScene scene) {
  return MaterialApp(
    home: Scaffold(
      body: SizedBox(width: 400, height: 360, child: SceneRenderer(scene: scene)),
    ),
  );
}

void main() {
  testWidgets('renders numbered step chips and switches the active step',
      (tester) async {
    await tester.pumpWidget(host(stepScene()));
    await tester.pumpAndSettle();

    expect(find.text('第 1 步'), findsOneWidget);
    expect(find.text('准备正方形纸'), findsOneWidget);
    expect(find.text('2'), findsOneWidget);
    expect(find.text('4'), findsOneWidget);

    await tester.tap(find.text('2'));
    await tester.pumpAndSettle();

    expect(find.text('第 2 步'), findsOneWidget);
    expect(find.text('对折成三角形'), findsOneWidget);
  });

  testWidgets('keeps the template fallback when a scene has no steps',
      (tester) async {
    final scene = LessonScene.fromJson({
      'id': 'watch-scene-1',
      'title': '欢迎来到手工制作',
      'narration': '小朋友好！今天我们一起来学习手工制作。',
      'onScreenText': '手工制作',
      'visual': {
        'caption': '手工制作',
        'templateId': 'art.drawing-steps',
        'background': {'type': 'day'},
      },
    });

    await tester.pumpWidget(host(scene));
    await tester.pumpAndSettle();

    expect(find.text('第 1 步'), findsNothing);
    expect(find.text('手工制作'), findsOneWidget);
    expect(find.textContaining('小朋友好'), findsOneWidget);
  });
}