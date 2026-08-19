// thebes.ts — minimal browser client for a Thebes backend canister.
//
// Talks the node HTTP surface the way the substrate's own dapps do
// (sample-dapp / memphis-client pattern):
//
//   query:  POST /api/query    { canister_id, method, arg, sender }
//   update: GET  /api/next_nonce?sender=…
//           POST /api/call     { canister_id, method, arg, sender, nonce }
//           GET  /api/receipt?hash=…   (poll until the chain finalizes)
//
// `arg` and `reply` are hex-encoded Candid bytes. This file hand-rolls
// exactly the Candid subset the starter backend uses — text, nat,
// nat64 — so the template has zero runtime dependencies. Grow it as
// your interface grows, or swap in a full Candid library later.

export const BACKEND_CANISTER_ID = 33531937778696;

// Same-origin when served from the chain via the boundary
// (/_/raw/<cid>/…). The Vite dev server proxies /api there too, so
// `npm run dev` works against the live network out of the box.
const BASE = "";

// ─── hex ─────────────────────────────────────────────────────────────

function bytesToHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 ? "0" + hex : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

// ─── LEB128 (unsigned + signed) ──────────────────────────────────────

function uleb(n: bigint): number[] {
  const out: number[] = [];
  for (;;) {
    const byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n === 0n) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}

function ulebDecode(buf: Uint8Array, off: number): [bigint, number] {
  let result = 0n;
  let shift = 0n;
  for (;;) {
    const byte = buf[off++];
    if (byte === undefined) throw new Error("candid: truncated uleb128");
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [result, off];
    shift += 7n;
  }
}

function slebDecode(buf: Uint8Array, off: number): [bigint, number] {
  let result = 0n;
  let shift = 0n;
  for (;;) {
    const byte = buf[off++];
    if (byte === undefined) throw new Error("candid: truncated sleb128");
    result |= BigInt(byte & 0x7f) << shift;
    shift += 7n;
    if ((byte & 0x80) === 0) {
      if (byte & 0x40) result -= 1n << shift; // sign-extend
      return [result, off];
    }
  }
}

// ─── Candid encode (the subset the starter needs) ────────────────────

const MAGIC = [0x44, 0x49, 0x44, 0x4c]; // "DIDL"
const TYPE_TEXT_SLEB = 0x71; // sleb128(-15), the `text` type code

export type Note = {
  id: bigint;
  title: string;
  content: string;
  createdAt: bigint;
};

/// Encode zero arguments: `()`.
export function encodeEmpty(): string {
  return bytesToHex(new Uint8Array([...MAGIC, 0, 0]));
}

/// Encode a single `(text)` argument.
export function encodeText(s: string): string {
  const utf8 = new TextEncoder().encode(s);
  return bytesToHex(
    new Uint8Array([
      ...MAGIC,
      0, // empty type table (primitives don't need entries)
      1, // one argument
      TYPE_TEXT_SLEB,
      ...uleb(BigInt(utf8.length)),
      ...utf8,
    ])
  );
}



// Encode (text, text) for create_note
// Encode a single Nat argument.
export function encodeNat(n: bigint): string {
  return bytesToHex(
    new Uint8Array([
      ...MAGIC,
      0, // empty type table
      1, // one argument
      0x7d, // nat
      ...uleb(n),
    ])
  );
}

// Encode (Text, Text) for create_note.
export function encodeCreateNote(
  title: string,
  content: string
): string {
  const titleBytes = new TextEncoder().encode(title);
  const contentBytes = new TextEncoder().encode(content);

  return bytesToHex(
    new Uint8Array([
      ...MAGIC,
      0, // empty type table
      2, // two arguments
      TYPE_TEXT_SLEB,
      TYPE_TEXT_SLEB,

      ...uleb(BigInt(titleBytes.length)),
      ...titleBytes,

      ...uleb(BigInt(contentBytes.length)),
      ...contentBytes,
    ])
  );
}

// Encode (Nat, Text, Text) for update_note.
export function encodeUpdateNote(
  id: bigint,
  title: string,
  content: string
): string {
  const titleBytes = new TextEncoder().encode(title);
  const contentBytes = new TextEncoder().encode(content);

  return bytesToHex(
    new Uint8Array([
      ...MAGIC,
      0, // empty type table
      3, // three arguments

      0x7d, // nat
      TYPE_TEXT_SLEB, // text
      TYPE_TEXT_SLEB, // text

      ...uleb(id),

      ...uleb(BigInt(titleBytes.length)),
      ...titleBytes,

      ...uleb(BigInt(contentBytes.length)),
      ...contentBytes,
    ])
  );
}

// Encode (nat) for get_note
// and delete_note
export function encodeNoteId(id: bigint): string {
  return bytesToHex(
    new Uint8Array([
      ...MAGIC,
      0,
      1,
      0x7d, // nat
      ...uleb(id),
    ])
  );
}

// ─── Candid decode (text | nat | nat64) ──────────────────────────────

/// Decode a single-value Candid reply. Supports the primitive returns
/// the starter backend produces: text (0x71), nat (0x7d), nat64 (0x78).

export function decodeReply(hex: string): string | bigint | Note[] {
  const buf = hexToBytes(hex);

  if (
    buf.length < 4 ||
    buf[0] !== 0x44 ||
    buf[1] !== 0x49 ||
    buf[2] !== 0x44 ||
    buf[3] !== 0x4c
  ) {
    throw new Error("candid: bad magic in reply");
  }

  let off = 4;

  let tableCount: bigint;
  [tableCount, off] = ulebDecode(buf, off);

  /*
   * Primitive replies have no type table.
   *
   * Our Note[] reply has a type table, so handle that separately.
   */
  if (tableCount === 0n) {
    let argCount: bigint;
    [argCount, off] = ulebDecode(buf, off);

    if (argCount === 0n) return "";

    let ty: bigint;
    [ty, off] = slebDecode(buf, off);

    switch (ty) {
      case -15n: {
        // text
        let len: bigint;
        [len, off] = ulebDecode(buf, off);

        const end = off + Number(len);

        return new TextDecoder().decode(buf.slice(off, end));
      }

      case -3n: {
        // nat
        const [v] = ulebDecode(buf, off);
        return v;
      }

      case -8n: {
        // nat64
        let v = 0n;

        for (let i = 7; i >= 0; i--) {
          v = (v << 8n) | BigInt(buf[off + i]);
        }

        return v;
      }

      default:
        throw new Error(
          `candid: unsupported reply type ${ty}`
        );
    }
  }

  /*
   * Note[] reply.
   *
   * The type table describes:
   *
   *   vec Note
   *       Note = record {
   *         id : nat;
   *         title : text;
   *         content : text;
   *         createdAt : nat64;
   *       }
   *
   * We only need to understand this exact structure.
   */

  if (tableCount !== 2n) {
    throw new Error(
      `candid: unexpected type table size ${tableCount}`
    );
  }

  // Type 0: vec Note
  let typeCode: bigint;
  [typeCode, off] = slebDecode(buf, off);

  if (typeCode !== -19n) {
    throw new Error("candid: expected vec type");
  }

  let noteTypeRef: bigint;
  [noteTypeRef, off] = slebDecode(buf, off);

  // Type 1: Note record
  if (noteTypeRef !== 1n) {
    throw new Error("candid: unexpected Note type reference");
  }

  [typeCode, off] = slebDecode(buf, off);

  if (typeCode !== -20n) {
    throw new Error("candid: expected record type");
  }

  // Four record fields.
  const fieldTypes: bigint[] = [];

  for (let i = 0; i < 4; i++) {
    [, off] = ulebDecode(buf, off);

    let fieldType: bigint;
    [fieldType, off] = slebDecode(buf, off);

    fieldTypes.push(fieldType);
  }

  // Expected:
  //
  // id        -> nat    (-3)
  // title     -> text   (-15)
  // content   -> text   (-15)
  // createdAt -> nat64  (-8)
  //
  if (
    fieldTypes[0] !== -3n ||
    fieldTypes[1] !== -15n ||
    fieldTypes[2] !== -15n ||
    fieldTypes[3] !== -8n
  ) {
    throw new Error("candid: unexpected Note field types");
  }

  /*
   * Now the actual value starts.
   *
   * Because the return type is vec Note, the first value is the
   * number of notes.
   */

  let noteCount: bigint;
  [noteCount, off] = ulebDecode(buf, off);

  const notes: Note[] = [];

  for (let i = 0; i < Number(noteCount); i++) {
    // id : nat
    let id: bigint;
    [id, off] = ulebDecode(buf, off);

    // title : text
    let titleLength: bigint;
    [titleLength, off] = ulebDecode(buf, off);

    const titleEnd = off + Number(titleLength);

    const title = new TextDecoder().decode(
      buf.slice(off, titleEnd)
    );

    off = titleEnd;

    // content : text
    let contentLength: bigint;
    [contentLength, off] = ulebDecode(buf, off);

    const contentEnd = off + Number(contentLength);

    const content = new TextDecoder().decode(
      buf.slice(off, contentEnd)
    );

    off = contentEnd;

    // createdAt : nat64
    let createdAt = 0n;

    for (let j = 7; j >= 0; j--) {
      createdAt =
        (createdAt << 8n) |
        BigInt(buf[off + j]);
    }

    off += 8;

    notes.push({
      id,
      title,
      content,
      createdAt,
    });
  }

  return notes;
}

function decodeNat(buf: Uint8Array, off: number): [bigint, number] {
  return ulebDecode(buf, off);
}



function decodeTextValue(
  buf: Uint8Array,
  off: number
): [string, number] {
  let len: bigint;
  [len, off] = ulebDecode(buf, off);

  const end = off + Number(len);

  if (end > buf.length) {
    throw new Error("candid: truncated text");
  }

  return [
    new TextDecoder().decode(buf.slice(off, end)),
    end,
  ];
}

function decodeNoteValue(
  buf: Uint8Array,
  off: number
): [Note, number] {

  let id: bigint;
  [id, off] = decodeNat(buf, off);

  let title: string;
  [title, off] = decodeTextValue(buf, off);

  let content: string;
  [content, off] = decodeTextValue(buf, off);

  let createdAt: bigint;
  [createdAt, off] = decodeNat(buf, off);

  return [
    {
      id,
      title,
      content,
      createdAt,
    },
    off,
  ];
}

export function decodeNotes(hex: string): Note[] {
  const buf = hexToBytes(hex);

  if (
    buf.length < 4 ||
    buf[0] !== 0x44 ||
    buf[1] !== 0x49 ||
    buf[2] !== 0x44 ||
    buf[3] !== 0x4c
  ) {
    throw new Error("candid: bad magic in reply");
  }

  let off = 4;

  // Type table
  let tableCount: bigint;
  [tableCount, off] = ulebDecode(buf, off);

  /*
   * [Note] is a compound Candid type, so unlike the old
   * decodeReply(), we expect a type table here.
   *
   * We'll parse the type table and then read the array.
   */

  for (let i = 0n; i < tableCount; i++) {
    // We currently expect the Note record:
    // record {
    //   id : nat;
    //   title : text;
    //   content : text;
    //   createdAt : int;
    // }
    //
    // The exact table encoding is handled below.
    
    let fieldCount: bigint;
    [fieldCount, off] = ulebDecode(buf, off);

    for (let j = 0n; j < fieldCount; j++) {
      // field hash
      [, off] = ulebDecode(buf, off);

      // field type
      let fieldType: bigint;
      [fieldType, off] = slebDecode(buf, off);

      // We don't need the type information here because
      // we know the structure of Note from our Motoko backend.
      void fieldType;
    }
  }

  // Number of returned values
  let returnCount: bigint;
  [returnCount, off] = ulebDecode(buf, off);

  if (returnCount !== 1n) {
    throw new Error("candid: expected one return value");
  }

  // Return type — reference to the array type.
  let returnType: bigint;
  [returnType, off] = slebDecode(buf, off);
  void returnType;

  // Array length
  let noteCount: bigint;
  [noteCount, off] = ulebDecode(buf, off);

  const notes: Note[] = [];

  for (let i = 0n; i < noteCount; i++) {
    let note: Note;
    [note, off] = decodeNoteValue(buf, off);

    notes.push(note);
  }

  return notes;
}

// ─── sender identity (demo-grade) ────────────────────────────────────
//
// Updates need a sender + nonce. This starter uses a random per-browser
// sender kept in localStorage — enough for the demo counter. For real
// user identity, integrate Memphis (the substrate's identity layer).

function demoSender(): string {
  // Scoped per backend cid. localStorage is per-ORIGIN, and every app on
  // the gateway shares one origin, so an unscoped key hands the SAME
  // sender to every project — their nonce sequences then interleave and
  // one app's submit gets rejected as a replay of another's.
  const KEY = `thebes-demo-sender:${BACKEND_CANISTER_ID}`;
  let s = localStorage.getItem(KEY);
  if (!s) {
    const b = new Uint8Array(8);
    crypto.getRandomValues(b);
    s = bytesToHex(b);
    localStorage.setItem(KEY, s);
  }
  return s;
}

// ─── transient-tolerant fetch ─────────────────────────────────────────
//
// The boundary fans out to a validator set; when one validator is
// briefly unreachable the gateway answers 502 with
// "validator unreachable". That is transient — the next attempt routes
// elsewhere. Retry a few times with backoff so a healthy cluster never
// surfaces a scary error to the user. Only idempotent reads and the
// pre-submit steps use this; the submitted update itself is never
// retried (that could double-execute), its receipt is polled instead.

const RETRIES = 3;

function isTransient(status: number, body: string): boolean {
  return (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    /validator unreachable|no healthy validator|unhealthy/i.test(body)
  );
}

async function fetchWithRetry(url: string, init?: RequestInit): Promise<any> {
  let lastErr = "";
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
    try {
      const r = await fetch(url, init);
      const text = await r.text();
      if (!r.ok && isTransient(r.status, text)) {
        lastErr = `HTTP ${r.status}: ${text.slice(0, 200)}`;
        continue;
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`malformed reply: ${text.slice(0, 200)}`);
      }
    } catch (e) {
      // Network-level failure (DNS, connection reset) — also transient.
      lastErr = String(e);
    }
  }
  throw new Error(`the network is briefly unreachable — please try again (${lastErr})`);
}

// ─── the three motions ───────────────────────────────────────────────

export async function query(method: string, argHex: string): Promise<string | bigint | Note[]> {
  const j = await fetchWithRetry(`${BASE}/api/query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      canister_id: BACKEND_CANISTER_ID,
      method,
      arg: argHex,
      sender: demoSender(),
    }),
  });
  if (j.status !== "success") throw new Error(j.error || "query failed");
  return decodeReply(j.reply || "");
}

async function submitCall(
  method: string,
  argHex: string,
  sender: string,
  nonce: number
): Promise<any> {
  // The submit itself is deliberately NOT retried on a transient: a retry
  // after a submit that actually landed would execute the update twice.
  const r = await fetch(`${BASE}/api/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      canister_id: BACKEND_CANISTER_ID,
      method,
      arg: argHex,
      sender,
      nonce,
    }),
  });
  const text = await r.text();
  if (!r.ok && isTransient(r.status, text)) {
    throw new Error("the network is briefly unreachable — please try again");
  }
  return JSON.parse(text);
}

export async function call(method: string, argHex: string): Promise<string | bigint | Note[]> {
  const sender = demoSender();
  const nj = await fetchWithRetry(`${BASE}/api/next_nonce?sender=${sender}`, {
    cache: "no-store",
  });
  if (typeof nj.next_nonce !== "number") throw new Error("malformed next_nonce reply");

  let j = await submitCall(method, argHex, sender, nj.next_nonce);

  // Nonce recovery. A replay rejection means the nonce we were given was
  // behind the substrate's replay set — the call did NOT execute, so
  // re-submitting is safe. The rejection helpfully names the real
  // high-water mark ("nonce 0 already used (last seen: 8)"), so resubmit
  // at last_seen + 1 rather than guessing.
  if (!j.queued && typeof j.error === "string" && /nonce .* already used/i.test(j.error)) {
    const m = j.error.match(/last seen:\s*(\d+)/i);
    const recovered = m ? Number(m[1]) + 1 : nj.next_nonce + 1;
    j = await submitCall(method, argHex, sender, recovered);
  }

  if (!j.queued || !j.message_hash) throw new Error(j.error || "call rejected");
  return pollReceipt(j.message_hash);
}

async function pollReceipt(hashHex: string): Promise<string | bigint | Note[]> {
  const deadline = Date.now() + 30_000;
  let transientPolls = 0;
  while (Date.now() < deadline) {
    try {
      const j = await fetchWithRetry(`${BASE}/api/receipt?hash=${hashHex}`);
      if (j.found) {
        if (j.status === "success") return decodeReply(j.reply || "");
        throw new Error(j.error || "call failed on chain");
      }
    } catch (e) {
      // A transient during polling is not a failed call — the update may
      // still be in flight. Keep polling until the deadline.
      if (++transientPolls > 10) throw e;
    }
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error("timed out waiting for the chain's receipt");
}

// ─── Note API ────────────────────────────────────────────────────────

export async function createNote(
  title: string,
  content: string
): Promise<bigint> {
  const result = await call(
    "create_note",
    encodeCreateNote(title, content)
  );

  if (typeof result !== "bigint") {
    throw new Error("create_note returned an unexpected value");
  }

  return result;
}

export async function updateNote(
  id: bigint,
  title: string,
  content: string
): Promise<boolean> {
  const result = await call(
    "update_note",
    encodeUpdateNote(id, title, content)
  );

  if (typeof result !== "bigint") {
    throw new Error("update_note returned an unexpected value");
  }

  return result === 1n;
}

export async function deleteNote(id: bigint): Promise<boolean> {
  const result = await call(
    "delete_note",
    encodeNoteId(id)
  );

  if (typeof result !== "bigint") {
    throw new Error("delete_note returned an unexpected value");
  }

  return result === 1n;
}
