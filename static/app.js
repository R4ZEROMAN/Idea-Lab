const $ = (id) => document.getElementById(id);
let sources = [];
let selectedSourceId = null;
let selectedMode = 'context';
let selectedText = '';
let activeSectionId = null;
let sections = [];

function esc(s='') { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function toast(message) { const t=$('toast'); t.textContent=message; t.classList.add('show'); setTimeout(()=>t.classList.remove('show'),2600); }
function setBusy(button,busy,label) { button.disabled=busy; if(busy){button.dataset.old=button.innerHTML;button.innerHTML=label||'Working…';} else if(button.dataset.old){button.innerHTML=button.dataset.old;} }
async function api(url, options={}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(()=>({detail:'Unexpected server response'}));
  if(!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
  return data;
}
function renderBooks() {
  const grid=$('bookGrid');
  grid.innerHTML='';
  sources.forEach((s,i)=>{
    const card=document.createElement('button');
    card.className='book-card'+(s.id===selectedSourceId?' selected':'');
    card.innerHTML=`<div class="book-type"><span>BOOK 0${i+1} · ${esc(s.kind.toUpperCase())}</span><span>${s.learned_count||0}/${s.section_count||0} ✓</span></div><div class="book-title" title="${esc(s.title)}">${esc(s.title)}</div><div class="book-meta">${Number(s.word_count||0).toLocaleString()} words · ${s.section_count||0} sections</div><button class="book-remove" title="Remove book" aria-label="Remove ${esc(s.title)}">×</button>`;
    card.addEventListener('click',(e)=>{if(e.target.closest('.book-remove'))return;selectSource(s.id);});
    card.querySelector('.book-remove').addEventListener('click',async e=>{e.stopPropagation();if(!confirm(`Remove “${s.title}” from this worktable?`))return;try{await api(`/api/sources/${s.id}`,{method:'DELETE'});if(selectedSourceId===s.id)selectedSourceId=null;await refresh();toast('Book removed from worktable.');}catch(err){toast(err.message)}});
    grid.appendChild(card);
  });
  if(sources.length<4){const add=document.createElement('button');add.className='add-book-card';add.id='addBookCard';add.innerHTML='<span class="plus-ring">+</span><strong>Bring a book to the table</strong><small>Paste a URL or upload a PDF</small>';add.onclick=openAdd;grid.appendChild(add);}
  $('statBooks').innerHTML=`${sources.length}<span>/4</span>`;
  $('addBookTop').style.visibility=sources.length>=4?'hidden':'visible';
}
async function refresh() {
  const [s,o,n]=await Promise.all([api('/api/sources'),api('/api/overview'),api('/api/notebook')]);
  sources=s.sources;
  if(selectedSourceId&&!sources.some(s=>s.id===selectedSourceId))selectedSourceId=null;
  if(!selectedSourceId&&sources.length)selectedSourceId=sources[0].id;
  renderBooks();
  $('statWords').textContent=Number(o.words).toLocaleString();
  $('learnedCount').textContent=o.learned;
  const pct=o.sections?Math.round(o.learned/o.sections*100):0;
  $('progressFill').style.width=pct+'%';
  $('progressLabel').textContent=o.sections?`${pct}% of indexed sections marked learned.`:'Start reading to build your learning trail.';
  $('noteCount').textContent=`${n.notes.length} NOTES SAVED`;
  $('recentNotes').innerHTML=n.notes.slice(0,3).map(note=>`<div class="recent-note"><strong>${esc(note.title)}</strong><small>${new Date(note.created_at).toLocaleString()}</small></div>`).join('');
  await loadSections();
  if(selectedSourceId) await loadReader(selectedSourceId); else resetReader();
}
function resetReader(){ $('readerTitle').textContent='Choose a book to begin';$('readerMeta').innerHTML='<span class="muted">Your selected source will appear here.</span>';$('readerContent').innerHTML='<div class="reader-empty"><div class="empty-glyph">⌑</div><h3>Your books, side by side.</h3><p>Add a webpage or PDF to start reading. Select a passage to search across the worktable.</p><button class="primary-button" id="emptyAddBtn">Add your first book <span>↗</span></button></div>';$('emptyAddBtn')?.addEventListener('click',openAdd);$('readerFooterText').textContent='NO SOURCE SELECTED';$('learnSectionBtn').disabled=true;$('markSelectionBtn').disabled=true; }
async function selectSource(id){selectedSourceId=id;renderBooks();await loadSections();await loadReader(id);}
async function loadReader(id){
  try{
    const data=await api(`/api/sources/${id}/reader`);const s=data.source;
    $('readerTitle').textContent=s.title;$('readerMeta').innerHTML=`<span>${esc(s.kind.toUpperCase())} SOURCE ${s.url?`· <a href="${esc(s.url)}" target="_blank" rel="noopener">OPEN ORIGINAL ↗</a>`:''}</span><span>${Number(s.word_count).toLocaleString()} WORDS</span>`;
    let html='';let last='';
    for(const c of data.chunks){if(c.section_title!==last){html+=`<h3>${esc(c.section_title||'Reading')}</h3>`;last=c.section_title;}html+=`<p data-chunk="${c.id}" data-section="${c.section_id||''}">${esc(c.text).replace(/\n/g,'<br>')}</p>`;}
    $('readerContent').innerHTML=html||'<p class="muted">No readable text was extracted.</p>';
    $('readerFooterText').textContent=`${s.kind.toUpperCase()} · ${data.chunks.length} PASSAGES INDEXED`;
    $('learnSectionBtn').disabled=sections.length===0;
    $('readerContent').onclick=(e)=>{const p=e.target.closest('p[data-section]');if(p)activeSectionId=p.dataset.section||null;};
    $('readerContent').onmouseup=()=>{const sel=window.getSelection()?.toString().trim();selectedText=sel||'';const node=window.getSelection()?.anchorNode;const p=node?.parentElement?.closest?.('p[data-section]');if(p)activeSectionId=p.dataset.section||null;$('markSelectionBtn').disabled=!selectedText;};
  }catch(e){toast(e.message)}
}
async function loadSections(){
  if(!selectedSourceId){sections=[];$('sectionList').innerHTML='<div class="muted small-muted">Add a book to see its sections.</div>';return;}
  try{const data=await api(`/api/sources/${selectedSourceId}/sections`);sections=data.sections;renderSections();}catch(e){sections=[];}
}
function renderSections(){
  if(!sections.length){$('sectionList').innerHTML='<div class="muted small-muted">No sections found.</div>';return;}
  $('sectionList').innerHTML=sections.map(s=>`<div class="section-row"><span title="${esc(s.title)}">${esc(s.title)}</span><button class="${s.learned?'learned':''}" data-section="${s.id}">${s.learned?'✓ LEARNED':'MARK LEARNED'}</button></div>`).join('');
  $('sectionList').querySelectorAll('button').forEach(btn=>btn.addEventListener('click',async()=>{const sec=sections.find(x=>x.id===btn.dataset.section);try{await api(`/api/sections/${sec.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({learned:!sec.learned})});await refresh();toast(sec.learned?'Section moved back to in progress.':'Section marked as learned.');}catch(e){toast(e.message)}}));
}
function openAdd(){if(sources.length>=4){toast('Your worktable is full. Remove a book first.');return;}$('addModal').classList.remove('hidden');$('addStatus').classList.add('hidden');$('urlInput').focus();}
function closeAdd(){$('addModal').classList.add('hidden');}
function showAddStatus(message,error=false){$('addStatus').textContent=message;$('addStatus').classList.remove('hidden','error');if(error)$('addStatus').classList.add('error');}
async function addUrl(){const btn=$('addUrlBtn');const url=$('urlInput').value.trim();if(!url)return showAddStatus('Enter a URL first.',true);setBusy(btn,true,'Extracting page…');try{const data=await api('/api/sources/url',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})});showAddStatus(`Added “${data.source.title}” to your worktable.`);$('urlInput').value='';await refresh();selectedSourceId=data.source.id;await refresh();setTimeout(closeAdd,900);}catch(e){showAddStatus(e.message,true);}finally{setBusy(btn,false)}}
async function addPdf(){const file=$('pdfInput').files[0];if(!file)return;const btn=$('addPdfBtn');const form=new FormData();form.append('file',file);setBusy(btn,true,'Reading PDF…');try{const data=await api('/api/sources/pdf',{method:'POST',body:form});showAddStatus(`Added “${data.source.title}” to your worktable.`);$('pdfInput').value='';$('pdfFileName').textContent='No file selected';btn.disabled=true;await refresh();selectedSourceId=data.source.id;await refresh();setTimeout(closeAdd,900);}catch(e){showAddStatus(e.message,true);}finally{setBusy(btn,false)}}
function setMode(mode){selectedMode=mode;document.querySelectorAll('.mode-tab').forEach(b=>b.classList.toggle('active',b.dataset.mode===mode));$('searchHint').textContent=mode==='word'?'Find exact words and phrases across every book.':'Find passages that discuss the same idea, even when wording differs.';}
function highlight(text,query){const safe=esc(text);const q=query.trim();if(!q)return safe;const escaped=q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/ /g,'\\s+');try{return safe.replace(new RegExp(`(${escaped})`,'ig'),'<mark>$1</mark>')}catch{return safe}}
async function runSearch(){const query=$('searchInput').value.trim();if(!query)return toast('Enter a term or passage to find.');$('searchResults').innerHTML='<div class="results-placeholder"><span>◌</span><p>Searching across your books…</p></div>';try{const data=await api('/api/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query,mode:selectedMode})});if(!data.results.length){$('searchResults').innerHTML='<div class="results-placeholder"><span>⌕</span><p>No matching passages found. Try a broader concept or add another source.</p></div>';return;}
  $('searchResults').innerHTML=data.results.map((r,i)=>`<article class="result-card"><div class="result-top"><span class="result-source">${esc(r.source_title)}</span><span class="result-score">${selectedMode==='word'?'EXACT MATCH':`${Math.round(r.score*100)}% RELEVANCE`}</span></div><div class="result-section">${esc(r.section_title||'Passage')}${r.page_no?` · p. ${r.page_no}`:''}</div><p class="result-text">${highlight(r.text.slice(0,360),query)}${r.text.length>360?'…':''}</p><div class="result-actions"><button data-open="${r.source_id}">OPEN IN READER ↗</button><button data-save="${i}">SAVE TO NOTEBOOK +</button></div></article>`).join('');
  $('searchResults').querySelectorAll('[data-open]').forEach(b=>b.addEventListener('click',()=>selectSource(b.dataset.open)));
  $('searchResults').querySelectorAll('[data-save]').forEach(b=>b.addEventListener('click',()=>{const r=data.results[Number(b.dataset.save)];$('noteTitle').value=`${r.source_title} — ${r.section_title}`;$('noteBody').value=`> ${r.text}\n\nSource: ${r.source_title}\nSection: ${r.section_title}${r.page_no?`\nPage: ${r.page_no}`:''}\n${r.source_url||''}\n\nMy notes:\n`; $('noteTitle').focus();toast('Passage added to the notebook draft.');}));
}catch(e){$('searchResults').innerHTML=`<div class="results-placeholder"><p>${esc(e.message)}</p></div>`;}}
async function askMemex(){const question=$('questionInput').value.trim();if(!question)return toast('Write a question first.');const btn=$('askBtn');setBusy(btn,true,'Thinking…');$('answerBox').classList.remove('hidden');$('answerBox').textContent='Searching your worktable and preparing an answer…';try{const data=await api('/api/ask',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question})});$('answerBox').textContent=data.answer+ (data.citations?.length?'\n\nSOURCES\n'+data.citations.map(c=>`• ${c.source} — ${c.section}${c.page?`, page ${c.page}`:''}`).join('\n'):'');}catch(e){$('answerBox').textContent=e.message;}finally{setBusy(btn,false)}}
async function saveNote(){const title=$('noteTitle').value.trim();const body=$('noteBody').value.trim();if(!title||!body)return toast('Add a title and some note content.');const btn=$('saveNoteBtn');setBusy(btn,true,'Saving…');try{await api('/api/notebook',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title,body})});$('noteTitle').value='';$('noteBody').value='';$('noteStatus').textContent='Saved locally · ready to export';await refresh();toast('Saved to your MEMEX Notebook.');}catch(e){toast(e.message)}finally{setBusy(btn,false)}}
function saveSelection(){if(!selectedText)return;const src=sources.find(s=>s.id===selectedSourceId);$('noteTitle').value=`Highlight — ${src?.title||'Reading'}`;$('noteBody').value=`> ${selectedText}\n\nSource: ${src?.title||''}\n${src?.url||''}\n\nMy notes:\n`;$('noteTitle').focus();toast('Selection added to notebook draft.');}
async function markCurrentLearned(){if(!sections.length)return;const target=sections.find(s=>s.id===activeSectionId)||sections.find(s=>!s.learned)||sections[0];try{await api(`/api/sections/${target.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({learned:!target.learned})});await refresh();toast(target.learned?'Section unmarked.':`Marked “${target.title}” as learned.`);}catch(e){toast(e.message)}}

$('addBookTop').onclick=openAdd;$('addBookCard')?.addEventListener('click',openAdd);$('emptyAddBtn')?.addEventListener('click',openAdd);$('closeModal').onclick=closeAdd;$('addUrlBtn').onclick=addUrl;$('addPdfBtn').onclick=addPdf;$('pdfInput').onchange=e=>{const f=e.target.files[0];$('pdfFileName').textContent=f?`${f.name} · ${(f.size/1024/1024).toFixed(1)} MB`:'No file selected';$('addPdfBtn').disabled=!f;};$('searchGo').onclick=runSearch;$('searchInput').addEventListener('keydown',e=>{if(e.key==='Enter')runSearch()});document.querySelectorAll('.mode-tab').forEach(b=>b.onclick=()=>setMode(b.dataset.mode));$('askBtn').onclick=askMemex;$('saveNoteBtn').onclick=saveNote;$('markSelectionBtn').onclick=saveSelection;$('learnSectionBtn').onclick=markCurrentLearned;$('helpBtn').onclick=()=>$('helpModal').classList.remove('hidden');$('closeHelp').onclick=()=>$('helpModal').classList.add('hidden');document.querySelectorAll('.add-tab').forEach(b=>b.onclick=()=>{document.querySelectorAll('.add-tab').forEach(x=>x.classList.toggle('active',x===b));$('urlPane').classList.toggle('hidden',b.dataset.add!=='url');$('pdfPane').classList.toggle('hidden',b.dataset.add!=='pdf');$('addStatus').classList.add('hidden')});$('addModal').addEventListener('click',e=>{if(e.target===$('addModal'))closeAdd()});$('helpModal').addEventListener('click',e=>{if(e.target===$('helpModal'))$('helpModal').classList.add('hidden')});document.querySelectorAll('.rail-btn').forEach(b=>b.onclick=()=>{document.querySelectorAll('.rail-btn').forEach(x=>x.classList.toggle('active',x===b));if(b.dataset.view==='notebook'){$('noteTitle').focus();toast('Notebook is available below the worktable.');}else window.scrollTo({top:0,behavior:'smooth'});});
refresh().catch(e=>toast(e.message));
