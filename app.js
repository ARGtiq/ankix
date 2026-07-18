/* ============================================================
   Anki X — app.js
   Версия: 0.6.0
   ============================================================ */
import * as D from './data.js';

const APP_VER = '0.6.1';

/* ── УТИЛИТЫ ── */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const attr = s => String(s ?? '').replace(/"/g, '%22');
const fmtDate = ts => new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

let _toastTimer;
function toast(msg, isErr = false) {
  const el = $('#toast');
  el.textContent = msg; el.className = 'show' + (isErr ? ' err' : '');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.className = '', 2800);
}
function hideToast() {
  clearTimeout(_toastTimer);
  const el = $('#toast');
  if (el) el.className = '';
}

/* ── НАСТРОЙКИ ── */
let cfg = {
  sbUrl: '', sbKey: '', algorithm: 'fsrs', newPerDay: 20, reviewPerDay: 200,
  provider: 'gemini', geminiKey: '', geminiModel: 'gemini-2.5-flash',
  orKey: '', orModel: '', ollamaUrl: '', ollamaModel: '',
  oled: false, reduceBlur: false, accent: '#00dbe9', theme: 'dark',
};

function loadCfg() {
  const s = D.loadSettings();
  cfg = { ...cfg, ...s };
  applyTheme();
  applyAccent();
  applyBlur();
}
function saveCfg() { D.saveSettings(cfg); applyTheme(); applyAccent(); applyBlur(); }

function applyTheme() {
  const t = cfg.oled ? 'oled' : cfg.theme;
  document.documentElement.dataset.theme = cfg.theme;
  if (cfg.oled) document.documentElement.style.setProperty('--surface-0', '#000000');
  else document.documentElement.style.removeProperty('--surface-0');
}
function applyAccent() {
  document.documentElement.style.setProperty('--c-new', cfg.accent || '#00dbe9');
}
function applyBlur() {
  if (cfg.reduceBlur) { document.documentElement.style.setProperty('--blur-1', 'none'); document.documentElement.style.setProperty('--blur-2', 'none'); }
  else { document.documentElement.style.removeProperty('--blur-1'); document.documentElement.style.removeProperty('--blur-2'); }
}

/* ── РОУТИНГ ── */
let currentScreen = 'home';
function showScreen(name) {
  hideToast();
  $$('.screen').forEach(s => s.classList.remove('active'));
  const s = $(`#screen-${name}`); if (s) s.classList.add('active');
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.screen === name));
  currentScreen = name;
  if (name === 'home') renderHome();
  if (name === 'browser') renderBrowser();
  if (name === 'analytics') renderAnalytics();
  if (name === 'settings') renderSettings();
  if (name === 'ai') renderAILab();
}

/* ── AUTH ── */
async function initApp() {
  loadCfg();
  const vTag = $('#app-version-tag'); if (vTag) vTag.textContent = `Anki X ${APP_VER}`;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

  // Пытаемся восстановить сессию из URL hash (magic link) или localStorage
  if (cfg.sbUrl && cfg.sbKey) {
    try {
      await D.initSupabase(cfg.sbUrl, cfg.sbKey);
      const session = await D.getSession();
      if (session) { enterApp(session); return; }
    } catch (e) {}
  }
  showAuth();
}

function showAuth() {
  $('#screen-auth').style.display = 'flex';
  $('#app').style.display = 'none';
  // заполняем сохранённые настройки
  if (cfg.sbUrl) $('#a-url').value = cfg.sbUrl;
  if (cfg.sbKey) $('#a-key').value = cfg.sbKey;
  $('#a-email').value = '';
}

let _entered = false;
function enterApp(session) {
  if (_entered) return;
  _entered = true;
  $('#screen-auth').style.display = 'none';
  $('#app').style.display = 'block';
  $('#app-version').textContent = `Anki X ${APP_VER}`;
  showScreen('home');
}

$('#auth-login-btn').addEventListener('click', async () => {
  const url = $('#a-url').value.trim();
  const key = $('#a-key').value.trim();
  const email = $('#a-email').value.trim();
  if (!url || !key || !email) { toast('Заполни все поля', true); return; }
  cfg.sbUrl = url; cfg.sbKey = key; saveCfg();
  try {
    await D.initSupabase(url, key);
    await D.signInWithMagicLink(email);
    $('#auth-step-config').hidden = true;
    $('#auth-step-wait').hidden = false;
    toast('Письмо отправлено!');
  } catch (e) { toast('Ошибка: ' + (e.message || e), true); }
});

$('#auth-back-btn').addEventListener('click', () => {
  $('#auth-step-config').hidden = false;
  $('#auth-step-wait').hidden = true;
});

// Supabase слушает URL hash для magic link
function listenAuthChange() {
  if (!D.getClient) return;
  try {
    D.getClient().auth.onAuthStateChange((_ev, session) => {
      if (session) enterApp(session);
    });
  } catch (e) {}
}

/* ── НАВИГАЦИЯ ── */
$$('.nav-item[data-screen]').forEach(b => b.addEventListener('click', () => showScreen(b.dataset.screen)));
$('#btn-settings')?.addEventListener('click', () => showScreen('settings'));

/* ── ТЕМА ── */
$('#btn-theme-toggle').addEventListener('click', () => {
  cfg.theme = cfg.theme === 'dark' ? 'light' : 'dark';
  saveCfg();
});
$('#btn-notif').addEventListener('click', () => {
  toast('Уведомления пока в разработке');
});

/* ══════════════════════════════════════════
   HOME SCREEN
══════════════════════════════════════════ */
let _decks = [], _deckCounts = {};
let _homeRenderToken = 0;

async function renderHome() {
  const token = ++_homeRenderToken;
  const list = $('#home-deck-list');
  list.innerHTML = '<div class="empty"><div class="spinner" style="margin:0 auto"></div></div>';
  try {
    const decks = await D.listDecks();
    const countsArr = await Promise.all(decks.map(d => D.deckCounts(d.id).catch(() => ({ new: 0, learning: 0, review: 0 }))));
    if (token !== _homeRenderToken) return; // устарело — победил более новый вызов
    _decks = decks;
    _deckCounts = Object.fromEntries(_decks.map((d, i) => [d.id, countsArr[i]]));
    list.innerHTML = ''; // очищаем спиннер перед вставкой карточек колод
    renderDeckTree(list, null, 0);
    renderCriticalBanner();
    renderVelocity();
  } catch (e) {
    if (token !== _homeRenderToken) return;
    list.innerHTML = `<div class="empty"><div class="empty-icon">⚠️</div><div class="empty-title">Ошибка загрузки</div><div class="empty-sub">${esc(e.message)}</div></div>`;
  }
}

function renderDeckTree(container, parentId, depth) {
  const children = _decks.filter(d => (d.parent_deck_id || null) === parentId);
  if (!children.length && !parentId) {
    container.innerHTML = `<div class="empty"><div class="empty-icon">📚</div><div class="empty-title">Колод пока нет</div><div class="empty-sub">Нажми + чтобы создать первую карточку, или создай колоду в настройках.</div></div>`;
    return;
  }
  const html = children.map(d => {
    const c = _deckCounts[d.id] || { new: 0, learning: 0, review: 0 };
    const indent = depth > 0 ? `style="margin-left:${depth * 16}px"` : '';
    const due = c.new + c.learning + c.review;
    return `<div class="deck-card" data-id="${d.id}" ${indent}>
      <div class="deck-card-name">${esc(d.name)}</div>
      <div class="count-badges">
        <span class="badge badge-new">${c.new} new</span>
        <span class="badge badge-learn">${c.learning} learning</span>
        <span class="badge badge-review">${c.review} review</span>
      </div>
      <div class="progress-wrap" style="margin-top:14px"><div class="progress-bar" style="width:${Math.min(100, due * 2)}%"></div></div>
    </div>`;
  }).join('');
  container.insertAdjacentHTML('beforeend', html);
  children.forEach(d => renderDeckTree(container, d.id, depth + 1));
}

$('#btn-see-all').addEventListener('click', () => showScreen('browser'));

function renderCriticalBanner() {
  const total = Object.values(_deckCounts).reduce((s, c) => s + c.review + c.learning, 0);
  const banner = $('#critical-banner');
  if (total > 0) {
    banner.hidden = false;
    $('#critical-banner-sub').textContent = `${total} карточек требуют срочного повторения`;
    $('#critical-progress').style.width = Math.min(100, total) + '%';
  } else banner.hidden = true;
}

$('#btn-critical-session').addEventListener('click', async () => {
  // Запускаем сессию по всем просроченным
  const worstDeck = _decks.find(d => ((_deckCounts[d.id]?.review || 0) + (_deckCounts[d.id]?.learning || 0)) > 0) || _decks[0];
  if (worstDeck) startStudySession(worstDeck.id);
});

$('#home-deck-list').addEventListener('click', e => {
  const card = e.target.closest('.deck-card');
  if (card) startStudySession(card.dataset.id);
});

function renderVelocity() {
  // Простой velocity chart (заглушка с данными из reviewLog если будет)
  const container = $('#velocity-bars');
  if (!container) return;
  const weeks = [0, 0, 0, 0, 0, 0, 0];
  // TODO: подтянуть реальные данные из reviews
  const max = Math.max(1, ...weeks);
  container.innerHTML = weeks.map((v, i) => `
    <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px">
      <div style="width:100%;background:${i === 6 ? 'var(--c-new)' : 'var(--surface-4)'};height:${Math.max(4, Math.round(v / max * 52))}px;border-radius:4px 4px 0 0;transition:.4s"></div>
    </div>`).join('');
  $('#velocity-delta').textContent = '+0%';
}

/* ══════════════════════════════════════════
   BROWSER SCREEN
══════════════════════════════════════════ */
let _browserDeckId = null, _browserSelected = new Set();
let _browserMaturity = null, _browserDueRange = null, _browserTags = [];

async function renderBrowser() {
  _browserSelected.clear();
  updateActionBar();
  await loadBrowserTags();
  await renderBrowserCards();
}

async function loadBrowserTags() {
  const row = $('#browser-tag-row'); row.innerHTML = '';
  try {
    const tags = await D.listAllTags();
    if (!tags.length) return;
    row.innerHTML = '<div class="chip-row">' + tags.slice(0, 20).map(t =>
      `<button class="chip" data-tag="${attr(t.tag)}">#${esc(t.tag)} <small style="opacity:.6">${t.count}</small></button>`
    ).join('') + '</div>';
    row.querySelectorAll('[data-tag]').forEach(b => b.addEventListener('click', () => {
      b.classList.toggle('on');
      _browserTags = [...row.querySelectorAll('.chip.on')].map(x => x.dataset.tag);
      renderBrowserCards();
    }));
  } catch (e) {}
}

async function renderBrowserCards() {
  const list = $('#browser-card-list');
  list.innerHTML = '<div style="padding:20px;text-align:center"><div class="spinner" style="margin:0 auto"></div></div>';
  const search = $('#browser-search').value.trim();
  try {
    const cards = await D.listCards(_browserDeckId, {
      search: search || undefined, maturity: _browserMaturity || undefined,
      dueRange: _browserDueRange || undefined, tags: _browserTags.length ? _browserTags : undefined,
    });
    if (!cards.length) { list.innerHTML = '<div class="empty" style="padding:40px 0">Карточек не найдено</div>'; return; }
    const STATE_RU = { new: 'новая', learning: 'изучение', review: 'повтор', relearning: 'переучивание' };
    list.innerHTML = cards.map(c => `
      <div class="card-row" data-id="${c.id}">
        <div class="card-row-check${_browserSelected.has(c.id) ? ' on' : ''}" data-chk="${c.id}">
          ${_browserSelected.has(c.id) ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M20 6L9 17l-5-5" stroke-linecap="round"/></svg>' : ''}
        </div>
        <div class="card-row-body">
          <div class="card-row-front">${esc((c.front || '').slice(0, 80))}</div>
          <div class="card-row-meta">
            <span class="badge badge-${c.state === 'new' ? 'new' : c.state === 'review' ? 'review' : 'learn'}">${esc(STATE_RU[c.state] || c.state)}</span>
            ${(c.tags || []).map(t => `<span class="badge" style="background:var(--surface-3)">#${esc(t)}</span>`).join('')}
            <span class="text-sm text-muted">· ${fmtDate(new Date(c.due_at).getTime())}</span>
          </div>
        </div>
        <div class="card-row-open">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18l6-6-6-6" stroke-linecap="round"/></svg>
        </div>
      </div>`).join('');

    list.querySelectorAll('[data-chk]').forEach(el => el.addEventListener('click', e => {
      e.stopPropagation();
      const id = el.dataset.chk;
      if (_browserSelected.has(id)) _browserSelected.delete(id); else _browserSelected.add(id);
      renderBrowserCards();
    }));
    list.querySelectorAll('.card-row').forEach(el => el.addEventListener('click', e => {
      if (e.target.closest('[data-chk]')) return;
      const c = cards.find(x => x.id === el.dataset.id);
      if (c) openEditor({ id: c.id, deckId: c.deck_id, front: c.front, back: c.back, card_type: c.card_type, media_refs: c.media_refs });
    }));
    updateActionBar();
  } catch (e) { list.innerHTML = `<div class="empty" style="padding:40px 0">Ошибка: ${esc(e.message)}</div>`; }
}

// Фильтры
$$('#browser-maturity-row .chip').forEach(b => b.addEventListener('click', () => {
  $$('#browser-maturity-row .chip').forEach(x => x.classList.remove('on'));
  b.classList.add('on'); _browserMaturity = b.dataset.m || null; renderBrowserCards();
}));
$$('#browser-due-row .chip').forEach(b => b.addEventListener('click', () => {
  $$('#browser-due-row .chip').forEach(x => x.classList.remove('on'));
  b.classList.add('on'); _browserDueRange = b.dataset.d || null; renderBrowserCards();
}));
let _searchTimer;
$('#browser-search').addEventListener('input', () => { clearTimeout(_searchTimer); _searchTimer = setTimeout(renderBrowserCards, 350); });

function updateActionBar() {
  const bar = $('#browser-action-bar');
  const n = _browserSelected.size;
  bar.hidden = n === 0;
  $('#browser-sel-count').textContent = n + ' выбрано';
}

// Bulk actions
async function bulkAction(fn) { try { await fn(); _browserSelected.clear(); updateActionBar(); renderBrowserCards(); } catch (e) { toast('Ошибка: ' + (e.message || e), true); } }
const ids = () => [..._browserSelected];
$('#bulk-tag').addEventListener('click', () => { const t = prompt('Теги через запятую:'); if (t) bulkAction(() => D.bulkTag(ids(), t.split(',').map(x => x.trim()).filter(Boolean), 'add')); });
$('#bulk-move').addEventListener('click', async () => {
  const decks = await D.listDecks();
  const name = prompt('Имя колоды:\n' + decks.map(d => d.name).join(', '));
  const td = decks.find(d => d.name === name); if (!td) return;
  bulkAction(() => D.bulkMove(ids(), td.id));
});
$('#bulk-suspend').addEventListener('click', () => bulkAction(() => D.bulkSuspend(ids(), true)));
$('#bulk-reset').addEventListener('click', () => { if (confirm('Сбросить прогресс?')) bulkAction(() => D.bulkResetProgress(ids())); });
$('#bulk-export').addEventListener('click', async () => {
  const all = await D.listCards(_browserDeckId);
  const sel = all.filter(c => _browserSelected.has(c.id));
  const csv = 'front,back,tags\n' + sel.map(c => `"${(c.front||'').replace(/"/g,'""')}","${(c.back||'').replace(/"/g,'""')}","${(c.tags||[]).join('; ')}"`).join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'ankix_export.csv'; a.click();
  toast(`Экспортировано ${sel.length} карточек`);
});
$('#bulk-delete').addEventListener('click', () => { if (confirm('Удалить выбранные карточки?')) bulkAction(() => D.bulkDelete(ids())); });

/* ══════════════════════════════════════════
   CARD EDITOR
══════════════════════════════════════════ */
let _editorId = null, _editorMediaRefs = [];

function openEditor(opts = {}) {
  _editorId = opts.id || null;
  _editorMediaRefs = opts.media_refs || [];
  $('#editor-title').textContent = _editorId ? 'Изменить карточку' : 'Новая карточка';
  $('#editor-front').value = opts.front || '';
  $('#editor-back').value = opts.back || '';
  $('#btn-editor-delete').hidden = !_editorId;
  $('#editor-media-hint').hidden = !!_editorId;
  $('#btn-photo').disabled = !_editorId;
  $('#btn-audio').disabled = !_editorId;
  setEditorType(opts.card_type || 'basic');

  // Заполняем список колод
  D.listDecks().then(decks => {
    const sel = $('#editor-deck');
    sel.innerHTML = decks.map(d => `<option value="${attr(d.id)}"${d.id === opts.deckId ? ' selected' : ''}>${esc(d.name)}</option>`).join('');
  }).catch(() => {});

  renderEditorMediaList();
  $('#editor-overlay').classList.add('open');
}

function closeEditor() {
  $('#editor-overlay').classList.remove('open');
}

function setEditorType(type) {
  $$('#editor-type-chips .type-chip').forEach(b => b.classList.toggle('on', b.dataset.type === type));
  const descs = { basic: 'Простой вопрос и ответ — классическая карточка «спереди/сзади».', cloze: 'В тексте скрываются отдельные слова. Пример: {{c1::Митоз}} — деление клетки.', image_occlusion: 'Закрываешь области на фото. Идеально для анатомических атласов и схем.' };
  $('#editor-type-desc').textContent = descs[type] || '';
  $('#editor-cloze-hint').hidden = type !== 'cloze';
  $('#btn-cloze-wrap').hidden = type !== 'cloze';
  $('#btn-occ-edit').hidden = !(type === 'image_occlusion' && _editorMediaRefs.some(m => m.kind === 'image') && _editorId);
  $('#editor-front-label').textContent = type === 'cloze' ? 'Подсказка (необязательно)' : 'Вопрос';
  $('#editor-back-label').textContent = type === 'cloze' ? 'Текст с пропусками {{c1::слово}}' : 'Ответ';
}

$$('#editor-type-chips .type-chip').forEach(b => b.addEventListener('click', () => setEditorType(b.dataset.type)));
$('#btn-editor-close').addEventListener('click', closeEditor);
$('#btn-add-card').addEventListener('click', () => openEditor());

function getEditorType() { return ($('#editor-type-chips .type-chip.on') || {}).dataset?.type || 'basic'; }

async function saveEditorCard(andClose = true) {
  const front = $('#editor-front').value.trim();
  const back = $('#editor-back').value.trim();
  if (!back && !front) { toast('Заполни хотя бы одно поле', true); return null; }
  const deckId = $('#editor-deck').value;
  const cardType = getEditorType();
  try {
    let card;
    if (_editorId) { card = await D.updateCard(_editorId, { front, back, deck_id: deckId, card_type: cardType }); }
    else {
      card = await D.createCard(deckId, { front, back, card_type: cardType });
      _editorId = card.id;
      $('#editor-title').textContent = 'Изменить карточку';
      $('#btn-editor-delete').hidden = false;
      $('#editor-media-hint').hidden = true;
      $('#btn-photo').disabled = false;
      $('#btn-audio').disabled = false;
    }
    toast(andClose ? 'Карточка сохранена' : 'Сохранено — добавляй следующую');
    if (andClose) closeEditor();
    else { $('#editor-front').value = ''; $('#editor-back').value = ''; _editorId = null; _editorMediaRefs = []; setEditorType('basic'); }
    if (currentScreen === 'home') renderHome();
    if (currentScreen === 'browser') renderBrowserCards();
    return card;
  } catch (e) { toast('Ошибка: ' + (e.message || e), true); return null; }
}

$('#btn-editor-save').addEventListener('click', () => saveEditorCard(true));
$('#btn-editor-save-next').addEventListener('click', () => saveEditorCard(false));
$('#btn-editor-delete').addEventListener('click', async () => {
  if (!_editorId || !confirm('Удалить карточку?')) return;
  try { await D.deleteCards([_editorId]); toast('Удалено'); closeEditor(); if (currentScreen === 'browser') renderBrowserCards(); }
  catch (e) { toast('Ошибка: ' + (e.message || e), true); }
});

// Cloze wrap
$('#btn-cloze-wrap').addEventListener('click', () => {
  const ta = $('#editor-back'); const s = ta.selectionStart, e = ta.selectionEnd;
  if (s === e) { toast('Выдели текст для пропуска', true); return; }
  const n = ([...ta.value.matchAll(/\{\{c(\d+)::/g)] || []).length + 1;
  ta.value = ta.value.slice(0, s) + `{{c${n}::${ta.value.slice(s, e)}}}` + ta.value.slice(e);
});

// AI Auto-Fill
$('#btn-ai-autofill').addEventListener('click', async () => {
  const front = $('#editor-front').value.trim();
  if (!front) { toast('Введи вопрос в поле выше', true); return; }
  const aiCfg = { provider: cfg.provider, geminiKey: cfg.geminiKey, geminiModel: cfg.geminiModel, orKey: cfg.orKey, orModel: cfg.orModel, ollamaUrl: cfg.ollamaUrl, ollamaModel: cfg.ollamaModel };
  if (!aiCfg.geminiKey && provider !== 'ollama') { toast('Настрой AI-провайдер в настройках', true); return; }
  toast('Генерирую ответ…');
  try {
    const answer = await D.llmComplete('Дай краткий точный ответ для карточки Anki на этот вопрос, только суть, без вводных фраз:\n' + front, null, aiCfg);
    if (answer) { $('#editor-back').value = answer.trim(); toast('Готово'); }
  } catch (e) { toast('Ошибка: ' + (e.message || e), true); }
});

// Фото
$('#btn-photo').addEventListener('click', () => $('#photo-input').click());
$('#photo-input').addEventListener('change', async e => {
  const file = e.target.files?.[0]; e.target.value = '';
  if (!file || !_editorId) return;
  toast('Загружаю фото…');
  try {
    const compressed = await D.compressImage(file, 1600, 0.82);
    const media = await D.uploadMedia(_editorId, compressed, 'image', file.name);
    _editorMediaRefs.push(media);
    await D.updateCard(_editorId, { media_refs: _editorMediaRefs });
    renderEditorMediaList(); toast('Фото прикреплено');
  } catch (err) { toast('Ошибка загрузки: ' + (err.message || err), true); }
});

// Аудио
let _mediaRec = null, _audioChunks = [];
$('#btn-audio').addEventListener('click', async () => {
  if (!_editorId) { toast('Сначала сохрани карточку', true); return; }
  if (!_mediaRec) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      _mediaRec = new MediaRecorder(stream); _audioChunks = [];
      _mediaRec.ondataavailable = e => _audioChunks.push(e.data);
      _mediaRec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(_audioChunks, { type: 'audio/webm' });
        const stamp = new Date().toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(/[.,:]/g, '-').replace(/\s+/g, '_');
        try {
          const media = await D.uploadMedia(_editorId, blob, 'audio', `Запись_${stamp}.webm`);
          _editorMediaRefs.push({ ...media, transcript: '' });
          await D.updateCard(_editorId, { media_refs: _editorMediaRefs });
          renderEditorMediaList(); toast('Аудио сохранено');
        } catch (e2) { toast('Ошибка сохранения: ' + (e2.message || e2), true); }
        _mediaRec = null; $('#btn-audio-label').textContent = 'Аудио';
      };
      _mediaRec.start();
      $('#btn-audio-label').textContent = '⏹ Стоп';
      toast('Запись идёт…');
    } catch (e) { toast('Нет доступа к микрофону', true); }
  } else {
    _mediaRec.stop();
  }
});

function renderEditorMediaList() {
  const box = $('#editor-media-list'); box.innerHTML = '';
  _editorMediaRefs.forEach((m, i) => {
    const row = document.createElement('div');
    row.className = 'media-item';
    if (m.kind === 'image') {
      const img = document.createElement('img'); img.className = 'media-item-thumb';
      D.mediaUrl(m.path).then(url => { img.src = url; }).catch(() => {});
      img.addEventListener('click', () => D.mediaUrl(m.path).then(url => showLightbox(url)).catch(() => {}));
      row.appendChild(img);
    } else {
      row.innerHTML = '<span style="font-size:24px;flex-shrink:0">🎙️</span>';
    }
    row.insertAdjacentHTML('beforeend', `<div class="media-item-info"><div class="media-item-name">${esc(m.filename || m.path.split('/').pop())}</div><div class="media-item-sub">${m.transcript ? esc(m.transcript.slice(0, 60)) : 'без транскрипта'}</div></div>`);
    if (m.kind === 'audio') {
      const btn = document.createElement('button'); btn.className = 'icon-btn'; btn.style.width = '32px'; btn.style.height = '32px';
      btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
      let player = null;
      btn.addEventListener('click', async () => {
        if (!player) { player = new Audio(); try { player.src = await D.mediaUrl(m.path); } catch { return; } }
        player.paused ? player.play() : player.pause();
      });
      row.appendChild(btn);
    }
    const del = document.createElement('button'); del.className = 'icon-btn'; del.style.cssText = 'width:32px;height:32px;color:var(--c-learn)';
    del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><path d="M18 6L6 18M6 6l12 12" stroke-linecap="round"/></svg>';
    del.addEventListener('click', async () => {
      try { await D.deleteMedia(m.path); _editorMediaRefs.splice(i, 1); await D.updateCard(_editorId, { media_refs: _editorMediaRefs }); renderEditorMediaList(); } catch (e) { toast('Ошибка удаления', true); }
    });
    row.appendChild(del);
    box.appendChild(row);
  });
}

function showLightbox(url) {
  const lb = document.createElement('div'); lb.className = 'lightbox';
  lb.innerHTML = `<img src="${attr(url)}">`;
  lb.addEventListener('click', () => lb.remove());
  document.body.appendChild(lb);
}

/* ══════════════════════════════════════════
   STUDY SESSION
══════════════════════════════════════════ */
let _studyDeck = null, _studyQueue = [], _studyIdx = 0, _studyStartTs = 0;
let _sessionReviewed = 0, _sessionCorrect = 0;
const RATING_ORDER = { again: 0, hard: 1, good: 2, easy: 3 };

async function startStudySession(deckId) {
  toast('Загружаю очередь…');
  try {
    const { deck, queue } = await D.buildStudyQueue(deckId);
    if (!queue.length) { toast('Нечего повторять — все карточки на паузе!'); return; }
    _studyDeck = deck; _studyQueue = queue; _studyIdx = 0;
    _studyStartTs = Date.now(); _sessionReviewed = 0; _sessionCorrect = 0;
    $('#study-deck-name').textContent = deck.name;
    showScreen('study');
    showStudyQuestion();
  } catch (e) { toast('Ошибка: ' + (e.message || e), true); }
}

function showStudyQuestion() {
  if (_studyIdx >= _studyQueue.length) { showSummary(); return; }
  const card = _studyQueue[_studyIdx];
  const progress = `${_studyIdx}/${_studyQueue.length}`;
  $('#study-progress').textContent = progress;
  $('#study-progress-bar').style.width = (_studyIdx / _studyQueue.length * 100) + '%';

  const area = $('#study-card-area');
  // Прогресс суб-карточки
  let subProg = '';
  if (card._clozeIndex !== undefined) {
    const nums = [...new Set([...((card.back)||'').matchAll(/\{\{c(\d+)::/g)].map(m=>+m[1]))].sort((a,b)=>a-b);
    subProg = `<div class="sub-progress">Пропуск ${nums.indexOf(card._clozeIndex)+1} из ${nums.length}</div>`;
  } else if (card._occlusionIndex !== undefined) {
    subProg = `<div class="sub-progress">Маска ${card._occlusionIndex+1} из ${(card.occlusion_map||[]).length}</div>`;
  }

  let front = '';
  if (card.card_type === 'cloze') {
    front = processClozeHtml(card.back, false, card._clozeIndex);
  } else {
    front = `<div class="study-label">QUESTION</div><div class="study-question">${esc(card.front || '(без вопроса)')}</div>`;
    // Картинка на вопросе для occlusion
    if (card.card_type === 'image_occlusion') {
      const imgRef = (card.media_refs || []).find(m => m.kind === 'image');
      if (imgRef) { D.mediaUrl(imgRef.path).then(url => { renderOcclusionFront(area, url, card, false); }).catch(() => {}); }
    }
  }
  area.innerHTML = `${subProg}<div class="study-card">${front}</div>`;

  $('#study-show-answer-wrap').style.display = 'block';
  $('#study-rate-wrap').style.display = 'none';
  $('#study-card-area').addEventListener('click', () => showStudyAnswer(), { once: true });
}

function processClozeHtml(text, revealed, targetIdx) {
  if (!text) return '';
  const escaped = esc(text);
  return `<div class="study-label">CLOZE</div><div class="study-question">${escaped.replace(/\{\{c(\d+)::(.*?)(?:::.*?)?\}\}/g, (m, n, content) => {
    const num = +n;
    if (targetIdx !== undefined) {
      if (num === targetIdx) return revealed ? `<span class="cloze-revealed">${content}</span>` : '<span class="cloze-hidden">[...]</span>';
      return content;
    }
    return revealed ? `<span class="cloze-revealed">${content}</span>` : '<span class="cloze-hidden">[...]</span>';
  })}</div>`;
}

async function renderOcclusionFront(area, url, card, revealed) {
  const masks = revealed ? '' : (card.occlusion_map || []).map((s, i) => {
    if (card._occlusionIndex !== undefined && i !== card._occlusionIndex) return '';
    if (s.type === 'ellipse') { const cx = s.coords[0] + s.coords[2]/2, cy = s.coords[1] + s.coords[3]/2; return `<ellipse cx="${cx}" cy="${cy}" rx="${s.coords[2]/2}" ry="${s.coords[3]/2}" fill="#1c1b1c"></ellipse>`; }
    return `<rect x="${s.coords[0]}" y="${s.coords[1]}" width="${s.coords[2]}" height="${s.coords[3]}" rx="4" fill="#1c1b1c"></rect>`;
  }).join('');
  const img = area.querySelector('img');
  if (img) img.onload = () => area.querySelector('svg')?.setAttribute('viewBox', `0 0 ${img.naturalWidth} ${img.naturalHeight}`);
  else {
    const sc = area.querySelector('.study-card');
    if (sc) sc.insertAdjacentHTML('beforeend', `<div class="occ-stage" style="margin-top:12px"><img src="${attr(url)}" style="width:100%;border-radius:12px"><svg style="position:absolute;top:0;left:0;width:100%;height:100%">${masks}</svg></div>`);
  }
}

function showStudyAnswer() {
  const card = _studyQueue[_studyIdx];
  $('#study-show-answer-wrap').style.display = 'none';

  const area = $('#study-card-area');
  let answerHtml = '';
  if (card.card_type === 'cloze') {
    answerHtml = processClozeHtml(card.back, true, card._clozeIndex);
  } else if (card.card_type === 'image_occlusion') {
    // раскрываем маску — просто перерисуем без масок
    const imgRef = (card.media_refs || []).find(m => m.kind === 'image');
    if (imgRef) D.mediaUrl(imgRef.path).then(url => renderOcclusionFront(area, url, card, true)).catch(() => {});
    answerHtml = `<div class="study-label" style="color:var(--c-review)">ANSWER</div><div class="study-answer">${esc(card.front || '')}</div>`;
  } else {
    answerHtml = `<div class="study-label">QUESTION</div><div class="study-question">${esc(card.front || '')}</div><div class="study-divider"></div><div class="study-label" style="color:var(--c-review)">ANSWER</div><div class="study-answer">${esc(card.back || '')}</div>`;
  }

  // Аудио
  const audioRefs = (card.media_refs || []).filter(m => m.kind === 'audio');
  const audioHtml = audioRefs.length ? '<div id="study-audio-wrap" style="margin-top:12px"></div>' : '';
  area.querySelector('.study-card').innerHTML = answerHtml + audioHtml;
  area.querySelector('.study-card').classList.add('flip');

  if (audioRefs.length) {
    const wrap = area.querySelector('#study-audio-wrap');
    audioRefs.forEach(a => {
      D.mediaUrl(a.path).then(url => {
        const el = document.createElement('audio'); el.controls = true; el.style.cssText = 'width:100%;margin-top:8px';
        const src = document.createElement('source'); src.src = url; el.appendChild(src); wrap?.appendChild(el);
        if (a.transcript) wrap?.insertAdjacentHTML('beforeend', `<div class="media-transcript">${esc(a.transcript)}</div>`);
      }).catch(() => {});
    });
  }

  // Кнопки оценки
  const rateWrap = $('#study-rate-wrap');
  rateWrap.style.display = 'grid';
  rateWrap.innerHTML = [
    { r: 'again', label: 'Забыл', cls: 'rate-again', interval: '<1m' },
    { r: 'hard', label: 'Трудно', cls: 'rate-hard', interval: '~10m' },
    { r: 'good', label: 'Хорошо', cls: 'rate-good', interval: '1d' },
    { r: 'easy', label: 'Легко', cls: 'rate-easy', interval: '4d' },
  ].map(({ r, label, cls, interval }) =>
    `<button class="rate-btn ${cls}" data-r="${r}">${label}<span class="rate-interval">${interval}</span></button>`
  ).join('');

  rateWrap.querySelectorAll('.rate-btn').forEach(b => b.addEventListener('click', async () => {
    rateWrap.querySelectorAll('.rate-btn').forEach(x => x.disabled = true);
    await handleRate(b.dataset.r);
  }));
}

async function handleRate(rating) {
  const card = _studyQueue[_studyIdx];
  const isSubCard = card._clozeIndex !== undefined || card._occlusionIndex !== undefined;

  if (isSubCard && !card._isLastSub) {
    // Передаём худший рейтинг следующей суб-карточке
    if (_studyIdx + 1 < _studyQueue.length) {
      const next = _studyQueue[_studyIdx + 1];
      const pw = next._worstRating;
      if (!pw || RATING_ORDER[rating] < RATING_ORDER[pw]) next._worstRating = rating;
    }
    _studyIdx++; showStudyQuestion(); return;
  }

  const finalRating = (isSubCard && card._worstRating && RATING_ORDER[card._worstRating] < RATING_ORDER[rating]) ? card._worstRating : rating;
  try {
    await D.rateCard(card, _studyDeck, finalRating, Date.now() - _studyStartTs);
    _sessionReviewed++;
    if (finalRating === 'good' || finalRating === 'easy') _sessionCorrect++;
  } catch (e) { toast('Ошибка сохранения оценки', true); }

  _studyIdx++;
  showStudyQuestion();
}

$('#btn-show-answer').addEventListener('click', showStudyAnswer);
$('#btn-study-close').addEventListener('click', () => { showScreen('home'); });

function showSummary() {
  const elapsed = Math.round((Date.now() - _studyStartTs) / 1000);
  const mm = Math.floor(elapsed / 60), ss = elapsed % 60;
  $('#sum-count').textContent = _sessionReviewed;
  $('#sum-time').textContent = `${mm}:${ss.toString().padStart(2, '0')}`;
  $('#sum-accuracy').textContent = _sessionReviewed ? Math.round(_sessionCorrect / _sessionReviewed * 100) + '%' : '—%';
  $('#sum-goal').textContent = `${_sessionReviewed}/${_studyQueue.length + _sessionReviewed}`;
  $('#summary-title').textContent = _sessionCorrect / Math.max(1, _sessionReviewed) >= .8 ? 'Great Job!' : 'Keep Going!';
  $('#summary-sub').textContent = 'Нейронные связи укрепляются. ' + _sessionReviewed + ' карточек разобрано.';
  showScreen('summary');
}

$('#btn-summary-home').addEventListener('click', () => showScreen('home'));
$('#btn-summary-again').addEventListener('click', () => startStudySession(_studyDeck.id));

/* ══════════════════════════════════════════
   AI LAB
══════════════════════════════════════════ */
let _aiCards = [], _aiIdx = 0, _aiApproved = [];

async function renderAILab() {
  const sel = $('#ai-deck-select');
  sel.innerHTML = '<option value="">Загрузка…</option>';
  try { const decks = await D.listDecks(); sel.innerHTML = decks.map(d => `<option value="${attr(d.id)}">${esc(d.name)}</option>`).join(''); }
  catch (e) { sel.innerHTML = '<option value="">Ошибка</option>'; }
}

$$('#source-grid .source-btn').forEach(b => b.addEventListener('click', () => {
  $$('#source-grid .source-btn').forEach(x => x.classList.remove('on')); b.classList.add('on');
  if (b.dataset.src === 'pdf') $('#ai-pdf-input').click();
}));

$('#btn-generate').addEventListener('click', async () => {
  const src = ($('#source-grid .source-btn.on') || {}).dataset?.src || 'text';
  const prompt = $('#ai-prompt').value.trim();
  if (!prompt && src !== 'pdf') { toast('Введи тему или текст', true); return; }
  const aiCfg = { provider: cfg.provider, geminiKey: cfg.geminiKey, geminiModel: cfg.geminiModel, orKey: cfg.orKey, orModel: cfg.orModel, ollamaUrl: cfg.ollamaUrl, ollamaModel: cfg.ollamaModel };

  const sysPrompt = `Создай 10 карточек Anki на русском языке по теме: "${prompt}". Ответь ТОЛЬКО JSON-массивом без markdown: [{"front":"вопрос","back":"ответ"},...]`;
  toast('Генерирую карточки…');
  $('#btn-generate').disabled = true;
  try {
    const raw = await D.llmComplete(sysPrompt, null, aiCfg);
    const clean = raw.replace(/```json|```/g, '').trim();
    const m = clean.match(/\[[\s\S]*\]/);
    _aiCards = JSON.parse(m ? m[0] : clean);
    _aiIdx = 0; _aiApproved = [];
    $('#ai-preview-section').hidden = false;
    $('#ai-preview-status').textContent = `32 Cards queued`;
    showAIPreviewCard();
    toast(`Сгенерировано ${_aiCards.length} карточек`);
  } catch (e) { toast('Ошибка генерации: ' + (e.message || e), true); }
  $('#btn-generate').disabled = false;
});

function showAIPreviewCard() {
  if (_aiIdx >= _aiCards.length) {
    $('#ai-preview-card').innerHTML = '<div class="empty" style="padding:20px 0">Все карточки разобраны</div>';
    $('#ai-preview-status').textContent = `Одобрено: ${_aiApproved.length}`;
    return;
  }
  const card = _aiCards[_aiIdx];
  $('#ai-preview-front').textContent = card.front;
  $('#ai-preview-status').textContent = `${_aiIdx + 1} / ${_aiCards.length}`;
  // dots
  $('#ai-preview-dots').innerHTML = _aiCards.map((_, i) =>
    `<div class="preview-dot${i === _aiIdx ? ' on' : ''}"></div>`
  ).join('');
}

$('#btn-ai-discard').addEventListener('click', () => { _aiIdx++; showAIPreviewCard(); });
$('#btn-ai-approve').addEventListener('click', () => { _aiApproved.push(_aiCards[_aiIdx]); _aiIdx++; showAIPreviewCard(); });
$('#btn-ai-approve-all').addEventListener('click', async () => {
  const deckId = $('#ai-deck-select').value;
  if (!deckId) { toast('Выбери колоду', true); return; }
  const cards = [..._aiApproved, ..._aiCards.slice(_aiIdx)];
  if (!cards.length) { toast('Нечего импортировать', true); return; }
  try {
    const n = await D.bulkImportCards(deckId, cards.map(c => ({ front: c.front, back: c.back, tags: [] })));
    toast(`Импортировано ${n} карточек`);
    $('#ai-preview-section').hidden = true; _aiCards = []; _aiIdx = 0;
    renderHome();
  } catch (e) { toast('Ошибка импорта: ' + (e.message || e), true); }
});

/* ══════════════════════════════════════════
   ANALYTICS
══════════════════════════════════════════ */
async function renderAnalytics() {
  try {
    const s = await D.analyticsSummary(90);
    $('#an-total').textContent = s.totalCards.toLocaleString();
    $('#an-retention').textContent = s.retention + '%';
    $('#an-streak').textContent = s.streak + ' 🔥';
    $('#an-reviews').textContent = s.totalReviews.toLocaleString();

    // Maturity bars
    const total = Math.max(1, s.totalCards);
    const bars = [
      { label: 'Новые', val: s.maturity.new, cls: 'new' },
      { label: 'В изучении', val: s.maturity.learning + s.maturity.relearning, cls: 'learn' },
      { label: 'Закреплено (давно повторяются)', val: s.maturity.review, cls: 'review' },
    ];
    $('#an-maturity').innerHTML = bars.map(b => `<div class="mem-bar-wrap">
      <div class="mem-bar-head"><span>${b.label}</span><span class="mem-bar-val">${Math.round(b.val / total * 100)}%</span></div>
      <div class="progress-wrap"><div class="progress-bar" style="width:${Math.round(b.val / total * 100)}%;background:var(--c-${b.cls})"></div></div>
    </div>`).join('');

    // Heatmap 84 дня (12 недель)
    const days = []; const d = new Date(); d.setDate(d.getDate() - 83);
    for (let i = 0; i < 84; i++) { const k = d.toISOString().slice(0, 10); days.push({ k, n: s.heatmap[k] || 0 }); d.setDate(d.getDate() + 1); }
    const maxH = Math.max(1, ...Object.values(s.heatmap));
    $('#an-heatmap').innerHTML = days.map(x =>
      `<div class="heatmap-cell${x.n ? ' active' : ''}" title="${x.k}: ${x.n}" style="opacity:${x.n ? Math.min(1, .15 + x.n / maxH * .85) : .08}"></div>`
    ).join('');
  } catch (e) { toast('Ошибка аналитики: ' + (e.message || e), true); }
}

/* ══════════════════════════════════════════
   SETTINGS
══════════════════════════════════════════ */
function renderSettings() {
  $('#settings-email').textContent = cfg.sbEmail || '—';
  $('#settings-avatar').textContent = (cfg.sbEmail || '?')[0].toUpperCase();
  $('#s-new-day').value = cfg.newPerDay || 20;
  $('#s-new-val').textContent = cfg.newPerDay || 20;
  $('#s-rev-day').value = cfg.reviewPerDay || 200;
  $('#s-rev-val').textContent = cfg.reviewPerDay || 200;
  $$('.algo-chip').forEach(b => b.classList.toggle('on', b.dataset.alg === (cfg.algorithm || 'fsrs')));
  $('#s-provider').value = cfg.provider || 'gemini';
  $('#s-gemini-key').value = cfg.geminiKey || '';
  $('#s-or-key').value = cfg.orKey || '';
  $('#s-or-model').value = cfg.orModel || '';
  $('#s-ollama-url').value = cfg.ollamaUrl || '';
  $('#s-ollama-model').value = cfg.ollamaModel || '';
  $('#s-oled').checked = !!cfg.oled;
  $('#s-reduce-blur').checked = !!cfg.reduceBlur;
  updateProviderFields();
  updateAlgDesc();

  // Streak & goal
  D.analyticsSummary(7).then(s => {
    $('#s-streak').textContent = s.streak + ' 🔥';
    const pct = Math.round(Math.min(100, s.totalReviews / 7 * 10));
    $('#s-daily-goal').textContent = pct + '%';
  }).catch(() => {});
}

$('#s-new-day').addEventListener('input', () => { $('#s-new-val').textContent = $('#s-new-day').value; });
$('#s-rev-day').addEventListener('input', () => { $('#s-rev-val').textContent = $('#s-rev-day').value; });

function updateProviderFields() {
  const p = $('#s-provider').value;
  $('#s-gemini-group').hidden = p !== 'gemini';
  $('#s-or-group').hidden = p !== 'openrouter';
  $('#s-ollama-group').hidden = p !== 'ollama';
}
$('#s-provider').addEventListener('change', updateProviderFields);

const ALG_DESC = {
  fsrs: 'FSRS (Free Spaced Repetition Scheduler) — современная нейросетевая модель памяти. Подстраивается под твою статистику, обычно точнее SM-2.',
  sm2: 'SM-2 — классический алгоритм SuperMemo. Проще и предсказуемее, хорошо работает для небольших колод.',
};
function updateAlgDesc() { $('#s-alg-desc').textContent = ALG_DESC[$('.algo-chip.on')?.dataset?.alg || 'fsrs'] || ''; }
$$('.algo-chip').forEach(b => b.addEventListener('click', () => { $$('.algo-chip').forEach(x => x.classList.remove('on')); b.classList.add('on'); updateAlgDesc(); }));

$$('[data-accent]').forEach(b => b.addEventListener('click', () => { cfg.accent = b.dataset.accent; saveCfg(); toast('Акцент изменён'); }));
$('#s-oled').addEventListener('change', () => { cfg.oled = $('#s-oled').checked; saveCfg(); });
$('#s-reduce-blur').addEventListener('change', () => { cfg.reduceBlur = $('#s-reduce-blur').checked; saveCfg(); });

$('#s-save').addEventListener('click', () => {
  cfg.newPerDay = +$('#s-new-day').value;
  cfg.reviewPerDay = +$('#s-rev-day').value;
  cfg.algorithm = $('.algo-chip.on')?.dataset?.alg || 'fsrs';
  cfg.provider = $('#s-provider').value;
  cfg.geminiKey = $('#s-gemini-key').value.trim();
  cfg.orKey = $('#s-or-key').value.trim();
  cfg.orModel = $('#s-or-model').value.trim();
  cfg.ollamaUrl = $('#s-ollama-url').value.trim();
  cfg.ollamaModel = $('#s-ollama-model').value.trim();
  saveCfg();
  toast('Настройки сохранены');
});

$('#s-logout').addEventListener('click', async () => {
  if (!confirm('Выйти из аккаунта?')) return;
  try { await D.signOut(); } catch {}
  cfg = { ...cfg, sbUrl: '', sbKey: '' };
  saveCfg();
  location.reload();
});

/* ── START ── */
initApp().then(listenAuthChange).catch(e => console.error('Init error:', e));
