#!/usr/bin/env node
/**
 * A film that plays in another program, followed only by listening (src/utils/filmClock.ts), its lines
 * (filmPlan.ts) and the voice that says each of them at its moment (filmVoice.ts). Pause, jump,
 * advertisement and another speed included. Node strips the types itself. Run: node scripts/test-film.mjs
 */
import assert from 'node:assert/strict';
import { FilmClock } from '../src/utils/filmClock.ts';
import { FilmVoice } from '../src/utils/filmVoice.ts';
import { exactly, filmLines, fine, pageOf, phrases, spread } from '../src/utils/filmPlan.ts';
import { pieces, together, width } from '../src/utils/script.ts';

let seed = 11;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

// A made-up lecture of ten minutes: sentences from a few hundred words, so that some of them come back.
const some = 'the a we you it this that is was can will make take water stone river house garden light paper number small large first last every other under over before after while people never often slowly quickly always kitchen window table bread letter music morning evening winter summer bridge road machine engine wheel answer question story reason'.split(' ');
const english = [];
for (let t = 1; t < 600;) {
  const long = 5 + Math.floor(rnd() * 14);
  for (let i = 0; i < long; i++) {
    const w = some[Math.floor(rnd() * some.length)];
    english.push({ t, w: i === long - 1 ? `${w}.` : i === 0 ? w[0].toUpperCase() + w.slice(1) : w });
    t += 0.16 + w.length * 0.045;
  }
  t += 0.2 + rnd() * 0.5;
}
const englishLines = filmLines(english);

/** The speakers (src-tauri/src/dub.rs): one after the other; what is told to stop, stops. */
function speakers(now) {
  const all = [];
  const sounding = () => all.find((x) => x.at <= now() && x.end > now());
  return {
    all,
    play: (x, ms) => { const at = Math.max(now() + ms / 1000, all.at(-1)?.end ?? 0); all.push({ ...x, at, end: at + x.long }); },
    /** `cut`: so long after it began. */
    forget: () => { const x = sounding(); if (x) { x.cut = now() - x.at; x.end = now(); } while (all.at(-1)?.at > now()) all.pop(); },
    finish: async () => { while (all.at(-1)?.at > now()) all.pop(); return Math.max(0, (sounding()?.end ?? 0) - now()); },
  };
}

/** Plays it as [seconds, from where, speed] and listens like the small model: late, in pieces, with mistakes. */
async function play(parts, { words, lines, lang, glue } = { words: english, lines: englishLines, lang: 'en', glue: ' ' }) {
  const clock = new FilmClock(words, true, lang);
  const made = new Map(), out = [], shown = [], ears = speakers(() => now), heard = ears.all;
  const voice = new FilmVoice(lines, (i) => 'x'.repeat(Math.round(lines[i].said.length * 1.15)), {
    make: async (id, text, speed) => { made.set(id, text.length / (14.5 * speed)); return made.get(id); },
    play: (id, ms) => ears.play({ film: film + (ms / 1000) * rate, long: made.get(id) }, ms),
    forget: ears.forget,
    finish: ears.finish,
  });
  let now = 50, film = 0, rate = 1, queue = [], open = [];
  for (const [sec, from, speed] of parts) {
    if (from !== null && from >= 0) film = from;
    rate = speed;
    const other = from === -1, t0 = now, off = [];
    let known = null, next = now + 0.3;
    if (rate) clock.sound(now, true);
    while (now < t0 + sec) {
      now += 0.05;
      const before = film;
      if (!other) film += 0.05 * rate;
      if (!rate && now - t0 > 0.2) clock.sound(now, false, now - t0);
      const said = other ? (rnd() < 0.13 ? [{ w: `advert${Math.floor(rnd() * 900)}` }] : []) : words.filter((x) => x.t >= before && x.t < film);
      for (const x of said) queue.push({ due: Math.max(queue[queue.length - 1]?.due ?? 0, now + (lang === 'ja' ? 0.95 : 0.55) + rnd() * 0.4), w: rnd() < 0.08 ? (glue ? `wrong${Math.floor(rnd() * 99)}` : '違') : x.w });
      if (now >= next) {
        next = now + 0.1;
        const ready = queue.filter((q) => q.due <= now);
        queue = queue.filter((q) => q.due > now);
        if (ready.length) {
          const most = glue ? 14 : 34;
          open.push(...ready.map((q) => q.w));
          const stop = open.length > most || /[.。]$/.test(open[open.length - 1]);
          clock.hear(now, stop ? [open.join(glue)] : [], stop ? '' : open.join(glue));
          if (stop) open = [];
        }
      }
      clock.check(now);
      const at = clock.at(now);
      voice.tick(now, at, clock.rate, clock.paused);
      for (let i = 0; i < 4; i++) await null;
      const saying = at === null ? null : voice.at(at);
      if (saying && saying.part <= 1) shown.push(saying.line);
      if (at !== null && rate && !other && Math.abs(at - film) < 3) { known ??= now - t0; off.push(Math.abs(at - film)); }
    }
    off.sort((a, b) => a - b);
    out.push({ known, half: off[off.length >> 1], most: off[Math.floor(off.length * 0.9)], share: off.length / (sec / 0.05), clock, film, t0, now, state: { at: clock.at(now), paused: clock.paused, rate: clock.rate } });
  }
  return { out, heard, voice, shown };
}

{
  const { out: [first, still, again, jump, ad, back], heard, voice, shown } = await play([[40, 30, 1], [8, null, 0], [20, null, 1], [30, 300, 1], [15, -1, 1], [30, null, 1]]);
  assert.ok(first.known < 7, `found after ${first.known}s`);
  assert.ok(first.half < 0.35 && first.most < 0.6, `off by ${first.half} and ${first.most}`);
  assert.ok(still.state.paused && Math.abs(still.state.at - still.film) < 0.6, 'a pause is noticed, and where');
  assert.ok(again.share > 0.95 && again.most < 0.6, `and it goes on from there at once (${again.share} ${again.most})`);
  assert.ok(jump.share > 0.65 && jump.most < 0.6, `a jump is followed (${jump.share})`);
  assert.equal(ad.state.at, null, 'an advertisement is not the film');
  assert.ok(back.known < 8 && back.most < 0.6, 'after it the film is found again');
  // The old voice ends after a jump and in an advertisement: there it says its last sentence to the end.
  const cutAt = heard.find((h) => h.cut !== undefined)?.end ?? NaN;
  const before = cutAt - jump.t0, into = Math.max(...heard.filter((h) => h.at < ad.now).map((h) => h.end)) - ad.t0;
  assert.ok(before < 9 && into < 17, `the voice ends ${before} s after a jump and ${into} s into an advertisement`);
  const cut = heard.filter((h) => h.cut !== undefined);
  assert.ok(cut.every((h) => h.end > jump.t0 && h.end < jump.now) && cut.length <= 1, 'only a jump breaks off a sentence');
  console.log(`the old voice ends ${before.toFixed(1)}s after a jump, ${into.toFixed(1)}s into an advertisement`);
  const late = voice.late.slice().sort((a, b) => a - b);
  assert.ok(heard.length > 20, `${heard.length} lines said`);
  assert.ok(late[Math.floor(late.length * 0.9)] < 1, `the voice begins ${late[Math.floor(late.length * 0.9)]}s late`);
  // One that was about to begin when the film jumped is neither heard nor shown.
  assert.ok(new Set(shown).size >= heard.length - 2, 'every line that is said can be read meanwhile');
  for (let i = 1; i < heard.length; i++) assert.ok(heard[i].at - heard[i - 1].at > heard[i - 1].long - 0.5 || heard[i].film < heard[i - 1].film, 'one after the other');
  // Really in the film where the same is said there.
  const near = heard.map((h) => Math.min(...englishLines.map((l) => Math.abs(l.t - h.film)))).sort((a, b) => a - b);
  assert.ok(near[Math.floor(near.length * 0.8)] < 0.9, `${near[Math.floor(near.length * 0.8)]}s beside a line`);
}
{
  const { out: [faster] } = await play([[60, 100, 1.5]]);
  assert.equal(faster.state.rate, 1.5, 'one and a half times as fast');
  assert.ok(Math.abs(faster.state.at - faster.film) < 0.6);
}
{
  // The place is not known for a while (from, to), and then it is again, `beside` where it was thought to be.
  // `slower`: the other voice is at a sentence that takes so much longer.
  const lose = async (from, to, beside = 0, slower = 0) => {
    const made = new Map(), ears = speakers(() => now);
    let now = 0;
    if (slower) ears.play({ line: -1, long: slower }, 0);
    const voice = new FilmVoice(englishLines, (i) => String(i).padEnd(englishLines[i].said.length, 'x'), {
      make: async (id, text, speed) => { made.set(id, { line: parseInt(text), long: text.length / (14.5 * speed) }); return made.get(id).long; },
      play: (id, ms) => ears.play(made.get(id), Math.round(ms)),
      forget: ears.forget,
      finish: ears.finish,
    });
    for (let i = 0; i < 1200; i++) {
      now = i / 20;
      voice.tick(now, now < from ? 30 + now : now < to ? null : 30 + now + beside, 1, false);
      for (let k = 0; k < 4; k++) await null;
    }
    return ears.all.filter((x) => x.line >= 0);
  };
  const each = (said) => said.every((s, i) => !i || s.line === said[i - 1].line + 1), whole = (said) => !said.some((s) => s.cut !== undefined);
  const lines = (said) => said.map((s) => s.line), inTime = (said, from, beside) => said.filter((s) => s.at > from + 3).every((s) => Math.abs(englishLines[s.line].t - (30 + s.at + beside)) < 2.6);
  const usual = await lose(99, 99);
  assert.ok(usual.length > 8 && each(usual) && whole(usual));
  assert.deepEqual(await lose(20, 23), usual, 'lost for 3 s: as if nothing had been');
  // Found again beside it, or corrected without having been lost: nobody is broken off, no line comes twice or is missing.
  for (const [to, beside] of [[23, -0.3], [23, 0.3], [23, 0.9], [23, -0.9], [20, 1.6], [20, -1.6], [21.7, 2], [22.4, -2.2], [20, 1.4]]) {
    const a = await lose(20, to, beside);
    assert.ok(whole(a) && each(a), `${beside} s beside it: ${lines(a)}`);
    assert.ok(inTime(a, to, beside), `and in time again (${beside} s)`);
  }
  // Farther ahead some lines are over; farther back they come once more. Whole all the same.
  for (const beside of [3.6, 5.5, -3.6, -5.5]) for (const to of [20, 20.9, 22.1, 24]) {
    const a = await lose(20, to, beside);
    assert.ok(whole(a) && inTime(a, to, beside), `${beside} s beside it, known again after ${to - 20} s`);
  }
  assert.ok(!whole(await lose(20, 20, 60)), 'somewhere else: that sentence is for nothing');
  const long = await lose(20, 34);
  assert.ok(whole(long) && !long.some((s) => s.at > 24.4 && s.at < 34) && long.some((s) => s.at > 34), 'lost for longer: nothing new is begun until the place is known');
  const slow = await lose(99, 99, 0, 3);
  assert.ok(slow[0].at >= 3 && each(slow), 'the slower voice ends its sentence first');
}
{
  // Paused, while other sound goes on: no silence to hear it by.
  const clock = new FilmClock(english);
  const some = english.filter((w) => w.t > 20 && w.t < 32);
  some.forEach((w, i) => clock.hear(w.t + 80.8, i % 9 === 8 ? [some.slice(i - 8, i + 1).map((x) => x.w).join(' ')] : [], i % 9 === 8 ? '' : some.slice(i - (i % 9), i + 1).map((x) => x.w).join(' ')));
  clock.check(113);
  assert.ok(clock.at(113) !== null);
  clock.check(125);
  assert.equal(clock.at(125), null, 'nothing heard where a lot is said');
}

// Without spaces, letter by letter: a made-up Japanese one, whose captions have several letters at once
// and no full stops.
{
  const some = '私 今日 電車 町 山 川 新しい 古い 本 机 朝 夜 料理 水 光 道 橋 音 声 歌 友達 先生 学生 時間 仕事 写真 部屋 窓 花 木 空 雨 風 海 駅 店 値段 地図 言葉 問題'.split(' ');
  const join = 'は が を に で と の も'.split(' '), ends = 'です ます でした ました ません'.split(' ');
  const caption = [], stops = [];
  for (let t = 1; t < 600;) {
    const long = 3 + Math.floor(rnd() * 5);
    for (let i = 0; i < long; i++) {
      const w = some[Math.floor(rnd() * some.length)] + (i === long - 1 ? ends[Math.floor(rnd() * ends.length)] : join[Math.floor(rnd() * join.length)]);
      caption.push({ t, w });
      t += w.length * 0.13;
    }
    stops.push(t);
    t += 0.35 + rnd() * 0.5;
  }
  const words = fine(caption), lines = filmLines(words);
  assert.equal(words.map((x) => x.w).join(''), caption.map((x) => x.w).join(''), 'nothing is left out');
  assert.equal(lines.map((l) => l.said).join(''), caption.map((x) => x.w).join(''));
  assert.ok(lines.every((l) => l.said.length <= 52), 'no endless lines');
  const good = lines.filter((l) => stops.some((s) => Math.abs(s - l.end) < 0.4)).length / lines.length;
  assert.ok(good > 0.9, `${good} of the lines end where a sentence does`);
  const { out: [first, still, again, jump], heard } = await play([[40, 30, 1], [8, null, 0], [20, null, 1], [30, 300, 1]], { words, lines, lang: 'ja', glue: '' });
  assert.ok(first.known < 8 && first.half < 0.35 && first.most < 0.6, `found after ${first.known}s, off by ${first.half} and ${first.most}`);
  assert.ok(still.state.paused && Math.abs(still.state.at - still.film) < 0.6, 'a pause is noticed');
  assert.ok(again.share > 0.9 && jump.share > 0.6 && jump.most < 0.7, `and a jump (${again.share} ${jump.share} ${jump.most})`);
  assert.ok(heard.length > 12, `${heard.length} lines said`);
  // Another film: never taken for this one.
  const { out: [none] } = await play([[60, -1, 1]], { words, lines, lang: 'ja', glue: '' });
  assert.equal(none.state.at, null);
}
// Korean: with spaces, but everybody puts them elsewhere, so it is looked up letter by letter, too.
{
  const some = '오늘 사람 시간 학교 친구 음악 영화 바다 하늘 나무 아침 저녁 도시 마을 가족 이야기 생각 마음 사진 여행 기차 요리 커피 겨울 여름 언어 질문 대답 선생님 회사'.split(' ');
  const join = '은 는 이 가 을 를 에 에서 도 와'.split(' '), ends = '했습니다. 있어요. 합니다. 좋아요. 됩니다.'.split(' ');
  const caption = [];
  for (let t = 1; t < 600; t += 0.4 + rnd() * 0.4) {
    const long = 3 + Math.floor(rnd() * 5);
    for (let i = 0; i < long; i++) {
      const w = i === long - 1 ? ends[Math.floor(rnd() * ends.length)] : some[Math.floor(rnd() * some.length)] + join[Math.floor(rnd() * join.length)];
      caption.push({ t, w });
      t += w.length * 0.16;
    }
  }
  const words = fine(caption), lines = filmLines(words);
  assert.equal(lines.map((l) => l.said).join(' '), caption.map((x) => x.w).join(' '), 'nothing is left out');
  const { out: [first, still, again, jump, ad] } = await play([[40, 30, 1], [8, null, 0], [20, null, 1], [30, 300, 1], [15, -1, 1]], { words, lines, lang: 'ko' });
  assert.ok(first.known < 8 && first.half < 0.5 && first.most < 0.8, `found after ${first.known}s, off by ${first.half} and ${first.most}`);
  assert.ok(still.state.paused && Math.abs(still.state.at - still.film) < 0.8, 'a pause is noticed');
  assert.ok(again.share > 0.9 && jump.share > 0.6 && jump.most < 0.8, `and a jump (${again.share} ${jump.share} ${jump.most})`);
  assert.equal(ad.state.at, null, 'something else is not the film');
  console.log(`korean: found after ${first.known.toFixed(1)}s, off by ${first.half.toFixed(2)}, after a jump ${jump.known.toFixed(1)}s`);
}
{
  assert.deepEqual(pieces('私は「本」を買った。'), ['私', 'は', '「本」', 'を', '買', 'っ', 'た。']);
  assert.deepEqual(pieces('Hello there, 2025年です。'), ['Hello', 'there,', '2025', '年', 'で', 'す。']);
  for (const text of ['Hello there, my friend.', '私は「本」を買った。それはiPhoneです。', '안녕하세요 여러분, 반갑습니다.', 'مرحبا بكم في هذا الدرس.', '我们今天学习新的内容，好吗？']) assert.equal(together(pieces(text)), text, 'taken apart and put together');
  const long = '今日は新しいアプリケーションについて説明します、最初に設定を開いてから言語を選びます。そのあとで動画を再生してください。';
  const pages = phrases(long, 40);
  assert.equal(pages.join(''), long);
  assert.ok(pages.every((p) => width(p) <= 40), pages.join(' | '));
  assert.ok(!pages.some((p, i) => i && /[\u30a0-\u30ff]$/.test(pages[i - 1]) && /^[\u30a0-\u30ff]/.test(p)), `no foreign word is cut: ${pages.join(' | ')}`);
}

// Lines.
{
  const w = (text, t = 0, each = 0.3) => text.split(' ').map((x, i) => ({ t: t + i * each, w: x }));
  assert.deepEqual(filmLines(w('This is Dr. Smith from the lab. He works here.')).map((l) => l.said), ['This is Dr. Smith from the lab.', 'He works here.']);
  assert.deepEqual(filmLines(w('Yes. That is what I wanted to say.')).map((l) => l.said), ['Yes. That is what I wanted to say.']);
  assert.deepEqual(filmLines([...w('no full stop at all'), ...w('but a long silence', 8)]).map((l) => l.said), ['no full stop at all', 'but a long silence']);
  const long = filmLines(w('one two three four five six seven, eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo.'));
  assert.equal(long[0].said, 'one two three four five six seven,');
  assert.ok(long.every((l) => l.said.split(' ').length <= 20));
  assert.ok(englishLines.every((l, i) => l.end > l.t && (!i || l.t >= englishLines[i - 1].t)), 'in order');
  assert.equal(englishLines.map((l) => l.said).join(' '), english.map((x) => x.w).join(' '), 'nothing is left out');
}
{
  const cues = [[1000, 2000, '[music]'], [3000, 2000, '>> We begin here'], [5000, 1500, '. And go on (laughs) there.']];
  assert.deepEqual(spread(cues).map((x) => x.w), ['We', 'begin', 'here.', 'And', 'go', 'on', 'there.']);
  const [l] = exactly(filmLines(spread(cues)), [{ t: 3.6, w: 'we' }, { t: 3.9, w: 'begin' }, { t: 4.2, w: 'here' }]);
  assert.equal(l.t, 3.6, 'the moment it is really said');
}
{
  const text = 'Aplikasi ini menyimpan semua data di satu tempat, dan karena itu setiap orang bisa menemukannya lagi kapan saja ia mau.';
  const pages = phrases(text, 56);
  assert.deepEqual(pages, ['Aplikasi ini menyimpan semua data di satu tempat,', 'dan karena itu setiap orang bisa', 'menemukannya lagi kapan saja ia mau.']);
  assert.deepEqual([...new Set(Array.from({ length: 100 }, (_, i) => pageOf(text, i / 100, 56)))], pages, 'one after the other');
  for (const l of englishLines) {
    const all = phrases(l.said, 40);
    assert.equal(all.join(' '), l.said);
    assert.ok(all.every((p) => p.length <= 40));
  }
  assert.equal(pageOf('pendek', 0.9, 56), 'pendek');
  assert.equal(pageOf('', 0.9, 56), '');
}
console.log('film: ok');
