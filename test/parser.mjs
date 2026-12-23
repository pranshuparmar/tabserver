// The HTTP parser must not care how TCP happens to slice the bytes.
import assert from 'node:assert/strict';
import { ResponseParser } from '../web/http.js';

const cases = [
  ['length', 'GET', 'HTTP/1.1 200 OK\r\nContent-Length: 5\r\nX: a: b\r\n\r\nhello', 200, 'hello', true],
  ['chunked', 'GET', 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nhel\r\n2;x=y\r\nlo\r\n0\r\n\r\n', 200, 'hello', true],
  ['until close', 'GET', 'HTTP/1.0 404 Not Found\r\n\r\nhello', 404, 'hello', true],
  ['no reason phrase', 'GET', 'HTTP/1.1 200\r\nContent-Length: 0\r\n\r\n', 200, '', true],
  ['HEAD', 'HEAD', 'HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n', 200, '', true],
  ['304', 'GET', 'HTTP/1.1 304 Not Modified\r\n\r\n', 304, '', true],
  ['100 first', 'POST', 'HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok', 200, 'ok', true],
  ['cut short', 'GET', 'HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nhello', 200, 'hello', false],
];
for (const [name, method, text, status, body, whole] of cases) {
  const bytes = new TextEncoder().encode(text);
  for (const size of [1, 2, 3, 7, bytes.length]) {
    let head;
    let got = '';
    const parser = new ResponseParser(method, { head: (h) => { head = h; }, data: (d) => { got += new TextDecoder().decode(d); } });
    for (let i = 0; i < bytes.length; i += size) parser.push(bytes.slice(i, i + size));
    assert.equal(parser.finish(), whole, `${name}, ${size} at a time`);
    assert.equal(head.status, status, name);
    assert.equal(got, body, `${name}, ${size} at a time`);
  }
}
assert.throws(() => new ResponseParser('GET', {}).push(new TextEncoder().encode('SSH-2.0-nope\r\n\r\n')), /not HTTP/);
console.log(`ok    HTTP parser (${cases.length} responses, 5 slicings each)`);
