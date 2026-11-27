import 'package:flutter_test/flutter_test.dart';

import 'package:lingxi_companion/screens/learning/lesson_scene_models.dart';
import 'package:lingxi_companion/services/api_service.dart';

void main() {
  group('LessonScene media', () {
    test('parses scene audio and image media from visual', () {
      final document = LessonSceneDocument.fromJson({
        'mode': 'playback',
        'scenes': [
          {
            'id': 'watch-scene-1',
            'title': '听一听',
            'narration': '安静地听',
            'visual': {
              'media': {
                'audio': {
                  'url': '/course-assets/art_105/fur-elise-excerpt.mp3',
                  'durationSec': 50,
                  'title': '致爱丽丝（节选）',
                  'licenseRef': 'manifest#art_105-fur-elise-excerpt',
                },
                'image': {
                  'url': '/course-assets/art_105/beethoven-at-piano.jpg',
                  'alt': '贝多芬',
                  'licenseRef': 'manifest#art_105-beethoven-at-piano',
                },
              },
            },
          },
        ],
      });

      final scene = document.scenes.single;
      expect(scene.audio?.durationSec, 50);
      expect(scene.audio?.licenseRef, 'manifest#art_105-fur-elise-excerpt');
      expect(scene.image?.url, '/course-assets/art_105/beethoven-at-piano.jpg');
      expect(scene.image?.alt, '贝多芬');
    });

    test('scenes without media degrade to null', () {
      final document = LessonSceneDocument.fromJson({
        'scenes': [
          {'id': 's1', 'title': '纯文字', 'narration': '没有媒体'},
        ],
      });

      expect(document.scenes.single.audio, isNull);
      expect(document.scenes.single.image, isNull);
    });
  });

  group('resolveBackendAssetUrl', () {
    test('keeps absolute urls untouched', () {
      expect(
        resolveBackendAssetUrl('https://cdn.example.com/a.mp3'),
        'https://cdn.example.com/a.mp3',
      );
    });

    test('prefixes root-relative course assets with the backend origin', () {
      expect(
        resolveBackendAssetUrl('/course-assets/art_105/fur-elise-excerpt.mp3'),
        'https://lingxi.chataifree.eu.org/course-assets/art_105/fur-elise-excerpt.mp3',
      );
    });
  });
}