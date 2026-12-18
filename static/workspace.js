const $ = (id) => document.getElementById(id);

let sources = [];
let selectedSourceId = null;
let selectedMode = 'context';
let selectedText = '';
let activeSectionId = null;
let activeChunkId = null;
let selectedAnchor = null;
let readerAnnotations = [];
let sections = [];
let allSections = [];
let wallNotes = [];
let wallLinks = [];
let dragState = null;
let currentPage = 'home';
let readerSize = Number(localStorage.getItem('memex-reader-size')) || 17;

const readerSettings = {
  theme: localStorage.getItem('memex-reader-theme-v2') || 'dark',
  font: localStorage.getItem('memex-reader-font') || 'plex'
};

function esc(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function toast(message) {
  const element = $('toast');
  element.textContent = message;
  element.classList.add('show');
  setTimeout(() => element.classList.remove('show'), 2600);
}

function setBusy(button, busy, label) {
  button.disabled = busy;
  if (busy) {
    button.dataset.old = button.innerHTML;
    button.innerHTML = label || 'Working…';
  } else if (button.dataset.old) {
    button.innerHTML = button.dataset.old;
  }
}

async function api(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({ detail: 'Unexpected server response' }));
  if (!response.ok) throw new Error(data.detail || `Request failed (${response.status})`);
  return data;
}

function jsonOptions(method, body) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function showHome() {
  currentPage = 'home';
  $('homeView').classList.remove('hidden');
  $('appShell').classList.add('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function showPage(name) {
  if (name === 'reader' && !selectedSourceId && sources.length) selectedSourceId = sources[0].id;
  currentPage = name;
  $('homeView').classList.add('hidden');
  $('appShell').classList.remove('hidden');
  document.querySelectorAll('.view-page').forEach(page => page.classList.toggle('active', page.id === `${name}Page`));
  document.querySelectorAll('.tree-item').forEach(item => item.classList.toggle('active', item.dataset.page === name));
  $('crumbPage').textContent = ({ library: 'LIBRARY', reader: 'READING VIEW', wall: 'THE WALL', notebook: 'NOTEBOOK', progress: 'KNOWLEDGE PROGRESS' })[name] || name.toUpperCase();
  if (name === 'reader' && selectedSourceId) {
    loadSections().then(() => loadReader(selectedSourceId));
  }
  if (name === 'wall') loadWall();
  if (name === 'notebook') loadNotebook();
  if (name === 'progress') loadAllSections();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function setReaderAppearance() {
  const sheet = document.querySelector('.reading-sheet');
  sheet.dataset.theme = readerSettings.theme;
  sheet.dataset.font = readerSettings.font;
  sheet.style.setProperty('--reading-size', `${readerSize}px`);
  $('readerTheme').value = readerSettings.theme;
  $('readerFont').value = readerSettings.font;
  localStorage.setItem('memex-reader-theme-v2', readerSettings.theme);
  localStorage.setItem('memex-reader-font', readerSettings.font);
  localStorage.setItem('memex-reader-size', String(readerSize));
}

function renderSources() {
  const tree = $('sourceTree');
  $('sourceTreeCount').textContent = sources.length;
  $('footerSourceCount').textContent = `${sources.length} SOURCE${sources.length === 1 ? '' : 'S'}`;
  $('statBooks').innerHTML = `${sources.length}<span> / 4</span>`;
  $('statWords').textContent = sources.reduce((sum, source) => sum + Number(source.word_count || 0), 0).toLocaleString();
  $('addBookTop').classList.toggle('hidden', sources.length >= 4);

  tree.innerHTML = sources.length ? sources.map((source, index) => `
    <button class="source-tree-item ${source.id === selectedSourceId ? 'selected' : ''}" data-source="${esc(source.id)}" title="${esc(source.title)}">
      <span class="source-file">${source.kind === 'pdf' ? '▧' : '↗'}</span><span>${esc(source.title)}</span><small>${String(index + 1).padStart(2, '0')}</small>
    </button>`).join('') : '<div class="tree-empty">No books in this workspace</div>';
  tree.querySelectorAll('[data-source]').forEach(button => button.addEventListener('click', () => selectSource(button.dataset.source)));

  const grid = $('bookGrid');
  grid.innerHTML = sources.map((source, index) => `
    <article class="source-card ${source.id === selectedSourceId ? 'selected' : ''}">
      <div class="source-card-top"><span>0${index + 1} / ${esc(source.kind.toUpperCase())}</span><button class="source-remove" data-remove="${esc(source.id)}" aria-label="Remove ${esc(source.title)}">×</button></div>
      <button class="source-open" data-open-source="${esc(source.id)}"><strong>${esc(source.title)}</strong><span>${Number(source.word_count || 0).toLocaleString()} words · ${source.section_count || 0} sections</span><i>OPEN READING VIEW ↗</i></button>
    </article>`).join('');
  if (sources.length < 4) {
    grid.insertAdjacentHTML('beforeend', '<button id="addBookCard" class="source-add-card"><span>＋</span><strong>Bring in a source</strong><small>Web page or PDF</small></button>');
    $('addBookCard').onclick = openAdd;
  }
  grid.querySelectorAll('[data-open-source]').forEach(button => button.addEventListener('click', () => selectSource(button.dataset.openSource)));
  grid.querySelectorAll('[data-remove]').forEach(button => button.addEventListener('click', () => removeSource(button.dataset.remove)));
  $('continueTitle').textContent = sources.find(source => source.id === selectedSourceId)?.title || 'Choose a source first';
  $('continueReading').disabled = !sources.length;
}

async function refresh() {
  const [sourceData, overview] = await Promise.all([api('/api/sources'), api('/api/overview')]);
  sources = sourceData.sources;
  if (selectedSourceId && !sources.some(source => source.id === selectedSourceId)) selectedSourceId = null;
  if (!selectedSourceId && sources.length) selectedSourceId = sources[0].id;
  renderSources();
  $('learnedCount').textContent = overview.learned;
  const percent = overview.sections ? Math.round(overview.learned / overview.sections * 100) : 0;
  $('progressFill').style.width = `${percent}%`;
  $('progressLabel').textContent = overview.sections ? `${percent}% of indexed sections marked learned.` : 'Add a book to start a learning trail.';
  await Promise.all([loadSections(), loadNotebook(), loadWall()]);
  if (selectedSourceId) await loadReader(selectedSourceId);
  else resetReader();
}

async function removeSource(id) {
  const source = sources.find(item => item.id === id);
  if (!source || !confirm(`Remove “${source.title}” from this workspace?`)) return;
  try {
    await api(`/api/sources/${id}`, { method: 'DELETE' });
    if (selectedSourceId === id) selectedSourceId = null;
    await refresh();
    toast('Source removed.');
  } catch (error) { toast(error.message); }
}

async function selectSource(id) {
  selectedSourceId = id;
  renderSources();
  await loadSections();
  await loadReader(id);
  showPage('reader');
}

function resetReader() {
  $('readerTitle').innerHTML = 'Choose a source<span>.</span>';
  $('readerKind').textContent = '/ NO SOURCE';
  $('readerMeta').textContent = 'Select a book from the tree to begin.';
  $('readerContent').innerHTML = '<div class="reader-empty"><div class="empty-glyph">¶</div><h3>A page, then a connection.</h3><p>Choose a source in the tree or import a book to start reading.</p><button class="primary-button" id="emptyAddBtn">Bring in a source ↗</button></div>';
  $('emptyAddBtn').onclick = openAdd;
  $('readerFooterText').textContent = 'NO SOURCE SELECTED';
  $('markSelectionBtn').disabled = true;
  $('learnSectionBtn').disabled = true;
  $('downloadEpub').classList.add('hidden');
  setAnnotationControls(false);
}

function readerParagraphs(text) {
  const paragraphs = [];
  const separators = /\n\s*\n+/g;
  let cursor = 0;
  for (const match of text.matchAll(separators)) {
    const raw = text.slice(cursor, match.index);
    const value = raw.trim();
    if (value) {
      const start = cursor + raw.length - raw.trimStart().length;
      paragraphs.push({ text: value, offset: start });
    }
    cursor = match.index + match[0].length;
  }
  const raw = text.slice(cursor);
  const value = raw.trim();
  if (value) paragraphs.push({ text: value, offset: cursor + raw.length - raw.trimStart().length });
  return paragraphs;
}

function renderAnnotatedText(text, baseOffset, annotations) {
  const endOffset = baseOffset + text.length;
  const relevant = annotations.filter(annotation => annotation.start_offset < endOffset && annotation.end_offset > baseOffset);
  const boundaries = new Set([0, text.length]);
  for (const annotation of relevant) {
    boundaries.add(Math.max(0, annotation.start_offset - baseOffset));
    boundaries.add(Math.min(text.length, annotation.end_offset - baseOffset));
  }
  const points = [...boundaries].sort((a, b) => a - b);
  let html = '';
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index];
    const end = points[index + 1];
    if (start === end) continue;
    const absoluteStart = baseOffset + start;
    const absoluteEnd = baseOffset + end;
    let segment = esc(text.slice(start, end));
    const active = relevant.filter(annotation => annotation.start_offset <= absoluteStart && annotation.end_offset >= absoluteEnd);
    for (const annotation of active) {
      const id = esc(annotation.id);
      if (annotation.kind === 'link') {
        segment = `<a class="reader-annotation annotation-link" data-annotation-id="${id}" href="${esc(annotation.href)}" target="_blank" rel="noopener noreferrer">${segment}</a>`;
      } else if (annotation.kind === 'highlight') {
        segment = `<mark class="reader-annotation annotation-highlight" data-annotation-id="${id}">${segment}</mark>`;
      } else {
        segment = `<span class="reader-annotation annotation-underline" data-annotation-id="${id}">${segment}</span>`;
      }
    }
    html += segment;
  }
  return html;
}

function setAnnotationControls(enabled) {
  ['highlightSelectionBtn', 'underlineSelectionBtn', 'linkSelectionBtn'].forEach(id => {
    $(id).disabled = !enabled;
  });
}

function offsetWithin(element, node, offset) {
  const range = document.createRange();
  range.selectNodeContents(element);
  range.setEnd(node, offset);
  return range.toString().length;
}

function captureSelection() {
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const startNode = range?.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range?.startContainer.parentElement;
  const endNode = range?.endContainer.nodeType === Node.ELEMENT_NODE ? range.endContainer : range?.endContainer.parentElement;
  const startParagraph = startNode?.closest?.('p[data-chunk]');
  const endParagraph = endNode?.closest?.('p[data-chunk]');
  const rawText = range?.toString() || '';
  selectedText = rawText.trim();
  selectedAnchor = null;

  if (selectedText && startParagraph && startParagraph === endParagraph) {
    const leading = rawText.length - rawText.trimStart().length;
    const localStart = offsetWithin(startParagraph, range.startContainer, range.startOffset) + leading;
    const startOffset = Number(startParagraph.dataset.offset) + localStart;
    selectedAnchor = {
      source_id: selectedSourceId,
      section_id: startParagraph.dataset.section || null,
      chunk_id: startParagraph.dataset.chunk,
      start_offset: startOffset,
      end_offset: startOffset + selectedText.length,
      quote: selectedText
    };
    activeSectionId = startParagraph.dataset.section || null;
    activeChunkId = startParagraph.dataset.chunk || null;
  }
  $('markSelectionBtn').disabled = !selectedText;
  setAnnotationControls(Boolean(selectedAnchor));
}

async function saveAnnotation(kind, href = null) {
  if (!selectedAnchor) return toast('Select text within one paragraph first.');
  try {
    await api('/api/annotations', jsonOptions('POST', { ...selectedAnchor, kind, href }));
    const scrollY = window.scrollY;
    selectedText = '';
    selectedAnchor = null;
    window.getSelection()?.removeAllRanges();
    $('markSelectionBtn').disabled = true;
    setAnnotationControls(false);
    await loadReader(selectedSourceId);
    window.scrollTo({ top: scrollY, behavior: 'auto' });
    toast(kind === 'link' ? 'Link added to this passage.' : `${kind === 'highlight' ? 'Highlight' : 'Underline'} saved.`);
  } catch (error) { toast(error.message); }
}

function closeLinkDialog() {
  $('linkModal').classList.add('hidden');
}

function openLinkDialog() {
  if (!selectedAnchor) return toast('Select text within one paragraph first.');
  $('annotationLinkInput').value = '';
  $('linkModal').classList.remove('hidden');
  $('annotationLinkInput').focus();
}

async function createPassageLink() {
  const href = $('annotationLinkInput').value.trim();
  if (!href) return toast('Enter a web or mail address.');
  const button = $('savePassageLink');
  setBusy(button, true, 'LINKING…');
  try {
    await saveAnnotation('link', href);
    closeLinkDialog();
  } finally { setBusy(button, false); }
}

async function loadReader(id) {
  try {
    const data = await api(`/api/sources/${id}/reader`);
    const source = data.source;
    readerAnnotations = data.annotations || [];
    selectedText = '';
    selectedAnchor = null;
    $('markSelectionBtn').disabled = true;
    setAnnotationControls(false);
    $('readerTitle').textContent = source.title;
    $('readerKind').textContent = `/ ${source.kind.toUpperCase()}`;
    $('readerMeta').innerHTML = `${source.url ? `<a href="${esc(source.url)}" target="_blank" rel="noopener">OPEN ORIGINAL ↗</a><span> / </span>` : ''}${Number(source.word_count).toLocaleString()} WORDS`;
    $('downloadEpub').href = `/api/sources/${encodeURIComponent(id)}/epub`;
    $('downloadEpub').classList.toggle('hidden', source.kind !== 'pdf');
    let previousSection = '';
    $('readerContent').innerHTML = data.chunks.map(chunk => {
      let sectionHeading = '';
      if (chunk.section_title !== previousSection) {
        previousSection = chunk.section_title;
        sectionHeading = `<h2>${esc(chunk.section_title || 'Reading')}</h2>`;
      }
      const annotations = readerAnnotations.filter(annotation => annotation.chunk_id === chunk.id);
      const paragraphs = readerParagraphs(chunk.text);
      const rendered = paragraphs.map((paragraph, index) => {
        const openingTitle = source.kind === 'pdf' && chunk.page_no === 1 && chunk.sort_order === 0 && index === 0;
        const byline = source.kind === 'pdf' && chunk.page_no === 1 && chunk.sort_order === 0 && index === 1;
        const classes = [openingTitle && 'pdf-opening-title', byline && 'pdf-byline'].filter(Boolean).join(' ');
        const paragraphOffset = Number(chunk.display_start || 0) + paragraph.offset;
        return `<p class="${classes}" data-chunk="${esc(chunk.id)}" data-section="${esc(chunk.section_id || '')}" data-offset="${paragraphOffset}">${renderAnnotatedText(paragraph.text, paragraphOffset, annotations)}</p>`;
      }).join('');
      return `${sectionHeading}${rendered}`;
    }).join('') || '<p class="muted">No readable text was extracted.</p>';
    $('readerFooterText').textContent = `${source.kind.toUpperCase()} · ${data.chunks.length} PASSAGES`;
    $('learnSectionBtn').disabled = sections.length === 0;
    $('readerContent').onclick = event => {
      const paragraph = event.target.closest('p[data-section]');
      if (paragraph) {
        activeSectionId = paragraph.dataset.section || null;
        activeChunkId = paragraph.dataset.chunk || null;
      }
    };
    $('readerContent').onmouseup = captureSelection;
    setReaderAppearance();
  } catch (error) { toast(error.message); }
}

async function loadSections() {
  if (!selectedSourceId) {
    sections = [];
    $('sectionList').innerHTML = '<div class="tree-empty">Add a source to see its sections.</div>';
    return;
  }
  try {
    const data = await api(`/api/sources/${selectedSourceId}/sections`);
    sections = data.sections;
    renderSections(sections);
  } catch { sections = []; }
}

async function loadAllSections() {
  const results = await Promise.all(sources.map(async source => {
    const result = await api(`/api/sources/${source.id}/sections`);
    return result.sections.map(section => ({ ...section, source_title: source.title }));
  }).map(promise => promise.catch(() => [])));
  allSections = results.flat();
  renderSections(allSections);
}

function renderSections(items) {
  if (!items.length) {
    $('sectionList').innerHTML = '<div class="tree-empty">No sections found for this source.</div>';
    return;
  }
  $('sectionList').innerHTML = items.map(section => `
    <div class="section-row"><div><span>${esc(section.title)}</span>${section.source_title ? `<small>${esc(section.source_title)}</small>` : ''}</div>
    <button class="section-state ${section.learned ? 'learned' : ''}" data-section="${esc(section.id)}">${section.learned ? 'LEARNED ✓' : 'MARK LEARNED'}</button></div>`).join('');
  $('sectionList').querySelectorAll('[data-section]').forEach(button => button.addEventListener('click', async () => {
    const section = items.find(item => item.id === button.dataset.section);
    try {
      await api(`/api/sections/${section.id}`, jsonOptions('PATCH', { learned: !section.learned }));
      await refresh();
      toast(section.learned ? 'Section returned to your reading list.' : 'Section marked learned.');
    } catch (error) { toast(error.message); }
  }));
}

function openAdd() {
  if (sources.length >= 4) return toast('This workspace has four sources. Remove one to add another.');
  $('addModal').classList.remove('hidden');
  $('addStatus').classList.add('hidden');
  $('urlInput').focus();
}

function closeAdd() { $('addModal').classList.add('hidden'); }

function showAddStatus(message, error = false) {
  $('addStatus').textContent = message;
  $('addStatus').classList.remove('hidden', 'error');
  if (error) $('addStatus').classList.add('error');
}

async function addUrl() {
  const button = $('addUrlBtn');
  const url = $('urlInput').value.trim();
  if (!url) return showAddStatus('Enter a web address first.', true);
  setBusy(button, true, 'EXTRACTING…');
  try {
    const data = await api('/api/sources/url', jsonOptions('POST', { url }));
    selectedSourceId = data.source.id;
    $('urlInput').value = '';
    await refresh();
    closeAdd();
    showPage('reader');
    toast('Source added to your library.');
  } catch (error) { showAddStatus(error.message, true); }
  finally { setBusy(button, false); }
}

async function addPdf() {
  const file = $('pdfInput').files[0];
  if (!file) return;
  const button = $('addPdfBtn');
  const form = new FormData();
  form.append('file', file);
  setBusy(button, true, 'READING PDF…');
  try {
    const data = await api('/api/sources/pdf', { method: 'POST', body: form });
    selectedSourceId = data.source.id;
    $('pdfInput').value = '';
    $('pdfFileName').textContent = 'No file selected';
    await refresh();
    closeAdd();
    showPage('reader');
    toast('PDF added to your library.');
  } catch (error) { showAddStatus(error.message, true); }
  finally { setBusy(button, false); }
}

function setMode(mode) {
  selectedMode = mode;
  document.querySelectorAll('.mode-tab').forEach(button => button.classList.toggle('active', button.dataset.mode === mode));
  $('searchHint').textContent = mode === 'word' ? 'Find exact words and phrases across your sources.' : 'Find passages with related ideas.';
}

function highlight(text, query) {
  const safe = esc(text);
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  try { return safe.replace(new RegExp(`(${escaped})`, 'ig'), '<mark>$1</mark>'); }
  catch { return safe; }
}

async function runSearch() {
  const query = $('searchInput').value.trim();
  if (!query) return toast('Enter a word or concept to find.');
  $('searchResults').innerHTML = '<div class="results-placeholder">Searching across your sources…</div>';
  try {
    const data = await api('/api/search', jsonOptions('POST', { query, mode: selectedMode }));
    if (!data.results.length) {
      $('searchResults').innerHTML = '<div class="results-placeholder">No matching passages. Try a broader term.</div>';
      return;
    }
    $('searchResults').innerHTML = data.results.map((result, index) => `
      <article class="result-card"><div class="result-top"><span>${esc(result.source_title)}</span><small>${selectedMode === 'word' ? 'EXACT' : `${Math.round(result.score * 100)}%`}</small></div>
      <h3>${esc(result.section_title || 'Passage')}${result.page_no ? ` · p. ${result.page_no}` : ''}</h3>
      <p>${highlight(result.text.slice(0, 330), query)}${result.text.length > 330 ? '…' : ''}</p>
      <button data-open-result="${esc(result.source_id)}" data-chunk-result="${esc(result.id)}">OPEN IN READER ↗</button>
      <button data-save-result="${index}">DRAFT NOTE +</button></article>`).join('');
    $('searchResults').querySelectorAll('[data-open-result]').forEach(button => button.addEventListener('click', () => {
      selectSource(button.dataset.openResult).then(() => document.querySelector(`[data-chunk="${CSS.escape(button.dataset.chunkResult)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    }));
    $('searchResults').querySelectorAll('[data-save-result]').forEach(button => button.addEventListener('click', () => {
      const result = data.results[Number(button.dataset.saveResult)];
      $('noteTitle').value = `${result.source_title} — ${result.section_title || 'Passage'}`;
      $('noteBody').value = `> ${result.text}\n\nSource: ${result.source_title}\nSection: ${result.section_title || 'Passage'}${result.page_no ? `\nPage: ${result.page_no}` : ''}\n`;
      showPage('notebook');
      $('noteBody').focus();
    }));
  } catch (error) { $('searchResults').innerHTML = `<div class="results-placeholder">${esc(error.message)}</div>`; }
}

async function askMemex() {
  const question = $('questionInput').value.trim();
  if (!question) return toast('Write a question first.');
  const button = $('askBtn');
  setBusy(button, true, 'THINKING…');
  $('answerBox').classList.remove('hidden');
  $('answerBox').textContent = 'Searching your workspace…';
  try {
    const data = await api('/api/ask', jsonOptions('POST', { question, source_ids: sources.map(source => source.id) }));
    $('answerBox').textContent = data.answer + (data.citations?.length ? `\n\nSOURCES\n${data.citations.map(item => `${item.source} — ${item.section}${item.page ? `, page ${item.page}` : ''}`).join('\n')}` : '');
  } catch (error) { $('answerBox').textContent = error.message; }
  finally { setBusy(button, false); }
}

async function pinSelection() {
  if (!selectedText || !selectedSourceId) return;
  const source = sources.find(item => item.id === selectedSourceId);
  const section = sections.find(item => item.id === activeSectionId);
  try {
    const data = await api('/api/wall', jsonOptions('POST', {
      title: `${source?.title || 'Reading'}${section ? ` / ${section.title}` : ''}`,
      body: '', quote: selectedText, source_id: selectedSourceId,
      section_id: activeSectionId, chunk_id: activeChunkId,
      x: 48 + (wallNotes.length % 4) * 292,
      y: 58 + Math.floor(wallNotes.length / 4) * 268,
      color: 'blue'
    }));
    selectedText = '';
    $('markSelectionBtn').disabled = true;
    await loadWall();
    showPage('wall');
    requestAnimationFrame(() => focusWallNote(data.id));
    toast('Passage pinned to the wall with its source attached.');
  } catch (error) { toast(error.message); }
}

async function markCurrentLearned() {
  if (!sections.length) return;
  const target = sections.find(section => section.id === activeSectionId) || sections.find(section => !section.learned) || sections[0];
  try {
    await api(`/api/sections/${target.id}`, jsonOptions('PATCH', { learned: !target.learned }));
    await refresh();
    toast(target.learned ? 'Section returned to your reading list.' : `Marked “${target.title}” as learned.`);
  } catch (error) { toast(error.message); }
}

async function loadNotebook() {
  try {
    const data = await api('/api/notebook');
    $('noteCount').textContent = data.notes.length;
    $('recentNotes').innerHTML = data.notes.length ? data.notes.map(note => `
      <article class="saved-note"><time>${new Date(note.created_at).toLocaleDateString()}</time><h3>${esc(note.title)}</h3><p>${esc(note.body)}</p></article>`).join('') : '<div class="tree-empty">Your saved notes will gather here.</div>';
  } catch (error) { toast(error.message); }
}

async function saveNote() {
  const title = $('noteTitle').value.trim();
  const body = $('noteBody').value.trim();
  if (!title || !body) return toast('Add a title and a few lines first.');
  const button = $('saveNoteBtn');
  setBusy(button, true, 'SAVING…');
  try {
    await api('/api/notebook', jsonOptions('POST', { title, body }));
    $('noteTitle').value = '';
    $('noteBody').value = '';
    $('noteStatus').textContent = 'Saved locally · ready to export';
    await loadNotebook();
    toast('Note saved to your notebook.');
  } catch (error) { toast(error.message); }
  finally { setBusy(button, false); }
}

async function loadWall() {
  try {
    await flushWallEdits();
    const data = await api('/api/wall');
    wallNotes = data.notes;
    wallLinks = data.links;
    $('wallCount').textContent = wallNotes.length;
    $('wallNoteSummary').textContent = `${wallNotes.length} NOTE${wallNotes.length === 1 ? '' : 'S'} · ${wallLinks.length} LINK${wallLinks.length === 1 ? '' : 'S'}`;
    $('wallEmpty').classList.toggle('hidden', wallNotes.length > 0);
    renderWallNotes();
  } catch (error) { toast(error.message); }
}

function linksFor(noteId) {
  return wallLinks.filter(link => link.source_note_id === noteId || link.target_note_id === noteId)
    .map(link => link.source_note_id === noteId ? link.target_note_id : link.source_note_id);
}

function renderWallNotes() {
  const container = $('wallNotes');
  container.innerHTML = wallNotes.map(note => {
    const linkedIds = linksFor(note.id);
    const linkedNotes = linkedIds.map(id => wallNotes.find(item => item.id === id)).filter(Boolean);
    const options = wallNotes.filter(item => item.id !== note.id && !linkedIds.includes(item.id))
      .map(item => `<option value="${esc(item.id)}">${esc(item.title)}</option>`).join('');
    return `<article class="sticky-note note-${esc(note.color)}" data-note-id="${esc(note.id)}" style="left:${note.x}px;top:${note.y}px">
      <header class="sticky-head"><button class="drag-handle" aria-label="Drag note">⠿</button><input class="sticky-title" data-field="title" value="${esc(note.title)}" aria-label="Note title"><button class="sticky-delete" data-delete-note="${esc(note.id)}" aria-label="Delete note">×</button></header>
      ${note.quote ? `<button class="sticky-quote" data-jump-source="${esc(note.source_id || '')}" data-jump-chunk="${esc(note.chunk_id || '')}"><span>PASSAGE${note.source_title ? ` / ${esc(note.source_title)}` : ''}</span><q>${esc(note.quote)}</q>${note.section_id ? '<i>OPEN IN READER ↗</i>' : ''}</button>` : ''}
      <textarea class="sticky-body" data-field="body" placeholder="Leave a thought…" aria-label="Note content">${esc(note.body)}</textarea>
      <footer class="sticky-foot"><div class="sticky-colors">${['yellow', 'pink', 'blue', 'green', 'paper'].map(color => `<button class="color-dot ${color} ${note.color === color ? 'chosen' : ''}" data-note-color="${color}" aria-label="${color} note" title="${color}"></button>`).join('')}</div><span>${note.source_id ? 'SOURCE LINKED' : 'LOCAL NOTE'}</span></footer>
      <details class="sticky-links"><summary>THREADS <span>${linkedNotes.length}</span></summary><div class="sticky-link-list">${linkedNotes.map(linked => `<button data-focus-note="${esc(linked.id)}">↗ ${esc(linked.title)}</button>`).join('') || '<small>No linked notes yet.</small>'}<div class="link-compose"><select aria-label="Choose note to link"><option value="">Link another note…</option>${options}</select><button data-link-note="${esc(note.id)}" title="Link selected note">+</button></div></div></details>
    </article>`;
  }).join('');

  container.querySelectorAll('.sticky-note [data-field]').forEach(field => field.addEventListener('input', () => queueNoteSave(field)));
  container.querySelectorAll('[data-note-color]').forEach(button => button.addEventListener('click', () => changeNoteColor(button)));
  container.querySelectorAll('[data-delete-note]').forEach(button => button.addEventListener('click', () => deleteWallNote(button.dataset.deleteNote)));
  container.querySelectorAll('[data-focus-note]').forEach(button => button.addEventListener('click', () => focusWallNote(button.dataset.focusNote)));
  container.querySelectorAll('[data-link-note]').forEach(button => button.addEventListener('click', () => linkWallNotes(button)));
  container.querySelectorAll('[data-jump-source]').forEach(button => button.addEventListener('click', () => jumpToPassage(button.dataset.jumpSource, button.dataset.jumpChunk)));
  container.querySelectorAll('.drag-handle').forEach(button => button.addEventListener('pointerdown', startNoteDrag));
  requestAnimationFrame(drawWallEdges);
}

const noteSaveTimers = new Map();
function queueNoteSave(field) {
  const note = field.closest('[data-note-id]');
  const noteId = note.dataset.noteId;
  const pending = noteSaveTimers.get(noteId) || { changes: {}, timer: null, revision: 0 };
  pending.changes[field.dataset.field] = field.value;
  pending.revision += 1;
  clearTimeout(pending.timer);
  const revision = pending.revision;
  pending.timer = setTimeout(async () => {
    try {
      await api(`/api/wall/${noteId}`, jsonOptions('PATCH', { ...pending.changes }));
      if (pending.revision === revision) noteSaveTimers.delete(noteId);
    }
    catch (error) { toast(error.message); }
  }, 450);
  noteSaveTimers.set(noteId, pending);
}

async function flushWallEdits() {
  for (const [noteId, pending] of [...noteSaveTimers]) {
    clearTimeout(pending.timer);
    while (noteSaveTimers.get(noteId) === pending) {
      const revision = pending.revision;
      try {
        await api(`/api/wall/${noteId}`, jsonOptions('PATCH', { ...pending.changes }));
      } catch (error) {
        toast(error.message);
        throw error;
      }
      if (pending.revision === revision) {
        noteSaveTimers.delete(noteId);
        break;
      }
    }
  }
}

async function changeNoteColor(button) {
  const noteElement = button.closest('[data-note-id]');
  const color = button.dataset.noteColor;
  try {
    await api(`/api/wall/${noteElement.dataset.noteId}`, jsonOptions('PATCH', { color }));
    noteElement.className = `sticky-note note-${color}`;
    noteElement.querySelectorAll('.color-dot').forEach(dot => dot.classList.toggle('chosen', dot.dataset.noteColor === color));
    const note = wallNotes.find(item => item.id === noteElement.dataset.noteId);
    if (note) note.color = color;
  } catch (error) { toast(error.message); }
}

async function addWallNote() {
  const index = wallNotes.length;
  try {
    const data = await api('/api/wall', jsonOptions('POST', {
      title: 'Untitled note', body: '', x: 48 + (index % 4) * 292,
      y: 58 + Math.floor(index / 4) * 268, color: 'yellow'
    }));
    await loadWall();
    focusWallNote(data.id);
    $('wallNotes').querySelector(`[data-note-id="${CSS.escape(data.id)}"] .sticky-title`)?.focus();
  } catch (error) { toast(error.message); }
}

async function deleteWallNote(id) {
  try {
    await flushWallEdits();
    await api(`/api/wall/${id}`, { method: 'DELETE' });
    await loadWall();
  } catch (error) { toast(error.message); }
}

async function linkWallNotes(button) {
  const noteId = button.dataset.linkNote;
  const select = button.parentElement.querySelector('select');
  if (!select.value) return toast('Choose a note to link first.');
  try {
    await api('/api/wall/links', jsonOptions('POST', { source_note_id: noteId, target_note_id: select.value }));
    await loadWall();
    toast('Notes linked.');
  } catch (error) { toast(error.message); }
}

function focusWallNote(id) {
  const note = $('wallNotes').querySelector(`[data-note-id="${CSS.escape(id)}"]`);
  if (!note) return;
  note.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
  note.classList.add('note-arrive');
  setTimeout(() => note.classList.remove('note-arrive'), 900);
}

function drawWallEdges() {
  const canvas = $('wallCanvas');
  if (!canvas) return;
  const svg = $('wallEdges');
  const width = Math.max(canvas.scrollWidth, canvas.clientWidth);
  const height = Math.max(canvas.scrollHeight, canvas.clientHeight);
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.replaceChildren();
  for (const link of wallLinks) {
    const first = wallNotes.find(note => note.id === link.source_note_id);
    const second = wallNotes.find(note => note.id === link.target_note_id);
    if (!first || !second) continue;
    const x1 = first.x + 128;
    const y1 = first.y + 42;
    const x2 = second.x + 128;
    const y2 = second.y + 42;
    const curve = Math.max(34, Math.abs(x2 - x1) * .28);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`);
    path.setAttribute('class', 'wall-edge');
    svg.appendChild(path);
  }
}

function startNoteDrag(event) {
  if (event.button !== 0) return;
  const note = event.currentTarget.closest('[data-note-id]');
  const data = wallNotes.find(item => item.id === note.dataset.noteId);
  dragState = { id: data.id, element: note, startX: event.clientX, startY: event.clientY, x: data.x, y: data.y };
  event.currentTarget.setPointerCapture(event.pointerId);
  event.currentTarget.addEventListener('pointermove', moveNoteDrag);
  event.currentTarget.addEventListener('pointerup', endNoteDrag, { once: true });
  event.currentTarget.addEventListener('pointercancel', endNoteDrag, { once: true });
  event.preventDefault();
}

function moveNoteDrag(event) {
  if (!dragState) return;
  const x = Math.max(16, dragState.x + event.clientX - dragState.startX);
  const y = Math.max(16, dragState.y + event.clientY - dragState.startY);
  dragState.element.style.left = `${x}px`;
  dragState.element.style.top = `${y}px`;
  const note = wallNotes.find(item => item.id === dragState.id);
  note.x = x;
  note.y = y;
  requestAnimationFrame(drawWallEdges);
}

async function endNoteDrag(event) {
  const handle = event.currentTarget;
  handle.removeEventListener('pointermove', moveNoteDrag);
  if (!dragState) return;
  const { id, element } = dragState;
  const x = Math.round(parseFloat(element.style.left));
  const y = Math.round(parseFloat(element.style.top));
  dragState = null;
  try { await api(`/api/wall/${id}`, jsonOptions('PATCH', { x, y })); }
  catch (error) { toast(error.message); }
}

async function jumpToPassage(sourceId, chunkId) {
  if (!sourceId) return toast('The original source is no longer in this workspace.');
  await selectSource(sourceId);
  if (chunkId) document.querySelector(`[data-chunk="${CSS.escape(chunkId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function openCrossref(open) {
  $('crossrefPanel').classList.toggle('hidden', !open);
  $('readerLayout').classList.toggle('with-find', open);
  $('toggleFind').setAttribute('aria-expanded', String(open));
  if (open) $('searchInput').focus();
}

function bindEvents() {
  $('enterWorkspace').onclick = () => showPage(sources.length ? 'reader' : 'library');
  $('brandHome').onclick = event => { event.preventDefault(); showHome(); };
  $('homeFromWorkspace').onclick = showHome;
  $('tree-nav');
  document.querySelectorAll('.tree-item').forEach(button => button.addEventListener('click', () => showPage(button.dataset.page)));
  $('collapseTree').onclick = () => document.querySelector('.tree-sidebar').classList.toggle('tree-collapsed');
  $('addBookTop').onclick = openAdd;
  $('libraryAdd').onclick = openAdd;
  $('emptyAddBtn').onclick = openAdd;
  $('continueReading').onclick = () => selectedSourceId && showPage('reader');
  $('closeModal').onclick = closeAdd;
  $('addUrlBtn').onclick = addUrl;
  $('addPdfBtn').onclick = addPdf;
  $('pdfInput').onchange = event => {
    const file = event.target.files[0];
    $('pdfFileName').textContent = file ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB` : 'No file selected';
    $('addPdfBtn').disabled = !file;
  };
  $('markSelectionBtn').onclick = pinSelection;
  $('highlightSelectionBtn').onclick = () => saveAnnotation('highlight');
  $('underlineSelectionBtn').onclick = () => saveAnnotation('underline');
  $('linkSelectionBtn').onclick = openLinkDialog;
  $('closeLinkModal').onclick = closeLinkDialog;
  $('cancelLinkModal').onclick = closeLinkDialog;
  $('savePassageLink').onclick = createPassageLink;
  $('learnSectionBtn').onclick = markCurrentLearned;
  $('toggleFind').onclick = () => openCrossref($('crossrefPanel').classList.contains('hidden'));
  $('closeFind').onclick = () => openCrossref(false);
  $('searchGo').onclick = runSearch;
  $('searchInput').addEventListener('keydown', event => { if (event.key === 'Enter') runSearch(); });
  document.querySelectorAll('.mode-tab').forEach(button => button.onclick = () => setMode(button.dataset.mode));
  $('askBtn').onclick = askMemex;
  $('readerTheme').onchange = event => { readerSettings.theme = event.target.value; setReaderAppearance(); };
  $('readerFont').onchange = event => { readerSettings.font = event.target.value; setReaderAppearance(); };
  $('fontDown').onclick = () => { readerSize = Math.max(14, readerSize - 1); setReaderAppearance(); };
  $('fontUp').onclick = () => { readerSize = Math.min(25, readerSize + 1); setReaderAppearance(); };
  $('addWallNote').onclick = addWallNote;
  $('firstWallNote').onclick = addWallNote;
  $('saveNoteBtn').onclick = saveNote;
  $('helpBtn')?.addEventListener('click', () => $('helpModal').classList.remove('hidden'));
  $('closeHelp')?.addEventListener('click', () => $('helpModal').classList.add('hidden'));
  document.querySelectorAll('.add-tab').forEach(button => button.onclick = () => {
    document.querySelectorAll('.add-tab').forEach(tab => tab.classList.toggle('active', tab === button));
    $('urlPane').classList.toggle('hidden', button.dataset.add !== 'url');
    $('pdfPane').classList.toggle('hidden', button.dataset.add !== 'pdf');
    $('addStatus').classList.add('hidden');
  });
  $('addModal').addEventListener('click', event => { if (event.target === $('addModal')) closeAdd(); });
  $('linkModal').addEventListener('click', event => { if (event.target === $('linkModal')) closeLinkDialog(); });
  $('helpModal').addEventListener('click', event => { if (event.target === $('helpModal')) $('helpModal').classList.add('hidden'); });
  $('homeStage').addEventListener('pointermove', event => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - .5;
    const y = (event.clientY - bounds.top) / bounds.height - .5;
    event.currentTarget.style.setProperty('--parallax-x', `${x * 18}px`);
    event.currentTarget.style.setProperty('--parallax-y', `${y * 14}px`);
  });
  $('homeStage').addEventListener('pointerleave', event => {
    event.currentTarget.style.setProperty('--parallax-x', '0px');
    event.currentTarget.style.setProperty('--parallax-y', '0px');
  });
  $('wallViewport').addEventListener('scroll', () => requestAnimationFrame(drawWallEdges));
  window.addEventListener('resize', () => requestAnimationFrame(drawWallEdges));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      closeAdd();
      closeLinkDialog();
      $('helpModal').classList.add('hidden');
      openCrossref(false);
    }
  });
}

bindEvents();
setReaderAppearance();
refresh().catch(error => toast(error.message));