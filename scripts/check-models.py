#!/usr/bin/env python3
"""Looks inside every speech model the app can download, before a copy of it goes on our release.

  python3 -I scripts/check-models.py DIR             check the files in DIR (named as on the release)
  python3 -I scripts/check-models.py DIR --fetch     get what is missing from its first source, then check
  python3 -I scripts/check-models.py DIR --backup    the same, from our release
  ... --only TEXT                                    only the files whose name holds TEXT
  python3 -I scripts/check-models.py --list          the file names
  python3 -I scripts/check-models.py --self-test     does this check catch what it is here for?

The list of files, with their sha256, is read from src-tauri/src/stt.rs: what the app accepts is
what is checked here. Nothing is loaded or run. A file is read as data, from its first byte to its last:

  .onnx        every field known, every weight exactly as long as its shape says, only the operators
               of ONNX and ONNX Runtime, no reference to another file, no code
  .tzf         the TinyASR format: settings, weights, word pieces, and nothing after them
  tinylid.bin  tells the language: its list of languages and its weights, and nothing after them
  .intgemm.alphas.bin, .s2t.bin, .spm   the translator of the subtitles: weights, word list and word pieces,
               each exactly as long as its own table says
  .ttf         a font: known tables that fill the file, no program for drawing its letters
  voice.bin, unicode_indexer.bin, tts.json   beside the .onnx files of the voice: numbers only
  tokens.txt   no control characters and no invisible or direction-changing ones in what is typed
  all          no program (Windows, Mac, Linux), script, web address or shell command in it

Standard library only. Exit code 1 when anything is not as it should be.
"""
import base64, hashlib, json, mmap, os, re, sys, time, unicodedata, urllib.request, zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
problems = []


def bad(name, what):
    problems.append(f"{name}: {what}")
    print(f"   FAIL {what}")


def wanted():
    src = open(os.path.join(ROOT, "src-tauri/src/stt.rs"), encoding="utf-8").read()
    backup = re.search(r'const BACKUP: &str =\s*"([^"]+)"', src).group(1)
    out = {}
    found = re.findall(r'name: ("[^"]+"|[\w:]+),\s*url: "(https://(?:huggingface\.co|fonts\.gstatic\.com|storage\.googleapis\.com/moz-fx-translations-data--303e-prod-translations-data)/[^"?]+)[^"]*",\s*sha256: "([0-9a-f]{64})"', src)
    # Every file of the list must be read here: one that is not would go unchecked without a word.
    if not found or len(found) != len(re.findall(r'ModelFile \{\s*name:[^}]*size_hint: [\d_]+,', src)):
        sys.exit("the list in stt.rs was not understood")
    for name, url, sha in found:
        # a name given by a constant is the name the file has at its source
        name = name.strip('"') if name[0] == '"' else url.rsplit("/", 1)[1]
        out[f"{sha[:12]}-{name}"] = (name, url, sha, f"{backup}/{sha[:12]}-{name}")
    return out


def fetch(url, path):
    for n in range(8):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "model-check"}), timeout=60) as r, open(path + ".part", "wb") as f:
                while chunk := r.read(1 << 20):
                    f.write(chunk)
                size = r.headers.get("Content-Length")
            if size and int(size) != os.path.getsize(path + ".part"):
                raise OSError("ended early")
            return os.replace(path + ".part", path)
        except Exception as e:
            print(f"   not yet ({e}), again")
            time.sleep(min(60, 5 * 2 ** n))
    sys.exit(f"could not fetch {url}")


# ------------------------------------------------------------------ protobuf, read by hand

def varint(b, p):
    v = s = 0
    while True:
        c = b[p]; p += 1
        v |= (c & 127) << s
        if c < 128:
            return v, p
        s += 7
        if s > 63:
            raise ValueError("broken number")


def fields(b, p, end):
    """(field number, value or (start, end)) of one message; it must end exactly at `end`."""
    while p < end:
        key, p = varint(b, p)
        no, kind = key >> 3, key & 7
        if kind == 0:
            v, p = varint(b, p)
        elif kind in (1, 5):
            v = (p, p + (8 if kind == 1 else 4)); p = v[1]
        elif kind == 2:
            n, p = varint(b, p)
            v = (p, p + n); p += n
        else:
            raise ValueError(f"unknown wire type {kind}")
        if p > end:
            raise ValueError("a field runs past its end")
        yield no, v


# The numbers from onnx.proto. Any other field is something ONNX does not define.
MODEL = {1, 2, 3, 4, 5, 6, 7, 8, 14}  # not 20 (training) and 25 (functions): no model here needs them
GRAPH = {1, 2, 5, 10, 11, 12, 13, 14, 15, 16}
NODE = {1, 2, 3, 4, 5, 6, 7, 8, 9}
ATTR = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 20, 21}
TENSOR = {1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14}  # not 13: that points to another file
BITS = {1: 32, 2: 8, 3: 8, 4: 16, 5: 16, 6: 32, 7: 64, 9: 8, 10: 16, 11: 64, 12: 32, 13: 64, 16: 16, 21: 4, 22: 4}
DOMAINS = {"", "ai.onnx", "com.microsoft"}
# Operators that reach outside the model: a compiled blob on disk, or Python.
OUTSIDE = {"EPContext", "PyOp", "PythonOp", "ATen", "ExternalGraph"}


class Onnx:
    def __init__(self, b):
        self.b, self.ops, self.weights, self.meta, self.strings, self.err = b, {}, 0, {}, [], []
        opsets = {}
        for no, v in self.known(0, len(b), MODEL, "model"):
            if no == 7:
                self.graph(*v)
            elif no == 8:
                f = dict(fields(b, *v)); opsets[self.s(f.get(1))] = f.get(2)
            elif no == 14:
                f = dict(fields(b, *v)); self.meta[self.s(f.get(1))] = self.s(f.get(2))
            elif no in (2, 3, 4, 6):
                self.strings.append(self.s(v))
        self.opsets = opsets
        for d in opsets:
            if d not in DOMAINS and any(k[0] == d for k in self.ops):
                self.err.append(f"operators of an unknown maker: {d}")

    def known(self, p, end, allowed, what):
        for no, v in fields(self.b, p, end):
            if no not in allowed:
                raise ValueError(f"{what} holds field {no}, which does not belong there")
            yield no, v

    def s(self, v):
        return bytes(self.b[v[0]:v[1]]).decode("utf-8") if v else ""

    def graph(self, p, end):
        for no, v in self.known(p, end, GRAPH, "graph"):
            if no == 1:
                self.node(*v)
            elif no == 5:
                self.tensor(*v)
            elif no == 10:
                self.strings.append(self.s(v))

    def node(self, p, end):
        op = dom = ""
        for no, v in self.known(p, end, NODE, "node"):
            if no == 4:
                op = self.s(v)
            elif no == 7:
                dom = self.s(v)
            elif no == 6:
                self.strings.append(self.s(v))
            elif no == 5:
                for a, w in self.known(*v, ATTR, "attribute"):
                    if a in (4, 9):
                        self.strings.append(bytes(self.b[w[0]:w[1]]).decode("utf-8", "replace"))
                    elif a in (5, 10):
                        self.tensor(*w)
                    elif a in (6, 11):
                        self.graph(*w)
        self.ops[(dom, op)] = self.ops.get((dom, op), 0) + 1
        if dom not in DOMAINS or op in OUTSIDE:
            self.err.append(f"operator {dom or 'onnx'}::{op}")

    def tensor(self, p, end):
        dims, kind, raw, packed = [], None, None, 0
        for no, v in self.known(p, end, TENSOR, "weight"):
            if no == 1:
                if isinstance(v, tuple):
                    q = v[0]
                    while q < v[1]:
                        d, q = varint(self.b, q); dims.append(d)
                else:
                    dims.append(v)
            elif no == 2:
                kind = v
            elif no == 9:
                raw = v[1] - v[0]
            elif no == 14 and v:
                self.err.append("a weight kept in another file")
            elif no == 6:
                self.strings.append(bytes(self.b[v[0]:v[1]]).decode("utf-8", "replace"))
            elif no in (4, 5, 7, 10, 11):
                packed += (v[1] - v[0]) if isinstance(v, tuple) else 1
        n = 1
        for d in dims:
            n *= d
        if raw is not None:
            if kind not in BITS or raw != (n * BITS[kind] + 7) // 8:
                self.err.append(f"a weight of {raw} bytes where its shape {dims} (type {kind}) says otherwise")
            if packed:
                self.err.append("a weight given twice")
            self.weights += raw
        else:
            self.weights += packed


def tzf(b):
    """Settings, texts, tensors, word pieces; as tinyasr 0.1.0 reads it (model.rs, Tensors::parse)."""
    p = 0

    def take(n):
        nonlocal p
        if p + n > len(b):
            raise ValueError("ends early")
        p += n
        return bytes(b[p - n:p])

    u32 = lambda: int.from_bytes(take(4), "little")
    text = lambda: take(int.from_bytes(take(2), "little")).decode("utf-8")
    if take(4) not in (b"TZF3", b"TZF4", b"TZF5", b"TZF6", b"TZF7"):
        raise ValueError("not a TinyASR file")
    cfg = {}
    for _ in range(u32()):
        k = text(); cfg[k] = int.from_bytes(take(4), "little", signed=True)
    words = {}
    for _ in range(u32()):
        k = text(); words[k] = text()
    names = []
    for _ in range(u32()):
        names.append(text())
        integer = take(1)[0] == 1
        dims = [u32() for _ in range(take(1)[0])]
        n = 1
        for d in dims:
            n *= d
        if not integer:
            take(-p % 4); take(4 * n)
            continue
        bits, group, half = take(1)[0], u32(), take(1)[0]
        if bits not in (4, 8) or not group or not n:
            raise ValueError("a weight of an unknown kind")
        take(-p % 4)
        total = dims[0] * (-(-(n // dims[0]) // group) * group)
        take(total if bits == 8 else (total + 1) // 2)
        take(-p % 4)
        take(total // group * (2 if half == 1 else 4))
    pieces = [text() for _ in range(u32())]
    if p != len(b):
        raise ValueError(f"{len(b) - p} bytes after its end")
    return cfg, words, names, pieces


def tlid(b):
    """Which language is spoken: sizes, languages, weights; as tinyasr 0.1.0 reads it (lid/mod.rs, from_bytes)."""
    p = 0

    def take(n):
        nonlocal p
        if p + n > len(b):
            raise ValueError("ends early")
        p += n
        return bytes(b[p - n:p])

    u32 = lambda: int.from_bytes(take(4), "little")
    if take(4) != b"TLID" or u32() != 1:
        raise ValueError("not a tinylid file")
    mels, d, heads, layers, count = (u32() for _ in range(5))
    if not (0 < heads and 0 < d <= 8192 and d % heads == 0 and layers <= 64 and 0 < mels <= 1024 and 0 < count <= 4096):
        raise ValueError("strange sizes")
    wide = [u32() for _ in range(layers)]
    langs = [take(take(1)[0]).decode("ascii") for _ in range(count)]
    # A code, and after a NUL the codes of those close to it.
    if not all(re.fullmatch(r"[A-Za-z-]{2,12}(?:\0(?:[A-Za-z-]{2,12}(?:,[A-Za-z-]{2,12})*)?)?", l) for l in langs):
        raise ValueError("languages that are more than names")
    take(4 * mels * 201)
    vec = lambda n: (n, 1)
    shapes = [(d, mels * 3), vec(d), (d, d * 3), vec(d)]
    for f in wide:
        shapes += [vec(d), vec(d), (d, d), vec(d), (d, d), (d, d), vec(d), (d, d), vec(d), vec(d), vec(d), (f, d), vec(f), (d, f), vec(d)]
    shapes += [vec(d), vec(d), (1, d), vec(1), vec(d), vec(d), (count, d), vec(count)]
    for rows, cols in shapes:
        kind, n = take(1)[0], rows * cols
        if (u32(), u32()) != (rows, cols) or kind not in (0, 1):
            raise ValueError("a weight of an unknown kind or shape")
        if kind == 0:
            take(4 * n)
            continue
        group = u32()
        if not group or n % group or n % 2:
            raise ValueError("a weight in strange groups")
        take(n // group * 2 + n // 2)
    if p != len(b):
        raise ValueError(f"{len(b) - p} bytes after its end")
    return langs, len(shapes)


def u64(b, p):
    return int.from_bytes(b[p:p + 8], "little")


# Kinds of numbers in Marian's binary format: 8-bit text and the packed 8-bit weights, 32-bit floats.
MARIAN = {0x101, 0x404, 0x4101}


def marian(b):
    """Weights of a translator, with its settings as text; as marian's io::binary reads it."""
    if u64(b, 0) != 1:
        raise ValueError("not a Marian file")
    count = u64(b, 8)
    if not 0 < count < 5000:
        raise ValueError("a strange number of weights")
    heads = [[u64(b, 16 + 32 * i + 8 * k) for k in range(4)] for i in range(count)]
    p = 16 + 32 * count
    names, settings = [], ""
    for h in heads:
        names.append(bytes(b[p:p + h[0]]).rstrip(b"\0").decode("ascii")); p += h[0]
    sizes = []
    for h in heads:
        n = 1
        for i in range(h[2]):
            n *= int.from_bytes(b[p + 4 * i:p + 4 * i + 4], "little")
        sizes.append(n); p += 4 * h[2]
    p += 8 + u64(b, p)
    for (_, kind, _, size), name, n in zip(heads, names, sizes):
        if kind not in MARIAN:
            raise ValueError(f"weight {name} of an unknown kind {kind:#x}")
        need = n * (4 if kind == 0x404 else 1)
        if not need <= size <= need + 512:  # the scale after packed weights, and filling up to 256
            raise ValueError(f"weight {name} of {size} bytes where its shape says {need}")
        if name == "special:model.yml":
            settings = bytes(b[p:p + size]).rstrip(b"\0").decode("utf-8")
        p += size
    if p != len(b):
        raise ValueError(f"{len(b) - p} bytes after its end")
    if not settings or not all(re.fullmatch(r'(?:[a-z-]+: ?[\w". :+-]*(?:\[\])?|  - \d+)', r) for r in settings.strip().split("\n")):
        raise ValueError("settings that are more than names and values")
    return names, settings


def shortlist(b):
    """Which words can stand for which: two tables of numbers."""
    if u64(b, 0) != 0xF11A48D5013417F5:
        raise ValueError("not a word list")
    offsets, words = u64(b, 32), u64(b, 40)
    if 48 + 8 * offsets + 4 * words != len(b):
        raise ValueError("not as long as it says")
    at = [u64(b, 48 + 8 * i) for i in range(offsets)]
    if at != sorted(at) or at[-1] > words:
        raise ValueError("points outside itself")
    return offsets - 1


def pieces_of(b):
    """A SentencePiece vocabulary: word pieces and the settings it was made with."""
    out, notes = [], []
    for no, v in fields(b, 0, len(b)):
        if no == 1:
            out.append(next(bytes(b[w[0]:w[1]]).decode("utf-8") for k, w in fields(b, *v) if k == 1))
        elif no in (2, 3):
            notes += [bytes(b[w[0]:w[1]]) for _, w in fields(b, *v) if isinstance(w, tuple)]
        else:
            raise ValueError(f"holds field {no}, which does not belong there")
    return out, notes


FONT_TABLES = {b"BASE", b"GDEF", b"GPOS", b"GSUB", b"OS/2", b"STAT", b"cmap", b"gasp", b"glyf", b"head", b"hhea", b"hmtx", b"loca", b"maxp", b"name", b"post", b"prep", b"vhea", b"vmtx"}
# What every font without hints says: "fill the gaps of thin strokes". Any other program is refused.
NO_HINTS = b"\xb8\x01\xff\x85\xb0\x04\x8d"
FONT_PAGES = {"http://scripts.sil.org/OFL", "(c) 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'."}


def font(b):
    """A TrueType font: its tables, and the texts in it."""
    def be(i, n=2):
        if i + n > len(b):
            raise ValueError("ends early")
        return int.from_bytes(b[i:i + n], "big")
    if be(0, 4) != 0x10000:
        raise ValueError("is not a TrueType font")
    count, tables, end = be(4), {}, 12 + 16 * be(4)
    for i in range(12, end, 16):
        tables[bytes(b[i:i + 4])] = (be(i + 8, 4), be(i + 12, 4))
    if len(tables) != count or not tables.keys() <= FONT_TABLES or not {b"glyf", b"loca", b"name", b"cmap"} <= tables.keys():
        raise ValueError(f"tables that do not belong there: {sorted(tables.keys() ^ FONT_TABLES)}")
    for at, size in sorted(tables.values()):
        if not 0 <= at - end < 4 or any(b[end:at]):
            raise ValueError("something between its tables")
        end = at + size
    if not 0 <= len(b) - end < 4 or any(b[end:]):
        raise ValueError("its tables do not end where the file ends")
    at, size = tables.get(b"prep", (0, 0))
    if size and bytes(b[at:at + size]) != NO_HINTS:
        raise ValueError("holds a program for drawing its letters")
    at, texts = tables[b"name"][0], []
    for i in range(at + 6, at + 6 + 12 * be(at + 2), 12):
        start = at + be(at + 4) + be(i + 10)
        texts.append(bytes(b[start:start + be(i + 8)]).decode("utf-16-be" if be(i) != 1 else "latin-1"))
    return tables, texts


# ------------------------------------------------------------------ what no model should hold

SIGNS = {
    "a Windows program": rb"PE\x00\x00(?:\x4c\x01|\x64\x86|\x64\xaa)[\x01-\x20]\x00",
    "a Linux program": rb"\x7fELF[\x01\x02][\x01\x02]\x01[\x00-\x12]\x00{4}",
    "a Mac program": rb"(?:\xcf\xfa\xed\xfe(?:\x07|\x0c)\x00\x00\x01|\xca\xfe\xba\xbe\x00\x00\x00[\x01-\x08]\x01\x00\x00)",
    "a script": rb"(?i:<script|powershell|cmd\.exe|/bin/(?:ba|z)?sh\b|__import__|os\.system|subprocess\.|eval\(base64|curl -[a-z]|wget http)",
    "a web address": rb"(?i:https?://[a-z0-9])",
    "a pickle (Python objects)": rb"\x80[\x02-\x05]c(?:os|posix|nt|builtins|__builtin__|subprocess)\n",
}

# A vocabulary made from web pages knows the word PowerShell, as it knows Ritsumeikan and cathedral.
# As a word piece of its own (its length, a space, the word, its score) it is a word and no command.
WORD = b"\r\xe2\x96\x81PowerShell\x15"

# Two models name the page of their maker in a note called "url", written there by the script that
# exported them. It is text nobody opens. These two, letter for letter, and in that note only.
MAKERS = {"https://github.com/facebookresearch/omnilingual-asr", "https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3"}


def signs(name, b):
    if bytes(b[:2]) in (b"MZ", b"#!", b"PK") or bytes(b[:1]) == b"\x80":
        bad(name, "starts like a program, an archive or a pickle")
    for what, sign in SIGNS.items():
        for m in re.finditer(sign, b):
            # The bytes of the note follow it without a gap; that it ends here is seen in look().
            if what == "a web address" and any(b[m.start():m.start() + len(u)] == u.encode() for u in MAKERS):
                continue
            if what == "a script" and name.endswith(".spm") and b[m.start() - 4:m.end() + 1] == WORD:
                continue
            bad(name, f"holds {what} at byte {m.start()}: {bytes(b[max(0, m.start() - 10):m.end() + 50])!r}")
            break


def typed(name, pieces, web=False):
    """Characters that act instead of being shown. Control characters (Escape, Enter) belong in no word
    piece. Those that turn the direction of text are left from Arabic web pages in what the model
    learned from; the app takes them out (withoutActingChars), so they are only told. `web`: a vocabulary
    made from web pages with broken quotation marks (U+0080 to U+009F), taken out in the same way."""
    acting, turning = {}, {}
    for i, t in enumerate(pieces):
        for c in t:
            into = turning if web and "\x80" <= c <= "\x9f" else acting if unicodedata.category(c) in ("Cc", "Cs") else turning if c in "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\ufeff" else None
            if into is not None:
                into.setdefault(f"U+{ord(c):04X}", []).append(i)
    if acting:
        bad(name, f"word pieces with control characters: { {k: len(v) for k, v in acting.items()} }")
    if turning:
        print(f"   note: characters that are not to be seen, taken out by the app: {', '.join(turning)}")
    return len(pieces)


def look(name, b):
    signs(name, b)
    if name.endswith(".onnx"):
        m = Onnx(b)
        for e in sorted(set(m.err)):
            bad(name, e)
        for t in m.strings + list(m.meta) + [v for k, v in m.meta.items() if not (k == "url" and v in MAKERS)]:
            if re.search(r"://|\.\./|^/|^[A-Za-z]:\\", t):
                bad(name, f"a path or address in it: {t[:120]!r}")
        makers = {}
        for (d, _), n in m.ops.items():
            makers[d or "ai.onnx"] = makers.get(d or "ai.onnx", 0) + n
        print(f"   {m.weights / len(b):.2%} weights; {sum(m.ops.values())} steps of {len(m.ops)} kinds {makers}; notes: {', '.join(m.meta) or 'none'}")
    elif name.endswith(".tzf"):
        cfg, words, names, pieces = tzf(b)
        typed(name, pieces + list(words.values()))
        print(f"   {len(names)} weights, {len(cfg)} numbers, {len(words)} texts, {len(pieces)} word pieces; nothing after them")
    elif name.endswith("tokens.txt"):
        lines = bytes(b).decode("utf-8").split("\n")
        rows = [r.rstrip("\r").rsplit(maxsplit=1) for r in lines if r.strip()]
        if not all(r[-1].isdigit() for r in rows):
            bad(name, "a line without a number")
        words = [r[0] if len(r) == 2 else "" for r in rows]
        if name == "turbo-tokens.txt":
            # Whisper's pieces are bytes: every single byte is one, so Enter and Escape are too. The app
            # takes such characters out of what it writes (withoutActingChars); here only the longer ones count.
            # The last one is empty, and written "=".
            raw = [b"" if w == "=" else base64.b64decode(w, validate=True) for w in words]
            acting = [r for r in raw if len(r) > 1 and re.search(rb"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", r)]
            if acting:
                bad(name, f"{len(acting)} pieces with acting characters: {acting[:5]}")
            print(f"   {len(raw)} pieces (bytes)")
        else:
            print(f"   {typed(name, words)} word pieces")
    elif name == "tinylid.bin":
        langs, count = tlid(b)
        print(f"   {count} weights, {len(langs)} languages; nothing after them")
    elif name.endswith(".intgemm.alphas.bin"):
        names, settings = marian(b)
        print(f"   {len(names)} weights, {len(settings.splitlines())} settings; nothing after them")
    elif name.endswith(".s2t.bin"):
        print(f"   choices for {shortlist(b)} word pieces")
    elif name.endswith(".spm"):
        pieces, notes = pieces_of(b)
        print(f"   {typed(name, pieces, web=True)} word pieces")
    elif name.endswith(".ttf"):
        tables, texts = font(b)
        for t in texts:
            if not t.isprintable() or (re.search(r"[:/\\]", t) and t not in FONT_PAGES):
                bad(name, f"an unexpected text: {t[:80]!r}")
        print(f"   {len(tables)} tables that fill the file, {len(texts)} texts, no program for its letters")
    elif name == "unicode_indexer.bin":
        numbers = memoryview(bytes(b)).cast("i")
        if len(numbers) != 65536 or min(numbers) < -1 or max(numbers) > 65535:
            bad(name, "is not one small number for every character")
        print(f"   {sum(n >= 0 for n in numbers)} characters known")
    elif name == "voice.bin":
        shape = [u64(b, 8 * i) for i in range(6)]
        if max(shape) > 4096 or len(b) != 48 + 4 * (shape[0] * shape[1] * shape[2] + shape[3] * shape[4] * shape[5]):
            bad(name, "not as long as its shape says")
        print(f"   {shape[0]} voices")
    elif name == "tts.json":
        def plain(v):
            return all(map(plain, v.values())) if isinstance(v, dict) else all(map(plain, v)) if isinstance(v, list) \
                else v is None or isinstance(v, (int, float)) or re.fullmatch(r"[\w. +-]{0,80}", v)
        if not plain(json.loads(bytes(b))):
            bad(name, "holds more than names and numbers")
    else:
        bad(name, "a kind of file this check does not know")


def check(path, name, sha):
    with open(path, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as b:
        if hashlib.sha256(b).hexdigest() != sha:
            return bad(name, "is not the file the app expects (sha256)")
        try:
            if name.endswith(".gz"):
                d = zlib.decompressobj(31)
                inner = d.decompress(b, 400 << 20)
                if not d.eof or d.unused_data:
                    bad(name, "is more than one packed file, or far too large unpacked")
                look(name[:-3], inner)
            else:
                look(name, b)
        except (ValueError, IndexError, UnicodeDecodeError, zlib.error) as e:
            bad(name, f"not a proper file of its kind: {e}")


def self_test():
    """Small files made here, one sound and the others each wrong in one way."""
    def msg(*parts):
        out = b""
        for no, v in parts:
            v = v if isinstance(v, int) else v.encode() if isinstance(v, str) else v
            num = lambda n: bytes([n & 127 | 128]) + num(n >> 7) if n > 127 else bytes([n])
            out += num(no << 3) + num(v) if isinstance(v, int) else num(no << 3 | 2) + num(len(v)) + v
        return out
    weight = lambda raw=bytes(8), *more: msg((1, 2), (2, 1), (8, "w"), (9, raw), *more)
    node = lambda op="Add", *more: msg((1, "a"), (2, "b"), (4, op), *more)
    onnx = lambda w=None, n=None, *more: msg((1, 8), (2, "test"), (7, msg((1, n or node()), (5, w or weight()))), (8, msg((1, ""), (2, 17))), *more)
    pack = lambda b: (lambda c: c.compress(b) + c.flush())(zlib.compressobj(9, zlib.DEFLATED, 31))
    word = lambda t: len(t.encode()).to_bytes(2, "little") + t.encode()
    n4 = lambda n: n.to_bytes(4, "little")
    small = lambda piece: b"TZF6" + n4(1) + word("d") + n4(4) + n4(1) + word("lang.0") + word("id") + n4(0) + n4(1) + word(piece)
    windows = b"PE\0\0\x64\x86\x06\0" + bytes(40)
    maker = sorted(MAKERS)[0]
    n8 = lambda *n: b"".join(x.to_bytes(8, "little") for x in n)

    def mar(settings=b"type: transformer\ndim-vocabs:\n  - 32000\n", kind=0x404):
        names = [b"special:model.yml\0", b"w\0"]
        return n8(1, 2, len(names[0]), 0x101, 1, len(settings), len(names[1]), kind, 2, 24) + b"".join(names) + n4(len(settings)) + n4(2) + n4(3) + n8(5) + bytes(5) + settings + bytes(24)

    def ttf(text="http://scripts.sil.org/OFL", **more):
        text = text.encode("utf-16-be")
        name = b"".join(n.to_bytes(2, "big") for n in (0, 1, 18, 3, 1, 1033, 14, len(text), 0)) + text
        tables = {"cmap": b"\0\0", "glyf": bytes(5), "loca": bytes(4), "name": name, "prep": NO_HINTS, **more}
        head, body = b"\0\1\0\0" + len(tables).to_bytes(2, "big") + bytes(6), b""
        for tag, t in tables.items():
            body += bytes(-len(body) % 4)
            head += tag.encode() + bytes(4) + (12 + 16 * len(tables) + len(body)).to_bytes(4, "big") + len(t).to_bytes(4, "big")
            body += t
        return head + body

    def lid(lang="id\0ms", rows=2):
        w = lambda r, c: b"\0" + n4(r) + n4(c) + bytes(4 * r * c)
        d = 2
        shapes = [(d, 3), (d, 1), (d, 3 * d), (d, 1), (d, 1), (d, 1), (1, d), (1, 1), (d, 1), (d, 1), (1, rows), (1, 1)]
        return b"TLID" + b"".join(map(n4, (1, 1, d, 1, 0, 1))) + bytes([len(lang)]) + lang.encode() + bytes(4 * 201) + b"".join(w(*s) for s in shapes)

    lex = lambda last: n8(0xF11A48D5013417F5, 1, 50, 50, 2, 3) + n8(0, last) + bytes(12)
    cases = [  # (sound?, name, content)
        (True, "m.onnx", onnx()), (True, "m.onnx.gz", pack(onnx())), (True, "m.tzf.gz", pack(small("ya"))),
        (True, "tokens.txt", "ya 0\n\u202etidak 1\n".encode()),
        (False, "m.onnx", onnx() + b"extra"), (False, "m.onnx", onnx()[:-3]),
        (False, "m.onnx", onnx(weight(bytes(12)))),
        (False, "m.onnx", onnx(msg((1, 2), (2, 1), (8, "w"), (13, msg((1, "location"), (2, "../../x"))), (14, 1)))),
        (False, "m.onnx", onnx(None, node("Run", (7, "my.own.maker")))), (False, "m.onnx", onnx(None, node("EPContext", (7, "com.microsoft")))),
        (False, "m.onnx", onnx(None, None, (25, msg((1, "f"))))),
        (True, "m.onnx", onnx(None, None, (14, msg((1, "url"), (2, maker))))),
        (False, "m.onnx", onnx(None, None, (14, msg((1, "comment"), (2, "https://example.com/x"))))),
        (False, "m.onnx", onnx(None, None, (14, msg((1, "url"), (2, "https://example.com/x"))))),
        (False, "m.onnx", onnx(None, None, (14, msg((1, "url"), (2, maker + "/x"))))),
        (False, "m.onnx", onnx(None, None, (14, msg((1, "comment"), (2, maker))))),
        (False, "m.onnx", onnx(None, node("Add", (6, maker)))),
        (True, "turbo-tokens.txt", b"SGFp 0\nGw== 1\n= 2\n"), (False, "turbo-tokens.txt", b"SGFpGw== 0\n"),
        (False, "turbo-tokens.txt", b"SGFp 0\n=x 1\n"),
        (False, "m.onnx", onnx(msg((1, 14), (2, 1), (8, "w"), (9, windows + bytes(8))))),
        (False, "m.onnx.gz", pack(onnx()) + pack(b"second")), (False, "m.tzf.gz", pack(small("ya") + b"x")),
        (False, "m.tzf.gz", pack(small("\x1b[201~"))), (False, "tokens.txt", b"ya 0\n\x1b 1\n"),
        (False, "m.bin", b"\x80\x04cos\nsystem\n"), (False, "m.pt", b"PK\3\4"),
        (True, "m.intgemm.alphas.bin", mar()), (False, "m.intgemm.alphas.bin", mar() + b"more"),
        (False, "m.intgemm.alphas.bin", mar(b"type: transformer\nrun: $(sh -c x)\n")), (False, "m.intgemm.alphas.bin", mar(kind=0x999)),
        (True, "tinylid.bin.gz", pack(lid())), (False, "tinylid.bin", lid() + b"more"), (False, "tinylid.bin", lid()[:-1]),
        (False, "tinylid.bin", lid("$(x)")), (False, "tinylid.bin", lid(rows=3)),
        (True, "l.s2t.bin", lex(2)), (False, "l.s2t.bin", lex(2) + b"x"), (False, "l.s2t.bin", lex(9)),
        (True, "v.spm", msg((1, msg((1, "ya\x92"))))), (False, "v.spm", msg((1, msg((1, "\x1b[201~"))))), (False, "v.spm", msg((1, msg((1, "ya"))), (9, "x"))),
        (True, "v.spm", b"\n\x14\n" + WORD + bytes(4)), (False, "v.spm", msg((1, msg((1, "\u2581PowerShell -enc"))))),
        (False, "m.bin", b"\n\x14\n" + WORD + bytes(4)),
        (True, "f.ttf", ttf()), (False, "f.ttf", ttf() + b"more"), (False, "f.ttf", ttf(prep=b"\xb8\x01\xff\x85\xb0\x04\x8d\x2b")), (False, "f.ttf", ttf(fpgm=b"\x2c")),
        (False, "f.ttf", ttf("https://example.com")), (False, "f.ttf", ttf()[:-9]), (False, "f.ttf", b"OTTO" + ttf()[4:]),
        (True, "unicode_indexer.bin", bytes(4 * 65536)), (False, "unicode_indexer.bin", bytes(4 * 65537)),
        (True, "voice.bin", b"".join(n.to_bytes(8, "little") for n in (1, 1, 2, 1, 1, 1)) + bytes(12)), (False, "voice.bin", b"".join(n.to_bytes(8, "little") for n in (1, 1, 2, 1, 1, 1)) + bytes(16)),
        (True, "tts.json", b'{"a": [1, "v1.7.3"]}'), (False, "tts.json", b'{"a": "/bin/x"}'),
    ]
    import tempfile
    wrong = 0
    with tempfile.TemporaryDirectory() as d:
        for n, (sound, name, content) in enumerate(cases):
            path = os.path.join(d, name)
            with open(path, "wb") as f:
                f.write(content)
            problems.clear()
            check(path, name, hashlib.sha256(content).hexdigest())
            if sound == bool(problems):
                wrong += 1
                print(f"   >>> case {n} ({name}) was judged wrongly")
        problems.clear()
        check(path, name, "0" * 64)
        wrong += not problems
    print(f"\n{len(cases) + 1} made-up files, {wrong} judged wrongly")
    sys.exit(1 if wrong else 0)


def main():
    args = sys.argv[1:]
    if "--self-test" in args:
        return self_test()
    if "--list" in args:
        return print("\n".join(wanted()))
    only = args[args.index("--only") + 1] if "--only" in args else ""
    folder = args[0]
    os.makedirs(folder, exist_ok=True)
    seen = 0
    for asset, (name, url, sha, backup) in wanted().items():
        if only not in asset:
            continue
        path = os.path.join(folder, asset)
        print(f"{asset}")
        if not os.path.exists(path):
            if "--fetch" in args or "--backup" in args:
                fetch(backup if "--backup" in args else url, path)
            else:
                bad(name, "is not there")
                continue
        check(path, name, sha)
        seen += 1
    print(f"\n{seen} files looked at, {len(problems)} problems")
    for p in problems:
        print(" -", p)
    sys.exit(1 if problems or not seen else 0)


main()
