/* ============================================================
   data.js — Anki X Data Layer
   Standalone адаптер: те же функции что в NeuroCatch/anki-data.js,
   но с собственной инициализацией Supabase-клиента.
   ============================================================ */

let _sb = null;

export async function initSupabase(url, anonKey) {
  const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
  _sb = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  return _sb;
}
export function getClient() {
  if (!_sb) throw new Error('Supabase не инициализирован — вызови initSupabase()');
  return _sb;
}
export async function getSession() {
  const { data } = await getClient().auth.getSession();
  return data?.session ?? null;
}
export async function requireUser() {
  const client = getClient();
  const { data } = await client.auth.getSession();
  if (!data?.session) throw new Error('Нужна авторизация');
  return { client, uid: data.session.user.id };
}
export async function signInWithMagicLink(email) {
  const { error } = await getClient().auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } });
  if (error) throw error;
}
export async function signOut() {
  await getClient().auth.signOut();
}

/* ── DECKS ── */
export async function listDecks() {
  const { client, uid } = await requireUser();
  const { data, error } = await client.from('decks').select('*').eq('owner', uid).is('deleted_at', null).order('created_at', { ascending: true });
  if (error) throw error;
  return data;
}
export async function createDeck(name, opts = {}) {
  const { client, uid } = await requireUser();
  const { data, error } = await client.from('decks').insert({
    owner: uid, name,
    parent_deck_id: opts.parentDeckId || null,
    algorithm: opts.algorithm || 'fsrs',
  }).select().single();
  if (error) throw error;
  return data;
}
export async function updateDeck(id, patch) {
  const { client } = await requireUser();
  const { data, error } = await client.from('decks').update(patch).eq('id', id).select().single();
  if (error) throw error;
  return data;
}
export async function deleteDeck(id) {
  const { client, uid } = await requireUser();
  const now = new Date().toISOString();
  const { data: cards } = await client.from('cards').select('id, media_refs').eq('deck_id', id).is('deleted_at', null);
  const paths = (cards || []).flatMap(c => (c.media_refs || []).map(m => m.path).filter(Boolean));
  if (paths.length) {
    for (let i = 0; i < paths.length; i += 100) await client.storage.from('anki-media').remove(paths.slice(i, i + 100)).catch(() => {});
  }
  await client.from('cards').update({ deleted_at: now }).eq('deck_id', id);
  const { error } = await client.from('decks').update({ deleted_at: now }).eq('id', id);
  if (error) throw error;
}
export async function deckCounts(deckId) {
  const { client } = await requireUser();
  const now = new Date().toISOString();
  const [n, l, r] = await Promise.all([
    client.from('cards').select('id', { count: 'exact', head: true }).eq('deck_id', deckId).is('deleted_at', null).eq('suspended', false).eq('state', 'new'),
    client.from('cards').select('id', { count: 'exact', head: true }).eq('deck_id', deckId).is('deleted_at', null).eq('suspended', false).in('state', ['learning', 'relearning']).lte('due_at', now),
    client.from('cards').select('id', { count: 'exact', head: true }).eq('deck_id', deckId).is('deleted_at', null).eq('suspended', false).eq('state', 'review').lte('due_at', now),
  ]);
  return { new: n.count || 0, learning: l.count || 0, review: r.count || 0 };
}

/* ── CARDS ── */
export async function listCards(deckId, opts = {}) {
  const { client, uid } = await requireUser();
  let q = client.from('cards').select('*').eq('owner', uid).is('deleted_at', null);
  if (deckId) q = q.eq('deck_id', deckId);
  if (opts.tags?.length) q = q.overlaps('tags', opts.tags);
  if (opts.search) q = q.textSearch('transcript_search', opts.search, { type: 'websearch' });
  if (opts.maturity === 'mature') q = q.eq('state', 'review').gte('fsrs_stability', 21);
  if (opts.maturity === 'learning') q = q.in('state', ['new', 'learning', 'relearning']);
  if (opts.dueRange) {
    const s = new Date(); s.setHours(0, 0, 0, 0);
    const e = new Date(s); e.setDate(e.getDate() + 1);
    if (opts.dueRange === 'overdue') q = q.lt('due_at', s.toISOString());
    else if (opts.dueRange === 'today') q = q.gte('due_at', s.toISOString()).lt('due_at', e.toISOString());
    else if (opts.dueRange === 'tomorrow') { const t = new Date(e); t.setDate(t.getDate() + 1); q = q.gte('due_at', e.toISOString()).lt('due_at', t.toISOString()); }
    else if (opts.dueRange === 'week') { const w = new Date(s); w.setDate(w.getDate() + 7); q = q.lt('due_at', w.toISOString()); }
  }
  q = q.order('updated_at', { ascending: false });
  const { data, error } = await q;
  if (error) throw error;
  return data;
}
export async function getCard(id) {
  const { client } = await requireUser();
  const { data, error } = await client.from('cards').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
}
export async function createCard(deckId, fields) {
  const { client, uid } = await requireUser();
  const { data, error } = await client.from('cards').insert({ deck_id: deckId, owner: uid, card_type: 'basic', front: '', back: '', tags: [], media_refs: [], ...fields }).select().single();
  if (error) throw error;
  return data;
}
export async function updateCard(id, patch) {
  const { client } = await requireUser();
  const { data, error } = await client.from('cards').update(patch).eq('id', id).select().single();
  if (error) throw error;
  return data;
}
export async function deleteCards(ids) {
  const { client } = await requireUser();
  await client.from('cards').update({ deleted_at: new Date().toISOString() }).in('id', ids);
}

/* ── MEDIA ── */
export function compressImage(file, maxSide = 1600, quality = 0.82) {
  return new Promise(resolve => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      let w = img.width, h = img.height;
      if (w > maxSide || h > maxSide) { if (w > h) { h = Math.round(h * maxSide / w); w = maxSide; } else { w = Math.round(w * maxSide / h); h = maxSide; } }
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      cv.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      cv.toBlob(b => resolve(b || file), 'image/webp', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}
export async function uploadMedia(cardId, blob, kind, filename) {
  const { client, uid } = await requireUser();
  const ext = /\.([a-zA-Z0-9]+)$/.exec(filename || '')?.[1] || (blob.type?.split('/')[1]) || 'bin';
  const path = `${uid}/${cardId}/${Date.now()}_${kind}.${ext}`;
  const { error } = await client.storage.from('anki-media').upload(path, blob, { contentType: blob.type, upsert: false });
  if (error) throw error;
  return { path, kind, filename };
}
export async function mediaUrl(path) {
  const { client } = await requireUser();
  const { data, error } = await client.storage.from('anki-media').createSignedUrl(path, 3600);
  if (error) throw error;
  return data.signedUrl;
}
export async function deleteMedia(path) {
  const { client } = await requireUser();
  await client.storage.from('anki-media').remove([path]);
}

/* ── ПЛАНИРОВЩИК ── */
const RATING_MAP_NUM = { again: 1, hard: 2, good: 3, easy: 4 }; // FSRS Rating enum values

function sm2Rate(card, rating) {
  let ease = card.sm2_ease || 2.5, interval = card.sm2_interval || 0, reps = (card.reps || 0) + 1;
  if (rating === 'again') { interval = 1; ease = Math.max(1.3, ease - .2); reps = 0; }
  else if (rating === 'hard') { interval = Math.max(1, Math.round((interval || 1) * 1.2)); ease = Math.max(1.3, ease - .15); }
  else if (rating === 'good') { interval = interval ? Math.round(interval * ease) : 1; }
  else if (rating === 'easy') { interval = interval ? Math.round(interval * ease * 1.3) : 4; ease += .15; }
  if (interval < 1) interval = 1;
  const state = rating === 'again' ? 'relearning' : (reps <= 1 ? 'learning' : 'review');
  return { sm2_ease: ease, sm2_interval: interval, reps, due_at: new Date(Date.now() + interval * 86400000).toISOString(), state, lapses: rating === 'again' ? (card.lapses || 0) + 1 : card.lapses };
}

export async function buildStudyQueue(deckId) {
  const decks = await listDecks();
  const deck = decks.find(d => d.id === deckId);
  if (!deck) throw new Error('Колода не найдена');
  const { client, uid } = await requireUser();
  const now = new Date().toISOString();
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const { data: done } = await client.from('reviews').select('id,state_before').eq('owner', uid).gte('reviewed_at', today.toISOString());
  const doneNew = (done || []).filter(r => r.state_before === 'new').length;
  const doneRest = (done || []).length - doneNew;
  const rLeft = Math.max(0, deck.review_per_day - doneRest);
  const nLeft = Math.max(0, deck.new_per_day - doneNew);
  const [{ data: due }, { data: newC }] = await Promise.all([
    client.from('cards').select('*').eq('deck_id', deckId).is('deleted_at', null).eq('suspended', false).neq('state', 'new').lte('due_at', now).order('due_at', { ascending: true }).limit(rLeft),
    client.from('cards').select('*').eq('deck_id', deckId).is('deleted_at', null).eq('suspended', false).eq('state', 'new').order('created_at', { ascending: true }).limit(nLeft),
  ]);
  function expand(card) {
    if (card.card_type === 'cloze' && card.back) {
      const nums = [...new Set([...(card.back).matchAll(/\{\{c(\d+)::/g)].map(m => +m[1]))].sort((a, b) => a - b);
      if (nums.length > 1) return nums.map((n, i) => ({ ...card, _clozeIndex: n, _isLastSub: i === nums.length - 1, _worstRating: null }));
    }
    if (card.card_type === 'image_occlusion' && (card.occlusion_map || []).length > 1) {
      return card.occlusion_map.map((_, i) => ({ ...card, _occlusionIndex: i, _isLastSub: i === card.occlusion_map.length - 1, _worstRating: null }));
    }
    return [card];
  }
  return { deck, queue: [...(due || []), ...(newC || [])].flatMap(expand) };
}

export async function rateCard(card, deck, rating, durationMs) {
  const { client, uid } = await requireUser();
  const stateBefore = card.state;
  let patch;

  if (deck.algorithm === 'fsrs') {
    try {
      const { FSRS, generatorParameters, createEmptyCard, Rating } = await import('https://esm.sh/ts-fsrs@4');
      const RMAP = { again: Rating.Again, hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy };
      const fsrs = new FSRS(generatorParameters(deck.fsrs_config || {}));
      const fc = createEmptyCard(card.created_at ? new Date(card.created_at) : new Date());
      if (card.fsrs_stability != null) fc.stability = card.fsrs_stability;
      if (card.fsrs_difficulty != null) fc.difficulty = card.fsrs_difficulty;
      fc.reps = card.reps || 0; fc.lapses = card.lapses || 0;
      if (card.fsrs_last_review) fc.last_review = new Date(card.fsrs_last_review);
      fc.due = new Date(card.due_at);
      const ST = { new: 0, learning: 1, review: 2, relearning: 3 };
      fc.state = ST[card.state] ?? 0;
      const res = fsrs.next(fc, new Date(), RMAP[rating]);
      const next = res.card;
      const ST_REV = { 0: 'new', 1: 'learning', 2: 'review', 3: 'relearning' };
      patch = { fsrs_stability: next.stability, fsrs_difficulty: next.difficulty, fsrs_last_review: new Date().toISOString(), due_at: next.due.toISOString(), state: ST_REV[next.state] || 'review', reps: next.reps, lapses: next.lapses };
    } catch (e) {
      console.warn('ts-fsrs error, falling back to SM-2:', e);
      patch = sm2Rate(card, rating);
    }
  } else {
    patch = sm2Rate(card, rating);
  }

  const { data, error } = await client.from('cards').update(patch).eq('id', card.id).select().single();
  if (error) throw error;
  await client.from('reviews').insert({ card_id: card.id, owner: uid, rating, algorithm: deck.algorithm, state_before: stateBefore, state_after: data.state, duration_ms: durationMs || null });
  return data;
}

/* ── ТЕГИ ── */
export async function listAllTags() {
  const { client, uid } = await requireUser();
  const { data } = await client.from('cards').select('tags').eq('owner', uid).is('deleted_at', null);
  const map = new Map();
  (data || []).forEach(r => (r.tags || []).forEach(t => map.set(t, (map.get(t) || 0) + 1)));
  return [...map.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count);
}

/* ── АНАЛИТИКА ── */
export async function analyticsSummary(days = 90) {
  const { client, uid } = await requireUser();
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const [{ data: reviews }, { count: totalCards }] = await Promise.all([
    client.from('reviews').select('rating,reviewed_at').eq('owner', uid).gte('reviewed_at', since),
    client.from('cards').select('id', { count: 'exact', head: true }).eq('owner', uid).is('deleted_at', null),
  ]);
  const rows = reviews || [], total = rows.length;
  const correct = rows.filter(r => r.rating === 'good' || r.rating === 'easy').length;
  const retention = total ? Math.round(correct / total * 1000) / 10 : 0;
  const dayset = new Set(rows.map(r => r.reviewed_at.slice(0, 10)));
  let streak = 0; const d = new Date(); d.setHours(0, 0, 0, 0);
  if (!dayset.has(d.toISOString().slice(0, 10))) d.setDate(d.getDate() - 1);
  for (;;) { const k = d.toISOString().slice(0, 10); if (dayset.has(k)) { streak++; d.setDate(d.getDate() - 1); } else break; }
  const heatmap = {};
  rows.forEach(r => { const k = r.reviewed_at.slice(0, 10); heatmap[k] = (heatmap[k] || 0) + 1; });
  const { data: byState } = await client.from('cards').select('state').eq('owner', uid).is('deleted_at', null);
  const maturity = { new: 0, learning: 0, review: 0, relearning: 0 };
  (byState || []).forEach(c => { maturity[c.state] = (maturity[c.state] || 0) + 1; });
  return { totalReviews: total, totalCards: totalCards || 0, retention, streak, heatmap, maturity };
}

/* ── BULK ── */
export async function bulkTag(ids, tags, mode = 'add') {
  const { client } = await requireUser();
  const { data: rows } = await client.from('cards').select('id, tags').in('id', ids);
  await Promise.all((rows || []).map(r => {
    const set = new Set(r.tags || []); tags.forEach(t => mode === 'remove' ? set.delete(t) : set.add(t));
    return client.from('cards').update({ tags: [...set] }).eq('id', r.id);
  }));
}
export async function bulkMove(ids, targetDeckId) {
  const { client } = await requireUser();
  await client.from('cards').update({ deck_id: targetDeckId }).in('id', ids);
}
export async function bulkDelete(ids) { return deleteCards(ids); }
export async function bulkSuspend(ids, suspended) {
  const { client } = await requireUser();
  await client.from('cards').update({ suspended: !!suspended }).in('id', ids);
}
export async function bulkResetProgress(ids) {
  const { client } = await requireUser();
  await client.from('cards').update({ state: 'new', due_at: new Date().toISOString(), reps: 0, lapses: 0, sm2_ease: 2.5, sm2_interval: 0, fsrs_stability: null, fsrs_difficulty: null, fsrs_last_review: null }).in('id', ids);
}

/* ── AI ── */
export async function llmComplete(prompt, audioBlob, config) {
  const { provider, geminiKey, orKey, orModel, ollamaUrl, ollamaModel } = config;
  if (provider === 'openrouter') {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + orKey }, body: JSON.stringify({ model: orModel || 'meta-llama/llama-3.3-70b-instruct:free', messages: [{ role: 'user', content: prompt }] }) });
    const j = await r.json(); return j.choices?.[0]?.message?.content || '';
  }
  if (provider === 'ollama') {
    const base = (ollamaUrl || 'http://localhost:11434').replace(/\/$/, '');
    const r = await fetch(base + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: ollamaModel || 'llama3.1', stream: false, messages: [{ role: 'user', content: prompt }] }) });
    const j = await r.json(); return j.message?.content || '';
  }
  // Gemini
  const parts = [{ text: prompt }];
  if (audioBlob) {
    const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.onerror = rej; r.readAsDataURL(audioBlob); });
    parts.push({ inlineData: { mimeType: audioBlob.type || 'audio/webm', data: b64 } });
  }
  const model = config.geminiModel || 'gemini-2.5-flash';
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: .2, maxOutputTokens: 2048 } }) });
  const j = await r.json();
  return j.candidates?.[0]?.content?.parts?.map(x => x.text || '').join('') || '';
}

/* ── CSV ── */
export function parseCardsCSV(text) {
  const rows = []; let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) { if (c === '"') { if (text[i+1] === '"') { field += '"'; i++; } else inQ = false; } else field += c; }
    else { if (c === '"') inQ = true; else if (c === ',' || c === ';') { row.push(field); field = ''; } else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; } else if (c !== '\r') field += c; }
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const clean = rows.filter(r => r.some(c => c.trim()));
  const h = (clean[0]?.[0] || '').trim().toLowerCase();
  const data = ['front', 'вопрос'].includes(h) ? clean.slice(1) : clean;
  return data.map(r => ({ front: (r[0]||'').trim(), back: (r[1]||'').trim(), tags: (r[2]||'').trim() ? r[2].split(/[;\s]+/).map(t=>t.trim()).filter(Boolean) : [] })).filter(c => c.front || c.back);
}
export async function bulkImportCards(deckId, cards) {
  const { client, uid } = await requireUser();
  const rows = cards.map(c => ({ deck_id: deckId, owner: uid, card_type: 'basic', front: c.front, back: c.back, tags: c.tags || [] }));
  let imported = 0;
  for (let i = 0; i < rows.length; i += 500) { const { error } = await client.from('cards').insert(rows.slice(i, i + 500)); if (error) throw error; imported += Math.min(500, rows.length - i); }
  return imported;
}

/* ── SETTINGS (localStorage) ── */
const SETTINGS_KEY = 'ankix_settings';
export function loadSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch { return {}; }
}
export function saveSettings(s) { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }
