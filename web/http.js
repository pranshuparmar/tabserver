// A small HTTP/1.1 client that speaks over a TCP connection into the virtual
// machine. One connection per request, response body streamed as it arrives.

const encoder = new TextEncoder();
const decoder = new TextDecoder('latin1');

export class GatewayError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * @param net      v86's network adapter
 * @param request  { method, path, headers: [[name, value]], body?: Uint8Array }
 * @param on       { head({status, statusText, headers}), data(Uint8Array) }
 * @param signal   aborts the request
 * The time limits are for connecting, for the first bytes, and for silence after those.
 * @returns a promise that resolves at the end of the body, or rejects with a GatewayError
 */
export function httpRequest(net, request, on, { signal, connectTimeout = 3000, answerTimeout = 10000, timeout = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    let conn;
    try {
      conn = net.connect(80);
    } catch {
      // A machine that shut down has switched off its network card.
      reject(new GatewayError(504, 'The machine is off.'));
      return;
    }
    const parser = new ResponseParser(request.method, on);
    let connected = false;
    let answered = false;
    let settled = false;
    let timer;

    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      try {
        // Hanging up early must be rude. After a polite FIN the server would go on
        // writing, but a closed connection answers its next packet with a reset.
        if (fn === reject) conn.state = 'closed';
        else conn.close();
      } catch { /* the network card is already off */ }
      fn(value);
    };
    const fail = (status, message) => settle(reject, new GatewayError(status, message));
    const abort = () => fail(502, 'The machine was changed while it was answering.');
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(504, 'The machine did not answer in time.'), !connected ? connectTimeout : !answered ? answerTimeout : timeout);
    };
    const ended = () => {
      if (parser.finish()) settle(resolve);
      else if (connected) fail(502, 'The web server closed the connection without answering.');
      else fail(502, 'Connection refused. Nothing is listening on port 80.');
    };

    signal?.addEventListener('abort', abort);
    touch();
    conn.on('connect', () => {
      connected = true;
      touch();
      const head = [`${request.method} ${request.path} HTTP/1.1`];
      for (const [name, value] of request.headers) head.push(`${name}: ${value}`);
      if (request.body?.length) head.push(`content-length: ${request.body.length}`);
      head.push('connection: close', '', '');
      conn.write(encoder.encode(head.join('\r\n')));
      if (request.body?.length) conn.write(request.body);
    });
    conn.on('data', (bytes) => {
      if (settled) return;
      answered = true;
      touch();
      try {
        if (parser.push(bytes)) settle(resolve);
      } catch (error) {
        fail(502, error.message);
      }
    });
    conn.on('shutdown', ended);
    conn.on('close', ended);
  });
}

export class ResponseParser {
  constructor(method, on) {
    this.method = method;
    this.on = on;
    this.buffer = new Uint8Array(0);
    this.state = 'head';
    this.remaining = 0;
  }

  /** Feeds bytes in. Returns true once the response is complete. */
  push(bytes) {
    const joined = new Uint8Array(this.buffer.length + bytes.length);
    joined.set(this.buffer);
    joined.set(bytes, this.buffer.length);
    this.buffer = joined;
    while (this.step());
    return this.state === 'done';
  }

  /** The peer closed. Returns true if that left us with a whole response. */
  finish() {
    if (this.state === 'until-close') this.state = 'done';
    return this.state === 'done';
  }

  take(n) {
    const out = this.buffer.slice(0, n);
    this.buffer = this.buffer.subarray(n);
    return out;
  }

  line() {
    const end = this.buffer.indexOf(10);
    return end < 0 ? null : decoder.decode(this.take(end + 1)).trimEnd();
  }

  /** Makes one step of progress; false when it needs more input. */
  step() {
    switch (this.state) {
      case 'head': {
        const end = decoder.decode(this.buffer).indexOf('\r\n\r\n');
        if (end < 0) return false;
        const [first, ...lines] = decoder.decode(this.take(end + 4)).trimEnd().split('\r\n');
        const match = /^HTTP\/1\.\d (\d{3}) ?(.*)$/.exec(first);
        if (!match) throw new Error('The web server sent something that is not HTTP.');
        const status = Number(match[1]);
        if (status < 200) return true;
        const headers = lines.map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]);
        const get = (name) => headers.find(([n]) => n === name)?.[1];
        this.on.head({ status, statusText: match[2], headers });
        if (this.method === 'HEAD' || status === 204 || status === 304) this.state = 'done';
        else if (/chunked/i.test(get('transfer-encoding') ?? '')) this.state = 'chunk-size';
        else if (get('content-length') !== undefined) {
          this.remaining = Number(get('content-length'));
          this.state = this.remaining ? 'length' : 'done';
        } else this.state = 'until-close';
        return this.state !== 'done';
      }
      case 'length':
      case 'chunk-data': {
        const n = Math.min(this.remaining, this.buffer.length);
        if (!n) return false;
        this.on.data(this.take(n));
        this.remaining -= n;
        if (this.remaining) return false;
        this.state = this.state === 'length' ? 'done' : 'chunk-end';
        return this.state !== 'done';
      }
      case 'chunk-size': {
        const line = this.line();
        if (line === null) return false;
        this.remaining = parseInt(line, 16);
        if (Number.isNaN(this.remaining)) throw new Error('The web server sent a broken chunk.');
        this.state = this.remaining ? 'chunk-data' : 'trailer';
        return true;
      }
      case 'chunk-end':
        if (this.line() === null) return false;
        this.state = 'chunk-size';
        return true;
      case 'trailer': {
        const line = this.line();
        if (line === null) return false;
        if (line === '') this.state = 'done';
        return this.state !== 'done';
      }
      case 'until-close':
        if (this.buffer.length) this.on.data(this.take(this.buffer.length));
        return false;
      default:
        return false;
    }
  }
}
