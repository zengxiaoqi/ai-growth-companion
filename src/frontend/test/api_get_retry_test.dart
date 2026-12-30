import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingxi_companion/services/api_service.dart';

class _Transport implements HttpClientAdapter {
  _Transport(this.failures, {this.status});
  final int failures;
  final int? status;
  int calls = 0;

  @override
  Future<ResponseBody> fetch(RequestOptions options,
      Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    calls++;
    if (calls <= failures) {
      throw DioException(requestOptions: options,
          type: DioExceptionType.connectionError, message: 'connection closed');
    }
    return ResponseBody.fromString('{}', status ?? 200,
        headers: {Headers.contentTypeHeader: ['application/json']});
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  test('GET recovers after two transient failures', () async {
    final api = ApiService();
    final transport = _Transport(2);
    api.dio.httpClientAdapter = transport;
    final response = await api.dio.get<dynamic>('/contents');
    expect(response.statusCode, 200);
    expect(transport.calls, 3);
    api.dio.close();
  });

  test('GET gives up after two retries', () async {
    final api = ApiService();
    final transport = _Transport(99);
    api.dio.httpClientAdapter = transport;
    await expectLater(api.dio.get<dynamic>('/contents'), throwsA(isA<DioException>()));
    expect(transport.calls, 3);
    api.dio.close();
  });

  test('POST transport failures are never replayed', () async {
    final api = ApiService();
    final transport = _Transport(99);
    api.dio.httpClientAdapter = transport;
    await expectLater(api.dio.post<dynamic>('/learning'), throwsA(isA<DioException>()));
    expect(transport.calls, 1);
    api.dio.close();
  });

  test('GET HTTP errors are not retried', () async {
    final api = ApiService();
    final transport = _Transport(0, status: 503);
    api.dio.httpClientAdapter = transport;
    await expectLater(api.dio.get<dynamic>('/contents'), throwsA(isA<DioException>()));
    expect(transport.calls, 1);
    api.dio.close();
  });
}
