// Runs in a page nobody sees (film_text.rs): the page of a YouTube video, only to read its captions.
// Nothing is played, and with that no advertisement either. The answer waits in __vtFilm.
(() => {
  if (window.top !== window || !/(^|\.)youtube\.com$/.test(location.hostname)) return;
  const film = (window.__vtFilm = { done: null, at: 'page' });
  const FROM = '__FROM__', TO = '__TO__';
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  HTMLMediaElement.prototype.play = () => new Promise(() => {});

  // The player asks for the captions itself; what it gets is read along.
  const got = [];
  const asked = () => got.map(([u, b, s]) => { const q = new URL(u, location.href).searchParams; return `${q.get('lang')} ${q.get('kind') || 'written'}${q.has('pot') ? '' : ' no pot'} ${s} ${b.length}`; }).join(', ');
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (String(url).includes('/api/timedtext')) this.addEventListener('load', () => got.push([String(url), this.responseType === '' || this.responseType === 'text' ? this.responseText : '', this.status]));
    return open.apply(this, arguments);
  };
  const lang = (code) => String(code || '').toLowerCase().split('-')[0];

  const read = async () => {
    const video = new URL(location.href).searchParams.get('v');
    let player, page;
    const ready = async () => {
      for (let i = 0; i < 130; i++) {
        player = document.getElementById('movie_player');
        page = player && player.getPlayerResponse && player.getPlayerResponse();
        if (page && page.videoDetails && page.videoDetails.videoId === video) return;
        await wait(75);
      }
      throw 'slow';
    };
    await ready();
    film.at = 'player';
    if (page.videoDetails.isLive) throw 'live';
    const list = page.captions && page.captions.playerCaptionsTracklistRenderer;
    const tracks = (list && list.captionTracks) || [];
    if (!tracks.length) throw 'none';
    // A video may be spoken in many languages, each with captions of its own: the one that is heard.
    const spoken = FROM;
    // The recogniser of YouTube writes in the language it hears.
    const speaks = [...new Set(tracks.filter((t) => t.kind === 'asr').map((t) => lang(t.languageCode)))];
    if (!tracks.some((t) => lang(t.languageCode) === spoken)) throw { speaks };

    // Something else stands before the video, and never ends here, where nothing plays: the video is
    // only made ready.
    if (document.querySelector('.ad-showing')) {
      film.at = 'advert';
      player.cueVideoById(video);
      await wait(200);
      await ready();
    }
    film.at = 'list';
    player.loadModule('captions');
    let known = [];
    for (let i = 0; i < 40 && !known.length; i++) {
      await wait(75);
      known = player.getOption('captions', 'tracklist', { includeAsr: true }) || [];
    }
    // Chinese comes in two scripts, and we hear it in the simplified one.
    const other = (code) => /^zh-(hant|tw|hk|mo)/i.test(code);
    const track = (code, kind) => known.filter((t) => lang(t.languageCode) === code && (t.kind || '') === kind).sort((a, b) => other(a.languageCode) - other(b.languageCode))[0];
    const load = async (which, again) => {
      film.at = `${known.length} tracks, ${which.kind || 'written'}${again ? ' again' : ''}`;
      player.setOption('captions', 'track', {});
      await wait(60);
      player.setOption('captions', 'track', which);
      for (let i = 0; i < 60; i++) {
        for (const [url, body, status] of got) {
          // YouTube has had enough of us for now: not asked again.
          if (status === 429) throw 'busy';
          const q = new URL(url, location.href).searchParams;
          // An answer may be late, and by then we have asked for the other one.
          const code = q.get('lang');
          const mine = (code === which.languageCode || (lang(code) === lang(which.languageCode) && lang(code) !== 'zh')) && (q.get('kind') || '') === (which.kind || '');
          if (status === 200 && q.get('v') === video && mine && !q.get('tlang') && body.length > 40) {
            return JSON.parse(body).events.filter((e) => e.segs && e.segs.some((s) => (s.utf8 || '').trim()));
          }
        }
        await wait(75);
      }
      // Now and then the player gets an empty answer.
      return again ? null : load(which, true);
    };
    const text = (e) => e.segs.map((s) => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
    const cues = (events) => events.map((e) => [e.tStartMs, e.dDurationMs || 0, text(e)]);

    // What somebody wrote reads best. When each word is said, the recogniser of YouTube knows best.
    // Only the captions as they are: the translation is made on this computer (or was written, too).
    const written = track(spoken, '');
    const exact = track(spoken, 'asr');
    const own = TO !== FROM && track(TO, '');
    const said = (exact && (await load(exact))) || [];
    const text1 = (written && (await load(written))) || said;
    if (!text1.length) throw 'slow';
    const out = own && (await load(own));
    // The recogniser's captions come word by word or, sometimes, only line by line.
    const each = said.some((e) => e.segs.length > 2);
    const words = [];
    if (each) for (const e of said) for (const s of e.segs) if ((s.utf8 || '').trim()) words.push([e.tStartMs + (s.tOffsetMs || 0), s.utf8.trim()]);
    return { video, spoken, speaks, cues: cues(text1), written: text1 !== said, own: out ? cues(out) : null, words, heard: said.length && !each ? cues(said) : null, asked: asked(), seconds: Number(page.videoDetails.lengthSeconds) || 0 };
  };
  const answer = (x) => { film.done = JSON.stringify(x); };
  read().then(answer, (why) => {
    if (why && why.speaks) return answer({ why: 'other', speaks: why.speaks, asked: asked() });
    answer({ why: typeof why === 'string' ? why : 'changed', note: typeof why === 'string' ? '' : String(why && why.message).slice(0, 80), asked: asked() });
  });
})();
