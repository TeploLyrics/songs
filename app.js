const $ = (selector) => document.querySelector(selector);
const editorPage = document.body.dataset.editor === 'true';
const libraryUrl = new URL('./', import.meta.url);
const state = {
  items: [], folderId: null, fileId: null, query: '',
  editor: null, uploads: new Map(), deletions: new Set(), originalPaths: new Set(),
  changed: false, saving: false, editMode: false, sortMode: 'order', editingId: null, assigningId: null, libraryTargetId: null,
};
let draggedItemId = null;
let noticeTimer = null;

const ui = {
  content: $('#content'), breadcrumb: $('#breadcrumb'), notice: $('#notice'),
  search: $('#search'), login: $('#login-dialog'), folder: $('#folder-dialog'), choice: $('#folder-choice-dialog'), library: $('#library-choice-dialog'), text: $('#text-dialog'),
};

function node(tag, className = '', text = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function uid() { return crypto.randomUUID(); }
function folders() { return state.items.filter((item) => item.type === 'folder').sort((a, b) => a.order - b.order); }
function songs() { return state.items.filter((item) => item.type === 'file').sort((a, b) => a.order - b.order); }
function nextOrder(type) { return Math.max(-1, ...state.items.filter((item) => item.type === type).map((item) => item.order)) + 1; }
function folderOrder(item, folderId) { return item.folderOrders?.[folderId] ?? item.order; }
function nextFolderOrder(folderId) { return Math.max(-1, ...songs().filter((item) => item.folderIds.includes(folderId)).map((item) => folderOrder(item, folderId))) + 1; }
function visibleItems() {
  if (state.folderId === null) return folders();
  if (state.folderId === 'all') return songs();
  return songs().filter((item) => item.folderIds.includes(state.folderId))
    .sort((a, b) => folderOrder(a, state.folderId) - folderOrder(b, state.folderId) || a.order - b.order);
}
function displayedItems() {
  const items = visibleItems();
  return state.folderId !== null && state.sortMode === 'alpha'
    ? items.sort((a, b) => a.name.localeCompare(b.name, 'ru', { sensitivity: 'base', numeric: true }))
    : items;
}
function itemById(id) { return state.items.find((item) => item.id === id); }
function fileType(name) { return name.toLowerCase().split('.').pop(); }
function itemIcon(item, className) {
  const icon = node('span', className);
  icon.innerHTML = item.type === 'folder'
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3z"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h9l3 3v15H6z"/><path d="M9 10h6M9 14h6M9 18h4"/></svg>';
  return icon;
}
function fileUrl(item) { return state.uploads.has(item.id) ? state.uploads.get(item.id).url : new URL(item.path, libraryUrl).href; }
function setNotice(message, error = false) {
  clearTimeout(noticeTimer);
  ui.notice.textContent = message;
  ui.notice.classList.toggle('error', error);
  ui.notice.hidden = !message;
  if (!error && (message.startsWith('Редактор подключён.') || message.startsWith('Сохранено в репозитории.'))) {
    noticeTimer = setTimeout(() => { if (ui.notice.textContent === message) setNotice(''); }, 5000);
  }
}
function markChanged() { state.changed = true; state.editMode = true; state.sortMode = 'order'; syncLocation(true); render(); }
function rememberOriginalFiles() { state.originalPaths = new Set(state.items.filter((item) => item.type === 'file').map((item) => item.path)); }
function folderName(id) { return id && itemById(id)?.name || 'Все песни'; }

function navigationUrl() {
  const url = new URL(location.href);
  url.searchParams.delete('folder'); url.searchParams.delete('song'); url.searchParams.delete('q'); url.searchParams.delete('sort');
  if (state.folderId) url.searchParams.set('folder', state.folderId);
  if (state.sortMode === 'alpha') url.searchParams.set('sort', 'alpha');
  if (state.query) url.searchParams.set('q', state.query);
  else if (state.fileId) url.searchParams.set('song', state.fileId);
  return url;
}
function syncLocation(replace = false) {
  const url = navigationUrl();
  if (url.href !== location.href) history[replace ? 'replaceState' : 'pushState'](null, '', url);
}
function restoreLocation() {
  const params = new URL(location.href).searchParams;
  const query = params.get('q')?.trim() || '';
  state.sortMode = params.get('sort') === 'alpha' ? 'alpha' : 'order';
  const requestedFolder = params.get('folder');
  const folderId = requestedFolder === 'all' || itemById(requestedFolder)?.type === 'folder' ? requestedFolder : null;
  const requestedSong = itemById(params.get('song'));
  state.query = query; ui.search.value = query;
  state.fileId = query ? null : requestedSong?.type === 'file' ? requestedSong.id : null;
  state.folderId = folderId;
  if (state.fileId && (!state.folderId || state.folderId !== 'all' && !requestedSong.folderIds.includes(state.folderId))) state.folderId = 'all';
  render();
}

function validateIndex(data) {
  if (![1, 2].includes(data?.version) || !Array.isArray(data.items)) throw new Error('Неверный формат index.json');
  const ids = new Set();
  for (const item of data.items) {
    if (!item || !['folder', 'file'].includes(item.type) || typeof item.id !== 'string' ||
      typeof item.name !== 'string' || typeof item.order !== 'number' || ids.has(item.id)) {
      throw new Error('Неверная запись в index.json');
    }
    if (item.type === 'file' && (typeof item.path !== 'string' || !/^songs\/[a-zA-Z0-9._-]+$/.test(item.path))) {
      throw new Error('Неверный путь файла в index.json');
    }
    ids.add(item.id);
  }
  const folderIds = new Set(data.items.filter((item) => item.type === 'folder').map((item) => item.id));
  for (const item of data.items) {
    if (item.type === 'folder') { item.parentId = null; continue; }
    const memberships = Array.isArray(item.folderIds) ? item.folderIds : item.parentId ? [item.parentId] : [];
    if (!memberships.every((id) => typeof id === 'string')) throw new Error('Неверные папки песни в index.json');
    item.folderIds = [...new Set(memberships)].filter((id) => folderIds.has(id));
    const savedOrders = item.folderOrders && typeof item.folderOrders === 'object' && !Array.isArray(item.folderOrders) ? item.folderOrders : {};
    item.folderOrders = Object.fromEntries(item.folderIds.map((id) => [id, Number.isFinite(savedOrders[id]) ? savedOrders[id] : item.order]));
    delete item.parentId;
  }
  return data.items;
}

async function loadPublicIndex() {
  try {
    const response = await fetch(new URL('index.json', libraryUrl), { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.items = validateIndex(await response.json());
    rememberOriginalFiles();
    restoreLocation();
  } catch (error) {
    setNotice(`Не удалось открыть index.json: ${error.message}`, true);
  }
}

function openFolder(id = null) {
  state.folderId = id; state.fileId = null; state.query = ''; ui.search.value = '';
  syncLocation();
  render();
}
function openFile(id) {
  const item = itemById(id); if (!item) return;
  state.fileId = id;
  if (!state.folderId || state.folderId === 'all' || !item.folderIds.includes(state.folderId)) state.folderId = 'all';
  state.query = ''; ui.search.value = '';
  syncLocation();
  render();
}

function renderBreadcrumb() {
  ui.breadcrumb.replaceChildren();
  const home = node('button', '', 'Главная'); home.onclick = () => openFolder(); ui.breadcrumb.append(home);
  if (state.folderId) {
    ui.breadcrumb.append(node('span', 'separator', '/'));
    const folder = node('button', '', folderName(state.folderId)); folder.onclick = () => openFolder(state.folderId); ui.breadcrumb.append(folder);
  }
  if (state.fileId) { ui.breadcrumb.append(node('span', 'separator', '/')); ui.breadcrumb.append(node('strong', '', itemById(state.fileId)?.name || 'Файл')); }
}

function moveItem(dragId, targetId, after) {
  if (state.saving) return;
  const source = itemById(dragId), target = itemById(targetId);
  const visible = visibleItems();
  if (!source || !target || source.id === target.id || source.type !== target.type || !visible.includes(source) || !visible.includes(target)) return;
  const reordered = visible.filter((item) => item.id !== source.id);
  const position = reordered.findIndex((item) => item.id === target.id) + (after ? 1 : 0);
  reordered.splice(position, 0, source);
  if (source.type === 'file' && state.folderId !== 'all' && state.folderId !== null) {
    reordered.forEach((item, index) => { item.folderOrders[state.folderId] = index; });
    markChanged(); return;
  }
  const all = source.type === 'folder' ? folders() : songs();
  const visibleIds = new Set(visible.map((item) => item.id));
  let next = 0;
  all.forEach((item, index) => { if (visibleIds.has(item.id)) all[index] = reordered[next++]; });
  all.forEach((item, index) => { item.order = index; });
  markChanged();
}

function moveByStep(id, step) {
  const ordered = visibleItems(), index = ordered.findIndex((entry) => entry.id === id);
  const target = ordered[index + step]; if (target) moveItem(id, target.id, step > 0);
}

function deleteItem(id) {
  if (!state.editor || !state.editMode || state.saving) return;
  const item = itemById(id); if (!item) return;
  if (item.type === 'folder') {
    if (!confirm(`Удалить папку «${item.name}»? Песни останутся в «Все песни» и других папках.`)) return;
    for (const song of songs()) {
      song.folderIds = song.folderIds.filter((folderId) => folderId !== id);
      delete song.folderOrders[id];
    }
    state.items = state.items.filter((entry) => entry.id !== id);
  } else if (state.folderId !== 'all' && state.folderId !== null) {
    if (!confirm(`Убрать «${item.name}» из этой папки? В остальных папках песня останется.`)) return;
    item.folderIds = item.folderIds.filter((folderId) => folderId !== state.folderId);
    delete item.folderOrders[state.folderId];
  } else {
    if (!confirm(`Удалить «${item.name}» из библиотеки и всех папок?`)) return;
    const upload = state.uploads.get(item.id);
    if (upload) { URL.revokeObjectURL(upload.url); state.uploads.delete(item.id); }
    if (state.originalPaths.has(item.path)) state.deletions.add(item.path);
    state.items = state.items.filter((entry) => entry.id !== id);
    if (state.fileId === id) state.fileId = null;
  }
  markChanged();
}

function openFolderChoice(id) {
  if (!state.editor || state.saving || !folders().length) return;
  const item = itemById(id); if (!item || item.type !== 'file') return;
  state.assigningId = id;
  $('#folder-choice-name').textContent = item.name;
  const list = $('#folder-choice-list'); list.replaceChildren();
  for (const folder of folders()) {
    const label = node('label', 'folder-choice-option');
    const checkbox = node('input'); checkbox.type = 'checkbox'; checkbox.value = folder.id; checkbox.checked = item.folderIds.includes(folder.id);
    label.append(checkbox, node('span', '', folder.name)); list.append(label);
  }
  ui.choice.showModal();
  list.querySelector('input')?.focus();
}

async function applyFolderChoice(event) {
  event.preventDefault();
  const item = itemById(state.assigningId);
  if (!item || item.type !== 'file') { ui.choice.close(); return; }
  const selected = [...$('#folder-choice-list').querySelectorAll('input:checked')].map((input) => input.value);
  const valid = new Set(folders().map((folder) => folder.id));
  if (!selected.every((id) => valid.has(id))) return;
  ui.choice.close(); state.assigningId = null;
  if (selected.length === item.folderIds.length && selected.every((id) => item.folderIds.includes(id))) return;
  for (const id of item.folderIds) if (!selected.includes(id)) delete item.folderOrders[id];
  for (const id of selected) if (!item.folderIds.includes(id)) item.folderOrders[id] = nextFolderOrder(id);
  item.folderIds = selected;
  if (state.folderId !== 'all' && !selected.includes(state.folderId)) { state.folderId = 'all'; syncLocation(true); }
  markChanged();
  if (!await save()) openFolder('all');
}

function filterLibraryChoices() {
  const query = $('#library-choice-search').value.trim().toLocaleLowerCase('ru');
  let visible = 0;
  for (const option of $('#library-choice-list').children) {
    option.hidden = !option.dataset.name.includes(query);
    if (!option.hidden) visible++;
  }
  $('#library-choice-empty').hidden = !!visible;
  $('#library-choice-submit').disabled = !$('#library-choice-list input:checked');
}

function openLibraryChoice() {
  const folderId = state.folderId;
  if (!state.editor || state.saving || !folderId || folderId === 'all' || itemById(folderId)?.type !== 'folder') return;
  const candidates = songs().filter((song) => !song.folderIds.includes(folderId));
  if (!candidates.length) return;
  state.libraryTargetId = folderId;
  $('#library-choice-search').value = '';
  const list = $('#library-choice-list'); list.replaceChildren();
  for (const song of candidates.sort((a, b) => a.name.localeCompare(b.name, 'ru', { sensitivity: 'base', numeric: true }))) {
    const label = node('label', 'library-choice-option'); label.dataset.name = song.name.toLocaleLowerCase('ru');
    const checkbox = node('input'); checkbox.type = 'checkbox'; checkbox.value = song.id;
    label.append(checkbox, node('span', '', song.name)); list.append(label);
  }
  filterLibraryChoices();
  ui.library.showModal();
  $('#library-choice-search').focus();
}

async function applyLibraryChoice(event) {
  event.preventDefault();
  const folderId = state.libraryTargetId;
  if (!state.editor || state.saving || itemById(folderId)?.type !== 'folder') return;
  const selected = [...$('#library-choice-list').querySelectorAll('input:checked')].map((input) => input.value);
  if (!selected.length) return;
  let order = nextFolderOrder(folderId), added = 0;
  for (const id of selected) {
    const song = itemById(id);
    if (!song || song.type !== 'file' || song.folderIds.includes(folderId)) continue;
    song.folderIds.push(folderId);
    song.folderOrders[folderId] = order++;
    added++;
  }
  ui.library.close(); state.libraryTargetId = null;
  if (!added) return;
  markChanged();
  await save();
}

function itemCard(item, fixed = false) {
  const rowLayout = state.folderId !== null && item.type === 'file';
  const card = node('div', 'item-card' + (rowLayout ? ' file-row' : ''));
  const open = node('button', 'card-open'); open.type = 'button';
  open.onclick = () => item.type === 'folder' ? openFolder(item.id) : openFile(item.id);
  open.append(itemIcon(item, 'card-icon' + (item.type === 'file' ? ' file' : '')), node('strong', '', item.name));
  if (item.type === 'folder') {
    const count = item.id === 'all' ? songs().length : songs().filter((song) => song.folderIds.includes(item.id)).length;
    open.append(node('small', '', countLabel(count, ['песня', 'песни', 'песен'])));
  }
  card.append(open);
  if (state.editor && state.editMode && !state.saving && !fixed) {
    const actions = node('div', 'card-actions');
    if (state.folderId === null || state.sortMode === 'order') {
      for (const [symbol, step, title] of [['↑', -1, 'Выше'], ['↓', 1, 'Ниже']]) {
        const button = node('button', '', symbol); button.type = 'button'; button.title = title;
        button.setAttribute('aria-label', `${title}: ${item.name}`); button.onclick = () => moveByStep(item.id, step);
        actions.append(button);
      }
      card.draggable = true;
    }
    const remove = node('button', 'delete-button', '×'); remove.type = 'button'; remove.title = 'Удалить';
    remove.setAttribute('aria-label', `Удалить: ${item.name}`); remove.onclick = () => deleteItem(item.id);
    actions.append(remove); card.append(actions);
    if (card.draggable) {
      card.ondragstart = (event) => { draggedItemId = item.id; event.dataTransfer.setData('text/plain', item.id); event.dataTransfer.effectAllowed = 'move'; card.classList.add('dragging'); };
      card.ondragend = () => { draggedItemId = null; card.classList.remove('dragging'); };
      card.ondragover = (event) => {
        if (!draggedItemId || draggedItemId === item.id || !visibleItems().some((entry) => entry.id === draggedItemId)) return;
        event.preventDefault();
        const bounds = card.getBoundingClientRect();
        const after = rowLayout ? event.clientY > bounds.top + bounds.height / 2 : event.clientX > bounds.left + bounds.width / 2;
        card.classList.toggle('drop-after', after); card.classList.toggle('drop-before', !after);
      };
      card.ondragleave = () => card.classList.remove('drop-after', 'drop-before');
      card.ondrop = (event) => { event.preventDefault(); const after = card.classList.contains('drop-after'); card.classList.remove('drop-after', 'drop-before'); moveItem(draggedItemId, item.id, after); draggedItemId = null; };
    }
  }
  return card;
}

function countLabel(count, forms) {
  const mod100 = count % 100, mod10 = count % 10;
  return `${count} ${mod100 >= 11 && mod100 <= 14 ? forms[2] : mod10 === 1 ? forms[0] : mod10 >= 2 && mod10 <= 4 ? forms[1] : forms[2]}`;
}

function renderFolder() {
  if (state.folderId === null) {
    const grid = node('div', 'items-grid');
    const all = { id: 'all', type: 'folder', name: 'Все песни' };
    grid.append(itemCard(all, true));
    for (const folder of folders()) grid.append(itemCard(folder));
    ui.content.append(grid); return;
  }
  const items = displayedItems();
  if (!items.length) {
    const empty = node('div', 'empty-state');
    empty.append(node('div', 'empty-icon', '♫'), node('h2', '', 'Здесь пока пусто'), node('p', '', state.editor ? 'Добавьте файлы с текстами в эту папку.' : 'Тексты появятся здесь после добавления.'));
    ui.content.append(empty); return;
  }
  const list = node('div', 'items-list');
  for (const item of items) list.append(itemCard(item));
  ui.content.append(list);
}

function renderSortControl() {
  const container = $('#sort-container');
  container.hidden = state.folderId === null || !!state.fileId || !!state.query;
  container.replaceChildren();
  if (container.hidden) return;
  const switcher = node('div', 'sort-switch'); switcher.setAttribute('role', 'group'); switcher.setAttribute('aria-label', 'Сортировка песен');
  for (const [mode, label] of [['order', 'По порядку'], ['alpha', 'По алфавиту']]) {
    const button = node('button', state.sortMode === mode ? 'active' : '');
    button.append(node('span', 'sort-label-full', label), node('span', 'sort-label-mobile', mode === 'order' ? 'Порядок' : 'А–Я'));
    button.type = 'button'; button.setAttribute('aria-pressed', String(state.sortMode === mode));
    button.setAttribute('aria-label', label);
    button.onclick = () => { state.sortMode = mode; syncLocation(true); render(); };
    switcher.append(button);
  }
  container.append(switcher);
}

function escapeHtml(value) { return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]); }
function inlineMarkdown(value) {
  let html = escapeHtml(value);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
    const decoded = url.replace(/&amp;/g, '&');
    if (!/^(https?:\/\/|mailto:|#)/i.test(decoded)) return label;
    return `<a href="${escapeHtml(decoded)}" rel="noopener noreferrer" target="_blank">${label}</a>`;
  });
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return html;
}
function markdown(value) {
  const lines = value.replace(/\r\n?/g, '\n').split('\n');
  let html = '', list = '', code = false, paragraph = [], quote = [], blankLine = false;
  const closeParagraph = () => { if (paragraph.length) { html += `<p>${paragraph.map(inlineMarkdown).join('<br>')}</p>`; paragraph = []; } };
  const closeList = () => { if (list) { html += `</${list}>`; list = ''; } };
  const closeQuote = () => { if (quote.length) { html += `<blockquote>${quote.map(inlineMarkdown).join('<br>')}</blockquote>`; quote = []; } };
  const closeBlocks = () => { closeParagraph(); closeList(); closeQuote(); };
  for (const line of lines) {
    if (!code && !line.trim()) { closeBlocks(); blankLine = !!html; continue; }
    if (blankLine && html) { html += '<div class="markdown-gap" aria-hidden="true"></div>'; blankLine = false; }
    if (/^```/.test(line)) { closeBlocks(); html += code ? '</code></pre>' : '<pre><code>'; code = !code; continue; }
    if (code) { html += escapeHtml(line) + '\n'; continue; }
    const match = line.match(/^(#{1,3})\s+(.+)$/);
    if (match) { closeBlocks(); const level = match[1].length; html += `<h${level}>${inlineMarkdown(match[2])}</h${level}>`; continue; }
    const bullet = line.match(/^\s*[-*+]\s+(.+)$/), numbered = line.match(/^\s*\d+\.\s+(.+)$/);
    if (bullet || numbered) { closeParagraph(); closeQuote(); const next = bullet ? 'ul' : 'ol'; if (list !== next) { closeList(); html += `<${next}>`; list = next; } html += `<li>${inlineMarkdown((bullet || numbered)[1])}</li>`; continue; }
    if (/^>\s?/.test(line)) { closeParagraph(); closeList(); quote.push(line.replace(/^>\s?/, '')); continue; }
    closeList(); closeQuote(); paragraph.push(line);
  }
  closeBlocks(); if (code) html += '</code></pre>';
  return html;
}

function showTextTab(preview) {
  $('#text-content').hidden = preview;
  $('#text-preview').hidden = !preview;
  for (const [selector, active] of [['#text-tab-write', !preview], ['#text-tab-preview', preview]]) {
    $(selector).classList.toggle('active', active);
    $(selector).setAttribute('aria-pressed', String(active));
  }
  if (preview) {
    const output = $('#text-preview'), content = $('#text-content').value;
    if ($('#text-format').value === 'md') output.innerHTML = markdown(content);
    else output.textContent = content;
  }
}

async function openTextEditor(id = null) {
  if (!state.editor || state.saving) return;
  const item = id ? itemById(id) : null;
  if (id && (!item || !['txt', 'md'].includes(fileType(item.name)))) return;
  state.editingId = id;
  $('#text-name').value = item ? item.name : '';
  $('#text-name').readOnly = !!item;
  $('#text-format').value = item ? fileType(item.name) : 'md';
  $('#text-format').disabled = !!item;
  $('#text-content').value = '';
  $('#text-dialog-title').textContent = item ? 'Редактировать текст' : 'Новый текст';
  $('#text-submit').textContent = item ? 'Сохранить текст' : 'Добавить текст';
  $('#text-submit').disabled = !!item;
  $('#text-error').hidden = true;
  showTextTab(false);
  ui.text.showModal();
  if (!item) { $('#text-name').focus(); return; }
  try {
    let content;
    if (state.uploads.has(id)) content = await state.uploads.get(id).file.text();
    else {
      const source = await github(`${basePath()}/contents/${item.path}?ref=${encodeURIComponent(state.editor.branch)}`);
      content = decodeBase64(source.content);
    }
    if (ui.text.open && state.editingId === id) { $('#text-content').value = content; $('#text-submit').disabled = false; }
  } catch (error) {
    if (ui.text.open && state.editingId === id) { $('#text-error').textContent = `Не удалось открыть текст: ${error.message}`; $('#text-error').hidden = false; }
  }
}

async function stageText(event) {
  event.preventDefault();
  if (!state.editor || state.saving || $('#text-submit').disabled) return;
  const content = $('#text-content').value;
  const name = $('#text-name').value.trim().replace(/\.(txt|md)$/i, '').trim();
  if (!name || !content.trim()) { $('#text-error').textContent = 'Введите название и текст песни.'; $('#text-error').hidden = false; return; }
  const id = state.editingId || uid();
  const filename = state.editingId ? itemById(id).name : `${name}.${$('#text-format').value}`;
  const file = new File([content], filename, { type: fileType(filename) === 'md' ? 'text/markdown' : 'text/plain' });
  if (!state.editingId) {
    const folderId = state.folderId && state.folderId !== 'all' ? state.folderId : null;
    state.items.push({ id, type: 'file', name: filename, path: `songs/${id}-${safeFilename(filename)}`, folderIds: folderId ? [folderId] : [], folderOrders: folderId ? { [folderId]: nextFolderOrder(folderId) } : {}, order: nextOrder('file') });
  }
  const previous = state.uploads.get(id);
  if (previous) URL.revokeObjectURL(previous.url);
  state.uploads.set(id, { file, url: URL.createObjectURL(file) });
  ui.text.close(); state.editingId = null;
  state.changed = true; state.editMode = true; openFile(id);
  if (!await save()) openFolder(state.folderId);
}

async function renderFile() {
  const item = itemById(state.fileId); if (!item) return;
  const id = item.id, url = fileUrl(item), type = fileType(item.name);
  const viewer = node('div', 'viewer');
  const documentView = node('div', 'document'); viewer.append(documentView); ui.content.append(viewer);
  const ordered = displayedItems(), position = ordered.findIndex((song) => song.id === id);
  if (position >= 0 && ordered.length > 1) {
    const navigation = node('nav', 'song-navigation');
    navigation.setAttribute('aria-label', 'Переключение между песнями');
    const controls = node('div', 'song-navigation-controls');
    for (const [step, path, label] of [[-1, 'M15 18l-6-6 6-6', 'Предыдущая песня'], [1, 'M9 18l6-6-6-6', 'Следующая песня']]) {
      const neighbor = ordered[position + step];
      const button = node('button'); button.type = 'button'; button.disabled = !neighbor;
      button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
      button.title = neighbor ? `${label}: ${neighbor.name}` : step < 0 ? 'Это первая песня' : 'Это последняя песня';
      button.setAttribute('aria-label', button.title);
      if (neighbor) button.onclick = () => { openFile(neighbor.id); window.scrollTo(0, 0); };
      controls.append(button);
    }
    navigation.append(controls);
    viewer.prepend(navigation);
  }
  const loading = node('div', 'document-loading'); loading.setAttribute('role', 'status');
  loading.append(node('span', '', 'Загрузка файла…'));
  documentView.append(loading);
  if (type === 'pdf') {
    const frame = node('iframe', 'document-pdf'); frame.title = `PDF: ${item.name}`;
    frame.onload = () => { if (state.fileId === id) loading.remove(); };
    frame.onerror = () => { if (state.fileId === id) documentView.replaceChildren(node('div', 'document-text', 'Не удалось загрузить PDF.')); };
    frame.src = url; documentView.append(frame); return;
  }
  try {
    let text;
    if (state.editor && !state.uploads.has(id)) {
      const source = await github(`${basePath()}/contents/${item.path}?ref=${encodeURIComponent(state.editor.branch)}`);
      text = decodeBase64(source.content);
    } else {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      text = await response.text();
    }
    if (state.fileId !== id) return;
    const body = node('div', 'document-text' + (type === 'md' ? ' document-markdown' : ''));
    if (type === 'md') body.innerHTML = markdown(text); else body.textContent = text;
    documentView.replaceChildren(body);
  } catch (error) {
    if (state.fileId === id) documentView.replaceChildren(node('div', 'document-text', `Не удалось загрузить файл: ${error.message}`));
  }
}

function renderSearch() {
  const available = state.folderId && state.folderId !== 'all'
    ? songs().filter((item) => item.folderIds.includes(state.folderId)) : songs();
  const results = available.filter((item) => item.name.toLocaleLowerCase().includes(state.query.toLocaleLowerCase()));
  if (!results.length) { const empty = node('div', 'empty-state'); empty.append(node('div', 'empty-icon', '⌕'), node('h2', '', 'Ничего не найдено'), node('p', '', 'Попробуйте другое название файла.')); ui.content.append(empty); return; }
  const list = node('div', 'result-list');
  for (const item of results) {
    const row = node('button', 'result-row'); row.type = 'button'; row.onclick = () => openFile(item.id);
    const details = node('span'); details.append(node('strong', '', item.name), node('small', '', item.folderIds.length ? item.folderIds.map(folderName).join(' · ') : 'Все песни'));
    row.append(itemIcon(item, 'item-icon'), details, node('span', 'arrow', '→')); list.append(row);
  }
  ui.content.append(list);
}

function render() {
  $('#admin-actions').hidden = !editorPage;
  $('#mode-badge').hidden = !editorPage;
  $('#search-strip').hidden = !!state.fileId;
  const currentFile = itemById(state.fileId);
  const libraryView = !state.fileId && !state.query;
  $('#new-folder').hidden = !libraryView || state.folderId !== null;
  $('#new-text').hidden = !libraryView || state.folderId === null;
  const addFromLibrary = $('#add-from-library');
  addFromLibrary.hidden = !libraryView || !state.folderId || state.folderId === 'all';
  addFromLibrary.disabled = !state.editor || state.saving || !songs().some((song) => !song.folderIds.includes(state.folderId));
  addFromLibrary.title = addFromLibrary.disabled && state.editor ? 'Все песни уже в этой папке' : '';
  $('#add-files').hidden = !libraryView || state.folderId === null;
  for (const selector of ['#new-folder', '#new-text', '#add-files']) $(selector).disabled = !state.editor || state.saving;
  const edit = $('#edit-text');
  edit.disabled = !state.editor || state.saving || (state.fileId ? !currentFile || !['txt', 'md'].includes(fileType(currentFile.name)) : !!state.query && !state.editMode);
  edit.textContent = state.fileId || !state.editMode ? '✎ Редактировать' : '✓ Сохранить';
  edit.className = !state.fileId && state.editMode ? 'primary-button' : 'secondary-button';
  const addToFolder = $('#add-to-folder');
  addToFolder.hidden = !state.fileId;
  addToFolder.disabled = !state.editor || !currentFile || !folders().length || state.saving;
  addToFolder.title = folders().length ? 'Выбрать папки для песни' : 'Сначала создайте папку';
  $('#admin-button').textContent = state.editor ? 'Отключить GitHub' : 'Подключить GitHub';
  const draft = $('#draft-count');
  draft.textContent = !state.editor ? 'Подключите репозиторий для изменений.' : state.saving ? 'Сохранение…' : state.changed ? 'Есть несохранённые изменения.' : state.editMode ? 'Можно менять порядок и удалять элементы.' : '';
  draft.hidden = !draft.textContent;
  renderBreadcrumb(); renderSortControl(); ui.content.replaceChildren();
  if (state.query) renderSearch(); else if (state.fileId) renderFile(); else renderFolder();
}

function inferRepo() {
  const host = location.hostname.toLowerCase();
  if (!host.endsWith('.github.io')) return { owner: '', repo: '' };
  const owner = host.slice(0, -'.github.io'.length);
  const firstPath = location.pathname.split('/').filter(Boolean)[0];
  const repo = !firstPath || firstPath === 'editor' ? `${owner}.github.io` : firstPath;
  return { owner, repo };
}
async function github(path, options = {}) {
  const response = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', Authorization: `Bearer ${state.editor.token}`, 'X-GitHub-Api-Version': '2022-11-28', ...options.headers },
  });
  if (!response.ok) {
    let detail = ''; try { detail = (await response.json()).message || ''; } catch { /* ignore */ }
    throw new Error(`${detail || 'Ошибка GitHub'} (HTTP ${response.status})`);
  }
  return response.status === 204 ? null : response.json();
}
function basePath() { const { owner, repo } = state.editor; return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`; }
function decodeBase64(value) {
  const binary = atob(value.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}
async function connect(event) {
  event.preventDefault();
  const owner = $('#repo-owner').value.trim(), repo = $('#repo-name').value.trim(), token = $('#repo-token').value.trim();
  const errorBox = $('#login-error'); errorBox.hidden = true;
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) { errorBox.textContent = 'Проверьте имя владельца и репозитория.'; errorBox.hidden = false; return; }
  $('#connect-button').disabled = true;
  state.editor = { owner, repo, token, branch: '' };
  try {
    const repository = await github(basePath()); state.editor.branch = repository.default_branch;
    const index = await github(`${basePath()}/contents/index.json?ref=${encodeURIComponent(state.editor.branch)}`);
    state.editor.indexSha = index.sha;
    state.items = validateIndex(JSON.parse(decodeBase64(index.content)));
    rememberOriginalFiles(); state.deletions.clear();
    state.fileId = null; state.folderId = null; state.changed = false; state.editMode = false;
    ui.login.close(); $('#repo-token').value = '';
    sessionStorage.setItem('teplo-editor', JSON.stringify(state.editor));
    setNotice('Редактор подключён. Изменения появятся на сайте после сохранения и обновления GitHub Pages.');
    restoreLocation();
  } catch (error) { state.editor = null; errorBox.textContent = error.message; errorBox.hidden = false; }
  finally { $('#connect-button').disabled = false; }
}
function disconnect() {
  if (state.changed && !confirm('Есть несохранённые изменения. Выйти из редактора?')) return;
  for (const upload of state.uploads.values()) URL.revokeObjectURL(upload.url);
  state.uploads.clear(); state.deletions.clear(); state.editor = null; state.changed = false; state.editMode = false; state.fileId = null; state.folderId = null;
  sessionStorage.removeItem('teplo-editor'); setNotice(''); loadPublicIndex(); render();
}
function safeFilename(name) {
  const ext = fileType(name);
  const stem = name.slice(0, -(ext.length + 1)).normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'text';
  return `${stem}.${ext}`;
}
function addFiles(files) {
  if (!state.editor || state.saving) return;
  let added = 0;
  for (const file of files) {
    if (!/\.(pdf|txt|md)$/i.test(file.name)) continue;
    const id = uid();
    const folderId = state.folderId && state.folderId !== 'all' ? state.folderId : null;
    state.items.push({ id, type: 'file', name: file.name, path: `songs/${id}-${safeFilename(file.name)}`, folderIds: folderId ? [folderId] : [], folderOrders: folderId ? { [folderId]: nextFolderOrder(folderId) } : {}, order: nextOrder('file') });
    state.uploads.set(id, { file, url: URL.createObjectURL(file) }); added++;
  }
  if (!added) { setNotice('Поддерживаются только файлы PDF, TXT и MD.', true); return; }
  setNotice(`Добавлено файлов: ${added}. Сохраните изменения, чтобы они появились в репозитории.`);
  markChanged();
}
function bytesToBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return btoa(binary);
}
async function save() {
  if (!state.editor || !state.changed || state.saving) return false;
  state.saving = true; render(); setNotice('Сохранение в GitHub…');
  try {
    const base = basePath(), branch = state.editor.branch;
    const latestIndex = await github(`${base}/contents/index.json?ref=${encodeURIComponent(branch)}`);
    if (state.editor.indexSha && latestIndex.sha !== state.editor.indexSha) {
      throw new Error('index.json изменился в репозитории. Обновите страницу перед повторным сохранением');
    }
    const ref = await github(`${base}/git/ref/heads/${encodeURIComponent(branch)}`);
    const head = await github(`${base}/git/commits/${ref.object.sha}`);
    const entries = [];
    for (const [id, upload] of state.uploads) {
      const item = itemById(id);
      if (!item) continue;
      const blob = await github(`${base}/git/blobs`, { method: 'POST', body: JSON.stringify({ content: bytesToBase64(new Uint8Array(await upload.file.arrayBuffer())), encoding: 'base64' }) });
      entries.push({ path: item.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    for (const path of state.deletions) entries.push({ path, mode: '100644', type: 'blob', sha: null });
    const indexText = JSON.stringify({ version: 2, items: state.items }, null, 2) + '\n';
    const indexBlob = await github(`${base}/git/blobs`, { method: 'POST', body: JSON.stringify({ content: indexText, encoding: 'utf-8' }) });
    entries.push({ path: 'index.json', mode: '100644', type: 'blob', sha: indexBlob.sha });
    const tree = await github(`${base}/git/trees`, { method: 'POST', body: JSON.stringify({ base_tree: head.tree.sha, tree: entries }) });
    const commit = await github(`${base}/git/commits`, { method: 'POST', body: JSON.stringify({ message: 'Update song library', tree: tree.sha, parents: [ref.object.sha] }) });
    await github(`${base}/git/refs/heads/${encodeURIComponent(branch)}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: false }) });
    state.editor.indexSha = indexBlob.sha;
    sessionStorage.setItem('teplo-editor', JSON.stringify(state.editor));
    for (const upload of state.uploads.values()) URL.revokeObjectURL(upload.url);
    state.uploads.clear(); state.deletions.clear(); rememberOriginalFiles();
    state.changed = false; state.editMode = false;
    setNotice('Сохранено в репозитории. GitHub Pages обновит сайт через несколько минут.');
    return true;
  } catch (error) { setNotice(`Не удалось сохранить: ${error.message}. Изменения остались в редакторе.`, true); return false; }
  finally { state.saving = false; render(); }
}

$('#home-button').onclick = () => openFolder();
ui.search.oninput = () => {
  const wasSearching = !!state.query;
  state.query = ui.search.value.trim(); state.fileId = null;
  syncLocation(wasSearching);
  render();
};
window.addEventListener('popstate', restoreLocation);
document.addEventListener('keydown', (event) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); if (state.fileId) openFolder(state.folderId); ui.search.focus(); } });
function openLogin() {
  const inferred = inferRepo(); $('#repo-owner').value = inferred.owner; $('#repo-name').value = inferred.repo;
  $('#login-error').hidden = true; ui.login.showModal();
}
$('#admin-button').onclick = () => state.editor ? disconnect() : openLogin();
$('#close-dialog').onclick = () => ui.login.close();
$('#login-form').onsubmit = connect;
function showNewFolderDialog() { $('#folder-name').value = ''; ui.folder.showModal(); $('#folder-name').focus(); }
$('#new-folder').onclick = showNewFolderDialog;
$('#new-text').onclick = () => openTextEditor();
$('#add-from-library').onclick = openLibraryChoice;
$('#add-files').onclick = () => $('#file-input').click();
$('#edit-text').onclick = async () => {
  if (state.fileId) { openTextEditor(state.fileId); return; }
  if (!state.editMode) { state.editMode = true; state.sortMode = 'order'; syncLocation(true); render(); return; }
  if (!state.changed) { state.editMode = false; render(); return; }
  await save();
};
$('#add-to-folder').onclick = () => openFolderChoice(state.fileId);
$('#close-text-dialog').onclick = () => { ui.text.close(); state.editingId = null; };
$('#text-tab-write').onclick = () => showTextTab(false);
$('#text-tab-preview').onclick = () => showTextTab(true);
$('#text-format').onchange = () => { if (!$('#text-preview').hidden) showTextTab(true); };
$('#text-form').onsubmit = stageText;
$('#close-folder-dialog').onclick = () => ui.folder.close();
$('#close-folder-choice').onclick = () => ui.choice.close();
$('#folder-choice-form').onsubmit = applyFolderChoice;
ui.choice.addEventListener('close', () => { state.assigningId = null; });
$('#close-library-choice').onclick = () => ui.library.close();
$('#library-choice-search').oninput = filterLibraryChoices;
$('#library-choice-list').onchange = filterLibraryChoices;
$('#library-choice-form').onsubmit = applyLibraryChoice;
ui.library.addEventListener('close', () => { state.libraryTargetId = null; });
$('#folder-form').onsubmit = (event) => {
  event.preventDefault(); if (!state.editor || state.saving) return;
  const name = $('#folder-name').value.trim(); if (!name) return;
  state.items.push({ id: uid(), type: 'folder', name, parentId: null, order: nextOrder('folder') });
  ui.folder.close(); markChanged();
};
$('#file-input').onchange = (event) => { addFiles(event.target.files); event.target.value = ''; };

const savedEditor = editorPage ? sessionStorage.getItem('teplo-editor') : null;
if (savedEditor) {
  try { const editor = JSON.parse(savedEditor); if (editor.owner && editor.repo && editor.token && editor.branch) state.editor = editor; }
  catch { sessionStorage.removeItem('teplo-editor'); }
}
if (state.editor) {
  github(`${basePath()}/contents/index.json?ref=${encodeURIComponent(state.editor.branch)}`)
    .then((index) => { state.editor.indexSha = index.sha; state.items = validateIndex(JSON.parse(decodeBase64(index.content))); rememberOriginalFiles(); restoreLocation(); })
    .catch(() => { state.editor = null; sessionStorage.removeItem('teplo-editor'); loadPublicIndex(); });
} else { loadPublicIndex(); if (editorPage) openLogin(); }
render();
