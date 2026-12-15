import type { InterceptedRequest, Interception, MockResponse, MockRuntime } from './mock-runtime';
import { readRequestBody } from './transport-utils';

const text = (body: MockResponse['body']): string => (typeof body === 'string' ? body : '');

const STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  422: 'Unprocessable Entity',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

/**
 * Replaces `target.XMLHttpRequest` with a subclass that asks `runtime` on `send()`. A mocked
 * request never reaches the native implementation: the subclass reports the mocked status, headers
 * and body itself and fires `readystatechange` / `load` / `loadend`. Returns a restore function.
 */
export function patchXhr(target: { XMLHttpRequest: typeof XMLHttpRequest }, runtime: MockRuntime): () => void {
  const Native = target.XMLHttpRequest;

  class MockedXMLHttpRequest extends Native {
    private _request?: { method: string; url: string };
    /** What `send()` handed to the runtime: the traffic log knows the request by it. */
    private _intercepted?: InterceptedRequest;
    private _headers: Record<string, string> = {};
    private _interception?: Interception;
    private _mock?: MockResponse;
    /** Failed without a response (a mocked network error, or the `timeout` passed): status 0, readyState 4. */
    private _failed = false;
    private _timer?: ReturnType<typeof setTimeout>;

    override open(method: string, url: string | URL, async?: boolean, username?: string | null, password?: string | null): void {
      this._request = { method, url: String(url) };
      this._headers = {};
      this._interception?.cancel();
      this._interception = undefined;
      this._mock = undefined;
      this._failed = false;
      this._clearTimer();
      if (async === undefined) super.open(method, url);
      else super.open(method, url, async, username, password);
    }

    override setRequestHeader(name: string, value: string): void {
      // Repeated headers are combined, as the platform does.
      const key = name.toLowerCase();
      this._headers[key] = key in this._headers ? `${this._headers[key]}, ${value}` : value;
      super.setRequestHeader(name, value);
    }

    override send(body?: Document | XMLHttpRequestBodyInit | null): void {
      this._intercepted = this._request
        ? {
            ...this._request,
            body: readRequestBody(body),
            headers: { ...this._headers },
            ...(typeof body === 'string' ? { raw: body } : {}),
          }
        : undefined;
      const interception = this._intercepted ? runtime.intercept(this._intercepted) : undefined;
      if (!interception) return this._sendReal(body);

      this._interception = interception;
      // The native timer never starts for a request that does not reach the network: run it here.
      if (this.timeout > 0) {
        this._timer = setTimeout(() => {
          if (this._interception !== interception) return;
          interception.cancel();
          this._interception = undefined;
          this._fail('timeout');
        }, this.timeout);
      }
      interception.onProgress((progress) => {
        const init = { lengthComputable: progress.total !== undefined, loaded: progress.loaded, total: progress.total ?? 0 };
        (progress.type === 'upload' ? this.upload : this).dispatchEvent(new ProgressEvent('progress', init));
      });
      void interception.result.then((result) => {
        if (this._interception !== interception) return; // aborted, timed out or re-opened meanwhile
        this._interception = undefined;
        this._clearTimer();
        if (result === 'passthrough') return this._sendReal(body);
        if (result === 'network-error') return this._fail('error');
        this._mock = result;
        const size = typeof result.body === 'string' ? result.body.length : 0;
        this.dispatchEvent(new Event('readystatechange'));
        this.dispatchEvent(new ProgressEvent('load', { lengthComputable: true, loaded: size, total: size }));
        this.dispatchEvent(new ProgressEvent('loadend', { lengthComputable: true, loaded: size, total: size }));
      });
    }

    /** Ends the request without a response, firing `error` or `timeout`, as the platform does. */
    private _fail(type: 'error' | 'timeout'): void {
      this._failed = true;
      this.dispatchEvent(new Event('readystatechange'));
      this.dispatchEvent(new ProgressEvent(type));
      this.dispatchEvent(new ProgressEvent('loadend'));
    }

    private _clearTimer(): void {
      if (this._timer !== undefined) clearTimeout(this._timer);
      this._timer = undefined;
    }

    /** Performs the real request and shows its response to the runtime. */
    private _sendReal(body?: Document | XMLHttpRequestBodyInit | null): void {
      const request = this._request;
      const intercepted = this._intercepted;
      if (request && runtime.wantsRealResponse(request.method, request.url)) {
        const onLoad = (): void => {
          try {
            const type = this.responseType;
            const textual = type === '' || type === 'text' || type === 'json';
            const read = (): string => (!textual ? '' : type === 'json' ? JSON.stringify(super.response) : super.responseText);
            void runtime.realResponse({
              ...request,
              status: super.status,
              contentType: super.getResponseHeader('content-type'),
              text: read,
              ...(intercepted ? { request: intercepted } : {}),
            });
          } catch {
            // never let bookkeeping break the app's request
          }
        };
        const onFail = (event: Event): void => {
          if (!intercepted) return;
          const error = event.type === 'abort' ? { name: 'AbortError' } : new Error(event.type === 'timeout' ? 'Timed out' : 'Network error');
          runtime.realFailed(intercepted, error);
        };
        this.addEventListener('load', onLoad, { once: true });
        for (const type of ['error', 'timeout', 'abort']) this.addEventListener(type, onFail, { once: true });
      }
      super.send(body);
    }

    override abort(): void {
      this._clearTimer();
      if (this._interception) {
        this._interception.cancel();
        this._interception = undefined;
        this.dispatchEvent(new ProgressEvent('abort'));
        this.dispatchEvent(new ProgressEvent('loadend'));
      }
      super.abort();
    }

    override get readyState(): number {
      return this._mock || this._failed ? 4 : super.readyState;
    }

    override get status(): number {
      if (this._failed) return 0;
      return this._mock ? this._mock.status : super.status;
    }

    override get statusText(): string {
      return this._mock ? (STATUS_TEXT[this._mock.status] ?? '') : super.statusText;
    }

    override get responseURL(): string {
      if (!this._mock || !this._request) return super.responseURL;
      return typeof location !== 'undefined' ? new URL(this._request.url, location.href).href : this._request.url;
    }

    override get responseText(): string {
      return this._mock ? text(this._mock.body) : super.responseText;
    }

    override get response(): unknown {
      if (!this._mock) return super.response;
      const body = this._mock.body;
      switch (this.responseType) {
        case 'json':
          try {
            return JSON.parse(text(body));
          } catch {
            return null;
          }
        case 'blob':
          return body instanceof Blob ? body : new Blob([body ?? ''], { type: this._mock.headers['content-type'] ?? '' });
        case 'arraybuffer':
          return body instanceof ArrayBuffer ? body : new TextEncoder().encode(text(body)).buffer;
        default:
          return text(body);
      }
    }

    override getAllResponseHeaders(): string {
      if (!this._mock) return super.getAllResponseHeaders();
      return Object.entries(this._mock.headers)
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join('');
    }

    override getResponseHeader(name: string): string | null {
      if (!this._mock) return super.getResponseHeader(name);
      return this._mock.headers[name.toLowerCase()] ?? null;
    }
  }

  target.XMLHttpRequest = MockedXMLHttpRequest;
  return () => {
    if (target.XMLHttpRequest === MockedXMLHttpRequest) target.XMLHttpRequest = Native;
  };
}
