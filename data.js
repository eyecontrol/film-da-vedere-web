/* Fonti online, tutte gratuite e senza chiave:
   - Wikidata: film usciti (o in uscita) nelle sale italiane e ricerca dei film
   - Wikipedia: locandine e trame
   - TVmaze: ricerca delle serie e nuove serie sulle piattaforme */
(function () {
  'use strict';
  const UA = 'FilmDaVedere/1.0 (app Android personale di CAIMEO Production)';
  const GENRES = ['Romantico', 'Commedia', 'Drammatico', 'Thriller', 'Horror', 'Azione', 'Fantascienza', 'Animazione', 'Altro'];
  // l'ordine conta: un film d'animazione drammatico va in Animazione, una commedia romantica in Commedia
  const RULES = [
    [/anim|cartoon|anime/i, 'Animazione'],
    [/horror|orrore|splatter|supernatural|sopranna/i, 'Horror'],
    [/fantascien|science.?fiction|sci-?fi|fantasy|fantastic|distopi|supereroi|superhero|space/i, 'Fantascienza'],
    [/thriller|giallo|crime|criminal|poliziesc|noir|mystery|mister|spionaggio|espionage|legal|giudiziari|suspense/i, 'Thriller'],
    [/azione|action|avventur|adventure|guerra|\bwar\b|western|arti marziali|martial|catastrof|disaster/i, 'Azione'],
    [/commedia|comedy|comic|parodi|satir|sitcom/i, 'Commedia'],
    [/sentimental|romantic|romance|amore/i, 'Romantico'],
    [/dramm|drama|biograf|biopic|storic|history|musical|music|sport|family|famiglia|period/i, 'Drammatico'],
  ];
  function mapGenre(list) {
    const all = (Array.isArray(list) ? list : [list]).filter(Boolean).join(' | ');
    for (const [re, g] of RULES) if (re.test(all)) return g;
    return 'Altro';
  }

  const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));
  async function getJSON(url, headers = {}, ms = 20000) {
    const res = await Promise.race([fetch(url, { headers }), timeout(ms)]);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return typeof data === 'string' ? JSON.parse(data) : data;
  }
  const qs = (o) => Object.entries(o).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  const val = (b, k) => (b[k] ? b[k].value : '');
  const iso = (d) => d.toISOString().slice(0, 10);
  const addDays = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
  const wikiTitle = (url) => { try { return decodeURIComponent(url.split('/wiki/')[1] || '').replace(/_/g, ' '); } catch (e) { return ''; } };
  const clean = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
  // trame brevi: le prime frasi, senza superare ~320 caratteri
  function short(s) {
    s = clean(s).replace(/\s*\([^()]*\)/g, '');
    if (s.length <= 320) return s;
    const cut = s.slice(0, 320);
    const dot = cut.lastIndexOf('. ');
    return (dot > 120 ? cut.slice(0, dot + 1) : cut.replace(/\s+\S*$/, '') + '…');
  }

  async function sparql(query) {
    const url = 'https://query.wikidata.org/sparql?' + qs({ format: 'json', query });
    const data = await getJSON(url, { Accept: 'application/sparql-results+json', 'Api-User-Agent': UA });
    return data.results.bindings;
  }

  const FILM_TYPES = 'VALUES ?type { wd:Q11424 wd:Q202866 wd:Q29168811 wd:Q24869 }';
  const FILM_FIELDS = `
    OPTIONAL { ?f rdfs:label ?l FILTER(lang(?l) = "it") }
    OPTIONAL { ?f rdfs:label ?el FILTER(lang(?el) = "en") }
    OPTIONAL { ?f wdt:P136 ?gen. ?gen rdfs:label ?gl FILTER(lang(?gl) = "it") }
    OPTIONAL { ?en schema:about ?f; schema:isPartOf <https://en.wikipedia.org/> }
    OPTIONAL { ?it schema:about ?f; schema:isPartOf <https://it.wikipedia.org/> }
    OPTIONAL { ?f wdt:P2047 ?dur }
    OPTIONAL { ?f wdt:P57 ?di. ?di rdfs:label ?dl FILTER(lang(?dl) = "it" || lang(?dl) = "en") }`;
  const FILM_SELECT = `?f (SAMPLE(?l) AS ?t) (SAMPLE(?el) AS ?te) (GROUP_CONCAT(DISTINCT ?gl; separator="|") AS ?g)
    (SAMPLE(?en) AS ?enw) (SAMPLE(?it) AS ?itw) (SAMPLE(?dur) AS ?min) (SAMPLE(?dl) AS ?dir)`;

  function filmFrom(b) {
    const id = val(b, 'f').split('/').pop();
    const t = val(b, 't') || val(b, 'te');
    if (!id || !t || /^Q\d+$/.test(t)) return null;
    const min = Math.round(parseFloat(val(b, 'min')));
    const date = val(b, 'date').slice(0, 10);
    const y = parseInt(val(b, 'y') || date.slice(0, 4), 10) || '';
    return {
      src: 'wd:' + id, k: 'film', t, en: val(b, 'te'), y, g: mapGenre(val(b, 'g').split('|')),
      d: min > 20 && min < 400 ? min + ' min' : '', date, dir: val(b, 'dir'),
      enw: wikiTitle(val(b, 'enw')), itw: wikiTitle(val(b, 'itw')), img: '', p: '',
    };
  }

  // Locandine (Wikipedia inglese, che le ospita) e trame (prima in italiano)
  async function wikiBatch(lang, titles) {
    const out = new Map();
    const list = [...new Set(titles.filter(Boolean))];
    const chunks = [];
    for (let i = 0; i < list.length; i += 20) chunks.push(list.slice(i, i + 20));
    await Promise.all(chunks.map(async (chunk) => {
      const url = `https://${lang}.wikipedia.org/w/api.php?` + qs({
        action: 'query', format: 'json', formatversion: 2, prop: 'pageimages|extracts', exintro: 1, explaintext: 1,
        exlimit: 20, piprop: 'thumbnail', pithumbsize: 500, pilimit: 20, redirects: 1, origin: '*', titles: chunk.join('|'),
      });
      try {
        const q = (await getJSON(url, { 'Api-User-Agent': UA })).query || {};
        const alias = new Map();
        for (const n of [...(q.normalized || []), ...(q.redirects || [])]) alias.set(n.to, n.from);
        for (const p of q.pages || []) {
          if (p.missing) continue;
          let key = p.title;
          const seen = new Set();
          while (alias.has(key) && !seen.has(key)) { seen.add(key); key = alias.get(key); }
          const info = { img: p.thumbnail ? p.thumbnail.source : '', p: short(p.extract) };
          out.set(key, info);
          out.set(p.title, info);
        }
      } catch (e) { /* senza locandina si usa quella disegnata */ }
    }));
    return out;
  }
  async function enrich(films) {
    const [en, it] = await Promise.all([wikiBatch('en', films.map((f) => f.enw)), wikiBatch('it', films.map((f) => f.itw))]);
    for (const f of films) {
      const e = en.get(f.enw) || {}, i = it.get(f.itw) || {};
      f.img = e.img || i.img || '';
      f.p = i.p || e.p || '';
    }
    return films;
  }

  async function nowAndSoon() {
    const from = iso(addDays(-50)), to = iso(addDays(28));
    const rows = await sparql(`SELECT ${FILM_SELECT} (MIN(?d) AS ?date) WHERE {
      ${FILM_TYPES}
      ?f wdt:P31 ?type; p:P577 ?s. ?s ps:P577 ?d; pq:P291 wd:Q38.
      FILTER(?d >= "${from}T00:00:00Z"^^xsd:dateTime && ?d <= "${to}T00:00:00Z"^^xsd:dateTime)
      ${FILM_FIELDS}
    } GROUP BY ?f LIMIT 150`);
    const films = rows.map(filmFrom).filter(Boolean);
    films.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    return enrich(films);
  }

  async function searchFilms(q) {
    const term = q.replace(/["\\]/g, ' ').trim();
    if (!term) return [];
    const rows = await sparql(`SELECT ${FILM_SELECT} (MIN(YEAR(?pd)) AS ?y) (MIN(?ord) AS ?o) WHERE {
      SERVICE wikibase:mwapi { bd:serviceParam wikibase:endpoint "www.wikidata.org"; wikibase:api "EntitySearch";
        mwapi:search "${term}"; mwapi:language "it"; mwapi:limit "40". ?f wikibase:apiOutputItem mwapi:item. ?ord wikibase:apiOrdinal true. }
      ${FILM_TYPES}
      ?f wdt:P31 ?type.
      OPTIONAL { ?f wdt:P577 ?pd }
      ${FILM_FIELDS}
    } GROUP BY ?f ORDER BY ?o LIMIT 15`);
    return enrich(rows.map(filmFrom).filter(Boolean));
  }

  /* ---------- ricerca tollerante ----------
     Non serve scrivere il titolo esatto: si confrontano parola per parola il titolo italiano e quello inglese,
     perdonando errori di battitura, accenti mancanti e articoli. */
  const STOP = new Set(['il', 'lo', 'la', 'i', 'gli', 'le', 'l', 'un', 'una', 'uno', 'di', 'del', 'della', 'dei', 'delle', 'e', 'the', 'a', 'an', 'of', 'and', 'parte', 'part']);
  const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  const words = (s) => fold(s).split(' ').filter((w) => w && !STOP.has(w));
  function lev(a, b) {
    const m = a.length, n = b.length;
    if (!m) return n; if (!n) return m;
    let p = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const c = [i];
      for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      p = c;
    }
    return p[n];
  }
  const sim = (a, b) => 1 - lev(a, b) / Math.max(a.length, b.length, 1);
  function fuzzyOne(q, t) {
    const nq = fold(q), nt = fold(t);
    if (!nq || !nt) return 0;
    if (nt === nq) return 1.02;
    if (nt.startsWith(nq)) return 1;
    if (nt.includes(nq)) return 0.95;
    const qw = words(q), tw = words(t);
    let tok = 0;
    if (qw.length && tw.length) {
      let sum = 0;
      for (const a of qw) {
        let best = 0;
        for (const b of tw) { const v = b.startsWith(a) && a.length >= 3 ? 0.96 : sim(a, b); if (v > best) best = v; }
        sum += best;
      }
      tok = (sum / qw.length) * (qw.length >= tw.length ? 1 : 0.9 + 0.1 * qw.length / tw.length);
    }
    const cq = nq.replace(/ /g, ''), ct = nt.replace(/ /g, '');
    const whole = sim(cq, ct.slice(0, Math.max(cq.length, Math.min(ct.length, cq.length + 2)))) * 0.92;
    return Math.max(tok, whole);
  }
  const fuzzy = (q, titles) => Math.max(0, ...titles.filter(Boolean).map((t) => fuzzyOne(q, t)));

  const WD_API = 'https://www.wikidata.org/w/api.php?';
  const SERIES_TYPES = 'VALUES ?stype { wd:Q5398426 wd:Q1259759 wd:Q526877 wd:Q63952888 wd:Q117467246 wd:Q581714 }';
  const ALL_TYPES = ['Q11424', 'Q202866', 'Q29168811', 'Q24869', 'Q5398426', 'Q1259759', 'Q526877', 'Q63952888', 'Q117467246', 'Q581714'].map((x) => 'P31=' + x).join('|');
  // candidati da Wikidata: titoli in italiano, titoli in inglese e ricerca "a orecchio" che tollera gli errori
  async function wdCandidates(q) {
    const terms = fold(q).split(' ').filter(Boolean);
    const fz = terms.map((t) => (t.length >= 4 && !/^\d+$/.test(t) ? t + '~' : t)).join(' ');
    const ent = (lang) => getJSON(WD_API + qs({ action: 'wbsearchentities', search: q, language: lang, uselang: lang, type: 'item', limit: 20, format: 'json', origin: '*' }), {}, 12000)
      .then((d) => (d.search || []).map((x) => x.id));
    const cir = (s) => getJSON(WD_API + qs({ action: 'query', list: 'search', srsearch: s + ' haswbstatement:' + ALL_TYPES, srlimit: 20, srnamespace: 0, srprop: '', format: 'json', origin: '*' }), {}, 12000)
      .then((d) => ((d.query && d.query.search) || []).map((x) => x.title));
    const jobs = [ent('it'), ent('en'), cir(fz)];
    if (fz !== terms.join(' ')) jobs.push(cir(terms.join(' ')));
    const res = await Promise.allSettled(jobs);
    if (res.every((r) => r.status === 'rejected')) throw res[0].reason;
    const lists = res.map((r) => (r.status === 'fulfilled' ? r.value.filter((id) => /^Q\d+$/.test(id)) : []));
    const out = [], seen = new Set();
    for (let i = 0; i < 20; i++) for (const l of lists) { const id = l[i]; if (id && !seen.has(id)) { seen.add(id); out.push(id); } }
    return out.slice(0, 45);
  }
  async function wdDetails(ids) {
    if (!ids.length) return [];
    return sparql(`SELECT ${FILM_SELECT} (SAMPLE(?k) AS ?kind) (SAMPLE(?tvm) AS ?tv) (MAX(?sl) AS ?pop) (MIN(YEAR(?pd)) AS ?y) WHERE {
      VALUES ?f { ${ids.map((i) => 'wd:' + i).join(' ')} }
      { ${FILM_TYPES} ?f wdt:P31 ?type. BIND("film" AS ?k) } UNION { ${SERIES_TYPES} ?f wdt:P31 ?stype. BIND("serie" AS ?k) }
      OPTIONAL { ?f wdt:P8600 ?tvm }
      OPTIONAL { ?f wikibase:sitelinks ?sl }
      OPTIONAL { ?f wdt:P577|wdt:P580 ?pd }
      ${FILM_FIELDS}
    } GROUP BY ?f`);
  }
  // Un'unica ricerca per film e serie: Wikidata (italiano e inglese) e TVmaze, poi in cima il titolo più vicino a quello scritto
  async function searchAll(q) {
    q = String(q || '').replace(/["\\]/g, ' ').trim();
    if (!q) return [];
    const tvRaw = getJSON('https://api.tvmaze.com/search/shows?' + qs({ q }), {}, 12000).then((d) => d.slice(0, 10).map((r) => r.show));
    const wd = wdCandidates(q).then(wdDetails);
    const [wr, tr] = await Promise.allSettled([wd, tvRaw]);
    if (wr.status === 'rejected' && tr.status === 'rejected') throw wr.reason;
    const rows = wr.status === 'fulfilled' ? wr.value : [];
    const score = (titles, pop) => fuzzy(q, titles) + Math.min(pop || 0, 200) / 200 * 0.08;
    // film
    const films = [];
    for (const b of rows) {
      if (val(b, 'kind') !== 'film') continue;
      const f = filmFrom(b); if (!f) continue;
      const m = fuzzy(q, [f.t, f.en]);
      if (m < 0.5) continue;
      f.sc = score([f.t, f.en], parseInt(val(b, 'pop'), 10)); f.guess = m < 0.9;
      films.push(f);
    }
    films.sort((a, b) => b.sc - a.sc);
    // serie: quelle di Wikidata danno il titolo italiano, TVmaze le locandine e la piattaforma
    const series = new Map();
    const addShow = (s, it, pop) => {
      if (!s || !s.id) return;
      const c = showFrom(s, { t: it || s.name, en: s.name, enw: s.name });
      const m = fuzzy(q, [c.t, c.en]);
      if (m < 0.5) return;
      c.sc = score([c.t, c.en], pop); c.guess = m < 0.9;
      const old = series.get(c.src);
      if (!old || c.sc > old.sc || (it && old.t === old.en)) series.set(c.src, old && !it ? old : c);
    };
    const wdSeries = rows.filter((b) => val(b, 'kind') === 'serie')
      .map((b) => ({ b, m: fuzzy(q, [val(b, 't'), val(b, 'te')]) })).filter((x) => x.m >= 0.5)
      .sort((a, b) => b.m - a.m).slice(0, 5);
    await Promise.allSettled(wdSeries.map(async ({ b }) => {
      const it = val(b, 't'), en = val(b, 'te') || it, tv = val(b, 'tv');
      let s = tv ? await getJSON('https://api.tvmaze.com/shows/' + encodeURIComponent(tv), {}, 10000).catch(() => null) : null;
      // controllo: la serie di TVmaze deve avere lo stesso titolo inglese, altrimenti si cerca per titolo
      if (!s || fuzzy(en, [s.name]) < 0.7) s = await getJSON('https://api.tvmaze.com/singlesearch/shows?' + qs({ q: en }), {}, 10000);
      addShow(s, it && !/^Q\d+$/.test(it) ? it : '', parseInt(val(b, 'pop'), 10));
    }));
    if (tr.status === 'fulfilled') tr.value.forEach((s) => addShow(s, '', 0));
    const out = [...films.slice(0, 12), ...series.values()].sort((a, b) => b.sc - a.sc).slice(0, 16);
    const fs = out.filter((x) => x.k === 'film');
    if (fs.length) await enrich(fs).catch(() => {});
    return out;
  }

  const PLATFORMS = /^(Netflix|Prime Video|Amazon Prime Video|Disney\+|Apple TV\+?|HBO Max|Max|Paramount\+|Hulu|Peacock|RaiPlay|NOW|Now|Sky Go|Mediaset Infinity|Crunchyroll)$/;
  function showFrom(s, extra = {}) {
    const net = (s.webChannel && s.webChannel.name) || (s.network && s.network.name) || '';
    const img = s.image ? (s.image.medium || s.image.original || '') : '';
    return {
      src: 'tvm:' + s.id, k: 'serie', t: s.name, y: parseInt((s.premiered || '').slice(0, 4), 10) || '',
      g: mapGenre(s.genres || []), d: net, img: img.replace(/^http:/, 'https:'), p: short(s.summary), date: s.premiered || '', ...extra,
    };
  }
  async function searchSeries(q) {
    const data = await getJSON('https://api.tvmaze.com/search/shows?' + qs({ q }));
    return data.slice(0, 15).map((r) => showFrom(r.show));
  }
  async function newSeries() {
    const days = Array.from({ length: 12 }, (_, i) => iso(addDays(-i)));
    const res = await Promise.allSettled(days.map((d) => getJSON('https://api.tvmaze.com/schedule/web?date=' + d)));
    const seen = new Set(), out = [];
    res.forEach((r) => {
      if (r.status !== 'fulfilled' || !Array.isArray(r.value)) return;
      for (const e of r.value) {
        const s = e._embedded && e._embedded.show;
        if (!s || e.number !== 1 || seen.has(s.id)) continue;
        const ch = (s.webChannel && s.webChannel.name) || '';
        if (!PLATFORMS.test(ch) || !['English', 'Italian'].includes(s.language)) continue;
        if ((s.genres || []).some((g) => /Food|Reality|Talk Show|Game Show/i.test(g)) || /Reality|Talk Show|Game Show|News/i.test(s.type || '')) continue;
        seen.add(s.id);
        out.push(showFrom(s, { date: e.airdate, season: e.season }));
      }
    });
    if (!out.length && res.every((r) => r.status === 'rejected')) throw res[0].reason;
    out.sort((a, b) => b.date.localeCompare(a.date));
    return out;
  }

  // Dove vederlo in Italia: catalogo di JustWatch (abbonamento, gratis, noleggio, acquisto)
  const JW_QUERY = `query S($q: String!) { popularTitles(country: IT, first: 6, filter: { searchQuery: $q }) { edges { node {
    objectType content(country: IT, language: "it") { title originalTitle originalReleaseYear }
    offers(country: IT, platform: WEB) { monetizationType standardWebURL package { clearName technicalName } } } } } }`;
  const KIND_ORDER = { FLATRATE: 0, FREE: 1, ADS: 1, RENT: 2, BUY: 3 };
  async function jwSearch(q) {
    const res = await Promise.race([fetch('https://apis.justwatch.com/graphql', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: JW_QUERY, variables: { q } }),
    }), timeout(15000)]);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    let data = await res.json();
    if (typeof data === 'string') data = JSON.parse(data);
    return ((data.data && data.data.popularTitles && data.data.popularTitles.edges) || []).map((e) => e.node);
  }
  const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  async function streaming(item) {
    const type = item.k === 'serie' ? 'SHOW' : 'MOVIE';
    const titles = [item.t, item.enw && item.enw.replace(/\s*\([^)]*\)\s*$/, '')].filter(Boolean);
    let best = null;
    for (const q of [...new Set(titles)]) {
      const nodes = (await jwSearch(q)).filter((n) => n.objectType === type && n.content);
      const yr = parseInt(item.y, 10);
      const score = (n) => {
        const c = n.content; let s = 0;
        if ([c.title, c.originalTitle].some((x) => plain(x) === plain(q) || plain(x) === plain(item.t))) s += 3;
        if (yr && c.originalReleaseYear) s += Math.abs(c.originalReleaseYear - yr) <= 1 ? 2 : -3;
        return s;
      };
      nodes.sort((a, b) => score(b) - score(a));
      if (nodes[0] && score(nodes[0]) >= 2) { best = nodes[0]; break; }
    }
    if (!best) return { found: false, offers: [] };
    const seen = new Map();
    for (const o of best.offers || []) {
      if (!o.package || !(o.monetizationType in KIND_ORDER)) continue;
      const name = o.package.clearName.replace(/ with Ads$/i, '');
      const key = name + '|' + (KIND_ORDER[o.monetizationType]);
      if (!seen.has(key)) seen.set(key, { name, type: o.monetizationType === 'ADS' ? 'FREE' : o.monetizationType, url: o.standardWebURL || '' });
    }
    const offers = [...seen.values()].sort((a, b) => KIND_ORDER[a.type] - KIND_ORDER[b.type] || a.name.localeCompare(b.name));
    return { found: true, offers };
  }

  const CACHE = 'fdv.news.v1', TTL = 6 * 3600 * 1000;
  function cached() {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE) || 'null');
      if (c && Date.now() - c.ts < TTL && c.day === iso(addDays(0))) return c;
    } catch (e) { /* cache illeggibile: si riscarica */ }
    return null;
  }
  async function news(force) {
    const c = !force && cached();
    if (c) return c;
    const [f, s] = await Promise.allSettled([nowAndSoon(), newSeries()]);
    const out = {
      ts: Date.now(), day: iso(addDays(0)),
      films: f.status === 'fulfilled' ? f.value : null,
      series: s.status === 'fulfilled' ? s.value : null,
    };
    if (out.films && out.series) { try { localStorage.setItem(CACHE, JSON.stringify(out)); } catch (e) { /* spazio pieno */ } }
    return out;
  }

  window.FDV_DATA = { GENRES, mapGenre, news, cached, searchFilms, searchSeries, searchAll, fuzzy, streaming };
})();
