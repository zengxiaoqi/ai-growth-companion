import 'dart:async';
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

const _lessonJson = <String, dynamic>{
  'ageGroup': '5-6',
  'steps': <Map<String, dynamic>>[
    <String, dynamic>{
      'id': 'watch',
      'type': 'watch',
      'title': '看视频',
      'module': <String, dynamic>{'type': 'watch', 'scenes': <dynamic>[]},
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

class _VideoApi extends ApiService {
  Map<String, dynamic>? status = <String, dynamic>{
    'exists': true,
    'taskId': 43,
    'status': 'failed',
    'stage': 'failed',
    'progress': 0,
    'errorCode': 'deadline_exceeded',
    'errorMessage': 'video task 43 exceeded 30min deadline',
    'retryable': true,
  };
  final List<int> retryCalls = <int>[];
  final List<Map<String, dynamic>?> statusSequence = <Map<String, dynamic>?>[];
  Completer<Map<String, dynamic>?>? pendingStatus;
  int statusCalls = 0;

  @override
  Future<Map<String, dynamic>?> getContentDetail(int contentId) async =>
      <String, dynamic>{
        'id': contentId,
        'title': '视频可靠性测试课',
        'status': 'draft',
        'contentType': 'structured_lesson',
        'content': jsonEncode(_lessonJson),
        'age_range': '5-6',
      };

  @override
  Future<Map<String, dynamic>?> getVideoStatus(
    int lessonId,
    int childId, {
    int? taskId,
  }) async {
    statusCalls++;
    if (statusSequence.isNotEmpty) {
      if (statusCalls > 1 && pendingStatus != null) {
        return pendingStatus!.future;
      }
      final index = statusCalls - 1;
      if (index < statusSequence.length) return statusSequence[index];
    }
    return status;
  }

  @override
  Future<Map<String, dynamic>?> retryQuickGenerateTask(
    int taskId,
    int childId,
  ) async {
    retryCalls.add(taskId);
    status = <String, dynamic>{
      'exists': true,
      'taskId': taskId,
      'status': 'pending',
      'stage': 'queued',
      'progress': 0,
      'errorCode': null,
      'errorMessage': null,
      'retryable': false,
    };
    return status;
  }
}

ThemeData _theme() => AppTheme.lightTheme.copyWith(
      extensions: <ThemeExtension<dynamic>>[ChildThemePalette.honey],
    );

Future<_VideoApi> _pumpLesson(WidgetTester tester, {_VideoApi? api}) async {
  tester.view.physicalSize = const Size(1200, 1000);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  SharedPreferences.setMockInitialValues(<String, Object>{});
  final prefs = await SharedPreferences.getInstance();
  final storage = StorageService(prefs);
  final videoApi = api ?? _VideoApi();

  await tester.pumpWidget(
    MultiProvider(
      providers: [
        ChangeNotifierProvider<UserProvider>.value(
          value: _ParentUserProvider(storage),
        ),
        Provider<ApiService>.value(value: videoApi),
        Provider<StorageService>.value(value: storage),
        ChangeNotifierProvider<ChildThemeController>.value(
          value: ChildThemeController(storage),
        ),
        ChangeNotifierProvider<ContentProvider>.value(
          value: ContentProvider(videoApi),
        ),
      ],
      child: MaterialApp(
        theme: _theme(),
        home: const StructuredLessonScreen(
          contentId: 43,
          childId: 2,
          previewMode: true,
        ),
      ),
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 100));
  await tester.pump(const Duration(milliseconds: 100));
  return videoApi;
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

  testWidgets('authoring stage shows animation creation progress', (tester) async {
    final api = _VideoApi()
      ..status = <String, dynamic>{
        'exists': true,
        'taskId': 43,
        'status': 'processing',
        'stage': 'authoring',
        'progress': 20,
      };
    await _pumpLesson(tester, api: api);

    expect(find.text('视频正在生成中...'), findsOneWidget);
    expect(find.textContaining('正在创作动画'), findsOneWidget);
    expect(find.text('视频生成失败'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('failed video status stops the spinner and shows retry actions',
      (tester) async {
    final api = await _pumpLesson(tester);

    expect(find.text('视频生成失败'), findsOneWidget);
    expect(find.text('视频生成超时，未能完成最终验收'), findsOneWidget);
    expect(find.text('重新生成'), findsOneWidget);
    expect(find.text('先看动画版'), findsOneWidget);
    expect(find.text('正在生成'), findsNothing);

    await tester.tap(find.text('重新生成'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));

    expect(api.retryCalls, <int>[43]);
    expect(find.text('视频生成失败'), findsNothing);
    expect(find.textContaining('正在排队'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('initial status lookup failures retry a bounded number of times',
      (tester) async {
    final api = _VideoApi()..status = null;
    await _pumpLesson(tester, api: api);

    for (var i = 0; i < 3; i++) {
      await tester.pump(const Duration(seconds: 3));
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(api.statusCalls, 4);

    await tester.pump(const Duration(seconds: 6));
    expect(api.statusCalls, 4);
    expect(find.text('暂无视频内容'), findsOneWidget);
  });

  testWidgets('dismissing a pending video ignores a late failed response',
      (tester) async {
    final api = _VideoApi()
      ..statusSequence.addAll(<Map<String, dynamic>?>[
        <String, dynamic>{
          'exists': true,
          'taskId': 43,
          'status': 'processing',
          'stage': 'rendering',
          'progress': 40,
        },
        null,
      ])
      ..pendingStatus = Completer<Map<String, dynamic>?>();
    await _pumpLesson(tester, api: api);
    expect(find.text('视频正在生成中...'), findsOneWidget);

    await tester.pump(const Duration(seconds: 3));
    await tester.pump(const Duration(milliseconds: 100));
    expect(api.statusCalls, 2);
    await tester.tap(find.text('先看动画版'));
    await tester.pump();

    api.pendingStatus!.complete(<String, dynamic>{
      'exists': true,
      'taskId': 43,
      'status': 'failed',
      'stage': 'failed',
      'errorCode': 'deadline_exceeded',
    });
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));

    expect(find.text('视频生成失败'), findsNothing);
    expect(find.text('暂无视频内容'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('failed video can be dismissed to the animation fallback',
      (tester) async {
    await _pumpLesson(tester);

    await tester.tap(find.text('先看动画版'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));

    expect(find.text('视频生成失败'), findsNothing);
    expect(find.text('暂无视频内容'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
