// Keeps snapshots of the whole machine. A snapshot is ~60 MB, but consecutive
// ones share nearly all of their memory pages, so each distinct 4 KB page is
// stored once and a snapshot is a list of page references.

const PAGE = 4096;
const WORDS = PAGE / 4;
const LIMIT = 40;

let pages = new Map(); // hash -> [Uint32Array, ...]
const snapshots = new Map(); // id -> { length, ranges: [{ offset, pages, tail }] }

self.onmessage = ({ data }) => {
  if (data.type === 'save') {
    snapshots.set(data.id, split(data.state));
    const dropped = [];
    while (snapshots.size > LIMIT) {
      const oldest = snapshots.keys().next().value;
      snapshots.delete(oldest);
      dropped.push(oldest);
    }
    if (dropped.length) collect();
    self.postMessage({ type: 'saved', id: data.id, dropped, bytes: storedBytes() });
  } else if (data.type === 'load') {
    const state = join(snapshots.get(data.id));
    self.postMessage({ type: 'loaded', id: data.id, state }, [state]);
  } else if (data.type === 'drop') {
    for (const id of data.ids) snapshots.delete(id);
    collect();
  }
};

// Page alignment differs between buffers inside the state file, so split each
// buffer on its own. v86's header gives their offsets: magic, version, total
// length and JSON length as int32, then the JSON, then the buffers.
function split(state) {
  const infoLength = new Int32Array(state, 0, 4)[3];
  const info = JSON.parse(new TextDecoder().decode(new Uint8Array(state, 16, infoLength)));
  const base = (16 + infoLength + 3) & ~3;
  const ranges = [{ offset: 0, pages: [], tail: new Uint8Array(state.slice(0, base)) }];
  for (const { offset, length } of info.buffer_infos) {
    const start = base + offset;
    const whole = Math.floor(length / PAGE);
    const refs = new Array(whole);
    for (let i = 0; i < whole; i++) refs[i] = intern(new Uint32Array(state, start + i * PAGE, WORDS));
    ranges.push({ offset: start, pages: refs, tail: new Uint8Array(state.slice(start + whole * PAGE, start + length)) });
  }
  return { length: state.byteLength, ranges };
}

function intern(page) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < WORDS; i++) hash = Math.imul(hash ^ page[i], 0x01000193) ^ (hash >>> 15);
  const bucket = pages.get(hash);
  const known = bucket?.find((candidate) => same(candidate, page));
  if (known) return known;
  const copy = page.slice();
  if (bucket) bucket.push(copy);
  else pages.set(hash, [copy]);
  return copy;
}

function same(a, b) {
  for (let i = 0; i < WORDS; i++) if (a[i] !== b[i]) return false;
  return true;
}

function join({ length, ranges }) {
  const state = new ArrayBuffer(length);
  const bytes = new Uint8Array(state);
  for (const range of ranges) {
    range.pages.forEach((page, i) => new Uint32Array(state, range.offset + i * PAGE, WORDS).set(page));
    bytes.set(range.tail, range.offset + range.pages.length * PAGE);
  }
  return state;
}

/** Forgets pages that no remaining snapshot uses. */
function collect() {
  const used = new Set();
  for (const { ranges } of snapshots.values()) for (const r of ranges) for (const page of r.pages) used.add(page);
  for (const [hash, bucket] of pages) {
    const kept = bucket.filter((page) => used.has(page));
    if (kept.length) pages.set(hash, kept);
    else pages.delete(hash);
  }
}

function storedBytes() {
  let count = 0;
  for (const bucket of pages.values()) count += bucket.length;
  return count * PAGE;
}
