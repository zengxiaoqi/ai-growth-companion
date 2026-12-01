import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingxi_companion/providers/content_provider.dart';
import 'package:lingxi_companion/providers/user_provider.dart';
import 'package:lingxi_companion/screens/learning/structured_lesson_screen.dart';
import 'package:lingxi_companion/services/api_service.dart';
import 'package:lingxi_companion/services/storage_service.dart';
import 'package:lingxi_companion/theme/app_theme.dart';
import 'package:lingxi_companion/theme/child_theme.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

final _lessonJson = <String, dynamic>{
  'ageGroup': '5-6',
  'steps': <Map<String, dynamic>>[
    <String, dynamic>{
      'id': 'speak',
      'label': '说',
      'module': <String, dynamic>{
        'type': 'speaking',
        'speaking': <String, dynamic>{
          'goal': '练习大声说谢谢',
          'warmup': '跟老师一起大声说三遍：谢谢！',
          'prompts': <dynamic>[
            <String, dynamic>{
              'prompt': '同学借给你一块橡皮，你要说什么？',
              'sampleAnswer': '谢谢你借我橡皮！',
              'coachTip': '记得微笑看着对方',
            },
            '妈妈帮你穿好外套，你要说什么？',
          ],
        },
        'listening': <String, dynamic>{
          'questions': <String>['别人帮了你，你应该说什么？'],
        },
      },
    },
  ],
};

class _ParentUserProvider extends UserProvider {
  // ignore: use_super_parameters
  _ParentUserProvider(StorageService storage) : super(storage);

  @override
  String? get activeRole => 'parent';

  @override
  String get activeUserType => 'parent';

  @override
  Map<String, dynamic>? get currentUser => <String, dynamic>{
        'id': 1,
        'type': 'parent',
      };
}

class _SpeakApi extends ApiService {
  @override
  Future<Map<String, dynamic>?> getContentDetail(int contentId) async =>
      <String, dynamic>{
        'id': contentId,
        'title': '会说谢谢',
        'status': 'published',
        'contentType': 'structured_lesson',
        'content': jsonEncode(_lessonJson),
        'age_range': '5-6',
      };

  @override
  Future<Map<String, dynamic>?> getLessonProgress({
    required int contentId,
    required int childId,
  }) async =>
      <String, dynamic>{'completedSteps': <String>[]};
}

ThemeData _theme() => AppTheme.lightTheme.copyWith(
      extensions: <ThemeExtension<dynamic>>[ChildThemePalette.honey],
    );

Future<void> _pumpLesson(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1200, 1600);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  SharedPreferences.setMockInitialValues(<String, Object>{});
  final prefs = await SharedPreferences.getInstance();
  final storage = StorageService(prefs);
  final api = _SpeakApi();

  await tester.pumpWidget(
    MultiProvider(
      providers: [
        ChangeNotifierProvider<UserProvider>.value(
          value: _ParentUserProvider(storage),
        ),
        Provider<ApiService>.value(value: api),
        Provider<StorageService>.value(value: storage),
        ChangeNotifierProvider<ChildThemeController>.value(
          value: ChildThemeController(storage),
        ),
        ChangeNotifierProvider<ContentProvider>.value(
          value: ContentProvider(api),
        ),
      ],
      child: MaterialApp(
        theme: _theme(),
        home: const StructuredLessonScreen(
          contentId: 1,
          childId: 2,
          previewMode: true,
        ),
      ),
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 200));
}

/// Drain the auto-read timer and its 15s playback timeout so no pending
/// timers remain after the widget tree is disposed.
Future<void> _drainTimers(WidgetTester tester) async {
  await tester.pump(const Duration(milliseconds: 500));
  await tester.pump(const Duration(seconds: 16));
  await tester.pump(const Duration(seconds: 1));
}

void main() {
  setUpAll(() {
    const methodChannel = MethodChannel('xyz.luan/audioplayers');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(methodChannel, (call) async => null);
    const eventChannel = EventChannel('xyz.luan/audioplayers/events');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockStreamHandler(
      eventChannel,
      MockStreamHandler.inline(
        onListen: (arguments, sink) {},
        onCancel: (arguments) {},
      ),
    );
  });

  testWidgets('speaking module renders as a speak step with prompt text',
      (tester) async {
    await _pumpLesson(tester);

    expect(find.text('说 - 开口说一说'), findsOneWidget);
    expect(find.text('开口说一说'), findsOneWidget);
    expect(find.text('练习大声说谢谢'), findsOneWidget);
    expect(
      find.textContaining('同学借给你一块橡皮，你要说什么？'),
      findsOneWidget,
    );
    expect(
      find.textContaining('妈妈帮你穿好外套，你要说什么？'),
      findsOneWidget,
    );
    expect(find.text('别人帮了你，你应该说什么？'), findsNothing);
    expect(find.textContaining('别人帮了你，你应该说什么？'), findsOneWidget);

    await _drainTimers(tester);
    expect(tester.takeException(), isNull);
  });

  testWidgets('prompt guidance stays hidden until 看答案 is tapped',
      (tester) async {
    await _pumpLesson(tester);

    // Only the object prompt carries guidance; the plain-string prompt does not.
    expect(find.text('看答案'), findsOneWidget);
    expect(find.textContaining('谢谢你借我橡皮！'), findsNothing);
    expect(find.textContaining('记得微笑看着对方'), findsNothing);

    await tester.tap(find.text('看答案'));
    await tester.pump();

    expect(find.text('收起'), findsOneWidget);
    expect(find.text('参考答案：谢谢你借我橡皮！'), findsOneWidget);
    expect(find.text('小提示：记得微笑看着对方'), findsOneWidget);

    await tester.tap(find.text('收起'));
    await tester.pump();

    expect(find.text('看答案'), findsOneWidget);
    expect(find.text('参考答案：谢谢你借我橡皮！'), findsNothing);
    expect(find.text('小提示：记得微笑看着对方'), findsNothing);

    await _drainTimers(tester);
    expect(tester.takeException(), isNull);
  });
}
