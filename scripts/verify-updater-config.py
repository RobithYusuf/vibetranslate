#!/usr/bin/env python3
"""Fail a release if a built binary is missing an updater endpoint or the public key.

Why this exists: the updater config is the one part of the app that, if it silently goes
missing or wrong, strands every installed user forever — they simply stop being offered
updates, with no error anywhere. Nothing in the build would have told us.

Why it is not a grep: on x86_64, LLVM lowers a known-length String allocation into a series
of 8-byte immediate stores, so a 46-byte URL never appears as one contiguous run of bytes in
the executable even though it is completely present. A plain `grep -aF` therefore rejects
every correct Intel build. This checks for the contiguous form first, then for the ordered
nearby 8-byte chunks that immediate materialization produces, then for any tiling of the
string from nearby verbatim pieces (1.0.69's three endpoints were lowered differently from
1.0.68's two, and the 8-byte check alone rejected a correct Intel build).

    python3 scripts/verify-updater-config.py <built-binary> <tauri.conf.json>
"""
import json
import pathlib
import sys

# How far apart consecutive 8-byte chunks may sit and still count as one materialized
# string. The stores are emitted back to back, so this is generous.
MAX_CHUNK_GAP = 128
# How far apart the pieces of one string may sit for the tiling check below.
TILE_GAP = 4096


def occurrences(blob: bytes, part: bytes) -> list:
    found, start = [], 0
    while True:
        at = blob.find(part, start)
        if at < 0:
            return found
        found.append(at)
        start = at + 1


def materialization(blob: bytes, value: str):
    """Return how `value` is represented in the binary, or None if it is absent."""
    needle = value.encode("utf-8")
    if needle in blob:
        return "contiguous"

    parts = [needle[i:i + 8] for i in range(0, len(needle), 8)]
    hits = [occurrences(blob, part) for part in parts]
    aligned = all(hits)

    # The stores may run forwards or backwards through the buffer depending on codegen.
    for direction in (-1, 1) if aligned else ():
        for first in hits[0]:
            previous = first
            for candidates in hits[1:]:
                nearby = [at for at in candidates if 0 < direction * (at - previous) <= MAX_CHUNK_GAP]
                if not nearby:
                    break
                previous = min(nearby, key=lambda at: abs(at - previous))
            else:
                return "ordered nearby immediate chunks"

    # Other lowerings do not cut at multiples of 8 from the start: 16-byte SSE loads from
    # .rodata constants, stores that begin at an odd offset, an overlapping final store, or
    # a short head/tail written with 4/2/1-byte immediates. Accept the string when it can be
    # tiled, left to right, by pieces of itself that occur verbatim in the binary, where
    # every piece is at least 8 bytes long except the first and the last, AND each piece
    # sits within TILE_GAP bytes of the one before it (one string's pieces are emitted
    # together). The proximity rule is what keeps this honest: without it, a dropped
    # endpoint could be "assembled" from the CSP text (which also names vibetranslate.web.id)
    # plus the tail of another URL elsewhere in the binary.
    n = len(needle)
    seen = set()
    stack = [(0, None)]
    while stack:
        i, prev = stack.pop()
        if i == n:
            return "tiled from nearby verbatim pieces (constant-pool or unaligned stores)"
        if (i, prev) in seen:
            continue
        seen.add((i, prev))
        j = i
        while j < n and needle[i:j + 1] in blob:
            j += 1
        for end in range(j, i, -1):
            if not (end - i >= 8 or i == 0 or end == n):
                continue
            for at in occurrences(blob, needle[i:end])[:64]:
                if prev is None or abs(at - prev) <= TILE_GAP:
                    stack.append((end, at))
    return None


def diagnose(blob: bytes, value: str) -> str:
    needle = value.encode("utf-8")
    lines = []
    for size in (8, 16):
        for i in range(0, len(needle) - size + 1, 4):
            part = needle[i:i + size]
            lines.append(f"    {size}B @{i:3} {part!r}: {occurrences(blob, part)[:4]}")
    return "\n".join(lines)


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2

    binary_path, config_path = map(pathlib.Path, sys.argv[1:])
    blob = binary_path.read_bytes()
    updater = json.loads(config_path.read_text())["plugins"]["updater"]

    if not updater.get("endpoints") or not updater.get("pubkey"):
        print("updater endpoints/pubkey must not be empty", file=sys.stderr)
        return 1

    expected = [("endpoint", value) for value in updater["endpoints"]]
    expected.append(("public key", updater["pubkey"]))

    failed = False
    for label, value in expected:
        mode = materialization(blob, value)
        if mode is None:
            print(f"MISSING updater {label} in {binary_path}: {value}", file=sys.stderr)
            print(diagnose(blob, value), file=sys.stderr)
            failed = True
        else:
            print(f"verified updater {label} ({mode}): {value}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
