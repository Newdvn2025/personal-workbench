const KINDS = {
  task: {
    label: '全部任务', singular: '任务', icon: 'check', color: 'purple',
    description: '查看主线、支线、稍后做和灵感，也能找回已经完成的事。',
    empty: '添加第一件要做的事，也可以让 AI 助理帮你记下。',
    statuses: { todo: ['待办', 'blue'], doing: ['进行中', 'purple'], done: ['已完成', 'green'] },
  },
  project: {
    label: '项目进度', singular: '项目', icon: 'layers', color: 'purple',
    description: '记下做到哪里、下一步做什么。三天未更新的进行中项目会排在前面。',
    empty: '把做到一半的事放进来，下次打开就知道从哪儿接着做。',
    statuses: { active: ['进行中', 'purple'], paused: ['暂停', 'gray'], done: ['已完成', 'green'] },
  },
  share: {
    label: '待分享计划', singular: '待分享文章', icon: 'file', color: 'green',
    description: '打开本地 Markdown，调整稿件，记录发布和入库状态。',
    empty: '让 AI 把一段做过的项目经验整理成 Markdown 草稿。',
    statuses: { draft: ['待分享', 'blue'], revision: ['待调整', 'amber'], published: ['已发布', 'green'] },
  },
  idea: {
    label: '选题库', singular: '选题', icon: 'bulb', color: 'amber',
    description: '收下做成项目的过程、踩过的坑和随手想到的点子。选中一条，就能交给 AI 接着写。',
    empty: '做成一个项目后收下经验，或先记一个随手想到的选题。',
    statuses: { new: ['待筛选', 'amber'], selected: ['已选用', 'purple'], archived: ['已归档', 'gray'] },
  },
};
const PROMPTS = [
  '把这批选题一次录入选题库，先检查栏目和重复项，带上选好的优先写与等补素材标记。',
  '把当前对话里的事同步到工作台，作为我一会要做的任务，带上这个对话的来源。',
  '把当前这件事放到我今天的主线任务，记下下一步和来源对话。',
  '这个项目做完了。同步到我的工作台，把用 AI 解决问题的过程、踩过的坑和结果收进选题库。',
  '把这个思路放进我的选题库，记下标题和切入角度。',
  '从我的选题库找到刚才那条，把实际做法和结果写成一篇可分享的 Markdown 文章。',
  '把这件进行中的事同步到我的工作台，记下做到哪一步和下一步。',
];
const TIME_ZONE = 'Asia/Shanghai';
const DAY = 86_400_000;
const longDate = new Intl.DateTimeFormat('zh-CN', { timeZone: TIME_ZONE, month: 'long', day: 'numeric', weekday: 'long' });
const shortDate = new Intl.DateTimeFormat('zh-CN', { timeZone: TIME_ZONE, month: 'numeric', day: 'numeric' });
const isoDate = new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const main = document.querySelector('#main');
const workspaceScroll = document.querySelector('#workspace-scroll');
const drawer = document.querySelector('#record-dialog');
const connectDialog = document.querySelector('#connect-dialog');
const searchDialog = document.querySelector('#search-dialog');
const queryInput = document.querySelector('#query');
const toast = document.querySelector('#toast');
const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const state = { items: [], ideaColumns: [], materialStates: {}, taskQuadrants: {}, boardOrder: {}, skillPath: '', loaded: false, failed: false, filters: {}, editor: null, loadSequence: 0, vault: '', vaultConfigured: false, knowledgeNotes: [] };
let toastTimer;
let refreshRequest;
let renderedPage;

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => escapeMap[character]);
const icon = (name, extra = '') => `<span class="icon i-${name} ${extra}" aria-hidden="true"></span>`;
const kindIcon = (kind) => `<span class="section-icon ${KINDS[kind].color}">${icon(KINDS[kind].icon)}</span>`;
const itemHref = (item) => `#${item.kind}/${item.id}`;
const itemById = (id) => state.items.find((item) => item.id === id);
const age = (item) => Math.max(0, Math.floor((Date.now() - new Date(item.updated_at)) / DAY));
const stale = (item) => item.kind === 'project' && item.status === 'active' && age(item) >= 3;
const pending = (item) => item.status === 'revision' || (item.status === 'draft' && !item.knowledge_published);

async function api(path, data) {
  const options = data === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  };
  let response;
  try { response = await fetch(path, options); }
  catch { throw new Error('与本机工作台的连接中断。请确认服务已启动，检查操作结果后再重试。'); }
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    const error = new Error(result?.error || '工作台未返回可读结果。请检查操作结果后再重试。');
    error.status = response.status;
    throw error;
  }
  return result;
}

function route() {
  const hash = location.hash.slice(1);
  if (hash === 'knowledge' || hash.startsWith('knowledge/')) {
    return { page: 'knowledge', id: hash.startsWith('knowledge/') ? decodeURIComponent(hash.slice('knowledge/'.length)) : undefined };
  }
  const [page, id] = hash.split('/');
  return { page: ['gantt', 'flow', 'guide', 'canvas-task', 'canvas-idea'].includes(page) || Object.hasOwn(KINDS, page) ? page : 'overview', id };
}

function updateDate() {
  const now = new Date();
  const today = document.querySelector('#today');
  today.dateTime = isoDate.format(now);
  today.textContent = longDate.format(now);
}

function projectsFirst(a, b) {
  if (stale(a) && stale(b)) return a.updated_at.localeCompare(b.updated_at);
  if (stale(a) !== stale(b)) return stale(a) ? -1 : 1;
  if (a.status !== b.status) {
    const rank = { active: 0, paused: 1, done: 2 };
    return rank[a.status] - rank[b.status];
  }
  return b.updated_at.localeCompare(a.updated_at);
}

function groups() {
  return {
    task: state.items.filter((item) => item.kind === 'task' && item.status !== 'done'),
    project: state.items.filter((item) => item.kind === 'project' && item.status !== 'done').sort(projectsFirst),
    idea: state.items.filter((item) => item.kind === 'idea' && item.status === 'new'),
    share: state.items.filter((item) => item.kind === 'share' && pending(item)),
  };
}

function statusChips(item) {
  const [label, color] = KINDS[item.kind].statuses[item.status];
  const status = item.status === 'draft' && item.knowledge_published ? '' : `<span class="chip ${color}">${label}</span>`;
  const published = item.knowledge_published ? `<span class="chip green">${icon('check')}${item.knowledge_path ? '已发布到知识库' : '已登记入库'}</span>` : '';
  return status + published;
}

function row(item, { kindName = false } = {}) {
  let description = item.summary;
  if (item.kind === 'task' && item.next_step) description = item.next_step;
  if (item.kind === 'project') {
    if (item.next_step) description = `下一步 · ${item.next_step}`;
    else if (item.status !== 'done') description = '补充下一步';
  }
  const updated = new Date(item.updated_at);
  const freshness = stale(item)
    ? `<span class="stale-text">${age(item)} 天未更新</span>`
    : `<time datetime="${escapeHtml(item.updated_at)}">${shortDate.format(updated)} 更新</time>`;
  return `<a class="record-row" href="${itemHref(item)}">
    ${kindIcon(item.kind)}
    <span class="row-main">
      <span class="row-title">${escapeHtml(item.title)}</span>
      ${description ? `<span class="row-description">${escapeHtml(description)}</span>` : ''}
      <span class="row-meta">${statusChips(item)}${item.kind === 'idea' ? ideaChips(item) : ''}${item.kind === 'task' ? laneChip(item) : ''}${kindName ? `<span>${KINDS[item.kind].singular}</span>` : ''}${freshness}${item.agent ? `<span>${escapeHtml(item.agent)}</span>` : ''}</span>
    </span>${icon('chevron', 'row-arrow')}
  </a>`;
}

function recordList(items, options) {
  return `<div class="record-list">${items.map((item) => row(item, options)).join('')}</div>`;
}

function newButton(kind) {
  return `<button class="button secondary" type="button" data-action="new" data-kind="${kind}">${icon('plus')}新建${KINDS[kind].singular}</button>`;
}

function matchesFilter(item, filter) {
  if (filter === 'all') return true;
  if (filter === 'knowledge') return item.knowledge_published;
  if (item.kind === 'task' && Object.hasOwn(TASK_LANES, filter)) return item.lane === filter;
  if (item.kind === 'share' && filter === 'draft') return item.status === 'draft' && !item.knowledge_published;
  if (item.kind === 'share' && filter === 'published') return item.status === 'published' || item.knowledge_published;
  return item.status === filter;
}

function listPage(kind) {
  const meta = KINDS[kind];
  const all = state.items.filter((item) => item.kind === kind);
  if (kind === 'project') all.sort(projectsFirst);
  if (kind === 'task') all.sort(taskOrder);
  const filter = state.filters[kind] || 'all';
  const selected = all.filter((item) => matchesFilter(item, filter));
  const lanes = kind === 'task' ? Object.fromEntries(Object.entries(TASK_LANES).map(([value, lane]) => [value, [lane.label]])) : {};
  const choices = { all: ['全部'], ...lanes, ...meta.statuses };
  if (kind === 'share') choices.knowledge = ['已入知识库'];
  const filters = Object.entries(choices).map(([value, [label]]) => `<button class="filter" type="button" data-action="filter" data-filter="${value}" aria-pressed="${filter === value}">${label}<small>${all.filter((item) => matchesFilter(item, value)).length}</small></button>`).join('');
  const empty = `<div class="empty large">${kindIcon(kind)}<h2>${all.length ? '这个状态下还没有记录' : `还没有${meta.singular}`}</h2>
    ${all.length ? '<button type="button" class="button secondary" data-action="filter" data-filter="all">查看全部</button>' : `<p>${meta.empty}</p>${newButton(kind)}`}</div>`;
  const staleCount = selected.filter(stale).length;
  const alert = staleCount ? `<div class="stale-banner list-alert">${icon('clock')}${staleCount} 个进行中的项目已有三天未更新</div>` : '';
  const list = kind === 'task' ? taskRows(selected, { showLane: true }) : recordList(selected);
  return `<section class="list-page">
    <header class="page-heading">${kindIcon(kind)}<div><h1>${meta.label}</h1><p>${meta.description}</p></div></header>
    ${kind === 'task' ? modeControls() : ''}
    <div class="filters" aria-label="筛选状态">${filters}</div><div class="panel">${alert}${selected.length ? list : empty}</div>
  </section>`;
}

function knowledgeRow(note) {
  return `<a class="record-row knowledge-row" href="#knowledge/${encodeURIComponent(note.path)}" data-note="${escapeHtml(note.path)}">
    <span class="section-icon purple">${icon('file')}</span>
    <span class="row-main">
      <span class="row-title">${escapeHtml(note.title)}</span>
      <span class="row-description">${escapeHtml(note.path)}</span>
      <span class="row-meta"><time>${escapeHtml(note.modified)} 更新</time></span>
    </span>${icon('chevron', 'row-arrow')}
  </a>`;
}

function knowledgePage() {
  const notes = state.knowledgeNotes;
  const header = `<header class="page-heading"><span class="section-icon purple">${icon('layers')}</span><div><h1>知识库</h1><p>从待分享计划「发布到知识库」的文章，会沉淀进 AI Knowledge OS 知识库，在这里只读浏览。</p></div></header>`;
  if (!state.vaultConfigured) {
    return `<section class="list-page">${header}<div class="panel"><div class="empty large"><h2>还没配置知识库</h2><p>当前知识库路径：<code>${escapeHtml(state.vault)}</code></p><button type="button" class="button secondary" data-action="model-settings">配置知识库</button></div></div></section>`;
  }
  if (!notes.length) {
    return `<section class="list-page">${header}<div class="panel"><div class="empty large"><h2>知识库还是空的</h2><p>在「待分享计划」打开一篇稿件，点「发布到知识库」，它就会出现在这里。</p></div></div></section>`;
  }
  return `<section class="list-page">${header}<div class="filters" aria-label="统计"><span class="filter-static">${notes.length} 篇笔记 · ${escapeHtml(state.vault)}</span></div><div class="panel"><div class="record-list">${notes.map(knowledgeRow).join('')}</div></div></section>`;
}

async function loadGuide(container) {
  try {
    const { markdown } = await api('/api/guide');
    if (container.isConnected) container.innerHTML = renderMarkdown(markdown);
  } catch (error) {
    if (container.isConnected) container.textContent = error.message;
  }
}

function render() {
  const { page } = route();
  if ((canvasDrag && page.startsWith('canvas-')) || (ganttDrag && page === 'gantt')) return;
  if (board.drag && page === 'task') {
    board.deferRender = true;
    return;
  }
  if (board.drag) {
    board.deferRender = false;
    endBoardDrag();
  }
  const current = groups();
  const scrollTop = renderedPage === page ? workspaceScroll.scrollTop : 0;
  const expandMain = main.querySelector('#today-main-more')?.open;
  const capture = main.querySelector('#quick-idea-title');
  const focusedCapture = capture && document.activeElement === capture;
  const timelineScroll = document.querySelector('.gantt-scroll')?.scrollLeft || 0;
  const canvas = main.querySelector('.canvas-scroll');
  const canvasScroll = renderedPage === page && canvas ? [canvas.scrollLeft, canvas.scrollTop] : [0, 0];
  const boardScroll = document.querySelector('#task-board')?.scrollLeft || 0;
  for (const nav of document.querySelectorAll('[data-page]')) {
    const kind = nav.dataset.page;
    if (kind === page) nav.setAttribute('aria-current', 'page');
    else nav.removeAttribute('aria-current');
    if (current[kind]) nav.querySelector('small').textContent = current[kind].length || '';
  }
  main.setAttribute('aria-busy', String(page !== 'guide' && !state.loaded && !state.failed));
  document.querySelector('#topbar-new').hidden = page === 'guide';
  document.querySelector('#topbar-new span:last-child').textContent = page === 'flow' ? '记一条心流' : ['idea', 'canvas-idea'].includes(page) ? '新建选题' : ['overview', 'gantt', 'task', 'canvas-task'].includes(page) ? '新建任务' : '新建记录';
  if (page === 'guide') {
    if (renderedPage !== page || !main.querySelector('#quickstart')) {
      main.innerHTML = '<article class="panel markdown quickstart" id="quickstart"><p class="loading">正在读取上手指南…</p></article>';
      loadGuide(main.querySelector('#quickstart'));
    }
  } else if (state.loaded) {
    if (page === 'overview') {
      main.innerHTML = workOverview(expandMain) + reportPanel();
      loadReport();
    }
    else if (page.startsWith('canvas-')) {
      const kind = page.slice(7);
      main.innerHTML = canvasPage(kind);
      mountCanvas(kind, canvasScroll);
    }
    else if (page === 'gantt') { main.innerHTML = ganttView(); mountGantt(); }
    else if (page === 'task') main.innerHTML = taskBoardPage();
    else if (page === 'idea') {
      main.innerHTML = ideaListPage();
      refreshIdeaSelection();
    }
    else if (page === 'flow') {
      if (!main.querySelector('#flow-form')) {
        main.innerHTML = flowPage();
        loadFlow();
      }
    }
    else if (page === 'knowledge') main.innerHTML = knowledgePage();
    else main.innerHTML = listPage(page);
    const restored = capture && document.getElementById(capture.id);
    if (restored) {
      restored.value = capture.value;
      if (focusedCapture) {
        restored.focus({ preventScroll: true });
        restored.setSelectionRange(capture.selectionStart, capture.selectionEnd);
      }
    }
    if (page === 'gantt') document.querySelector('.gantt-scroll').scrollLeft = timelineScroll;
    const taskBoard = document.querySelector('#task-board');
    if (taskBoard) taskBoard.scrollLeft = boardScroll;
  }
  else if (state.failed) main.innerHTML = '<div class="panel empty large"><h2>工作台暂时未连接</h2><p>启动本机工作台服务后重试。</p><button type="button" class="button secondary" data-action="refresh">重新连接</button></div>';
  workspaceScroll.scrollTop = scrollTop;
  renderedPage = page;
}

function renderSearch() {
  const words = queryInput.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = state.items.filter((item) => {
    const haystack = [item.title, item.summary, item.next_step, item.agent, item.source, item.experience, item.column, item.progress,
      item.verification, ...(item.materials || []).map(({ name }) => name)].join(' ').toLocaleLowerCase();
    return words.every((word) => haystack.includes(word));
  });
  document.querySelector('#search-results').innerHTML = matches.length
    ? `<div class="record-list">${matches.slice(0, 25).map((item) => row(item, { kindName: true })).join('')}</div>`
    : `<p>${words.length ? '没有找到匹配的记录。' : '工作台还没有记录。'}</p>`;
}

function refresh(force = false) {
  if (refreshRequest) return force ? refreshRequest.then(() => refresh()) : refreshRequest;
  refreshRequest = api('/api/items').then((data) => {
    const nextOrder = data.board_order || {};
    const changed = !state.loaded || JSON.stringify(state.items) !== JSON.stringify(data.items)
      || JSON.stringify(state.boardOrder) !== JSON.stringify(nextOrder);
    state.items = data.items;
    state.boardOrder = nextOrder;
    state.taskQuadrants = data.task_quadrants || {};
    state.ideaColumns = data.idea_columns || [];
    state.materialStates = data.material_states || {};
    state.skillPath = data.skill_path;
    state.vault = data.vault || '';
    state.vaultConfigured = data.vault_configured || false;
    state.loaded = true;
    state.failed = false;
    const connection = document.querySelector('#local-state');
    connection.classList.remove('offline');
    connection.innerHTML = '<span></span>本机存储';
    updateDate();
    if (changed || (route().page === 'gantt' && ganttState.today !== isoDate.format(new Date()))) {
      render();
      if (searchDialog.open) renderSearch();
    }
  }).catch(() => {
    const showError = !state.failed;
    state.failed = true;
    const connection = document.querySelector('#local-state');
    connection.classList.add('offline');
    connection.innerHTML = '<span></span>暂未连接';
    if (showError) render();
  }).finally(() => { refreshRequest = null; });
  return refreshRequest;
}

const renderer = window.markdownit({ html: false, linkify: true });
const slugify = (value) => value.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/\s+/g, '-');
renderer.renderer.rules.heading_open = (tokens, index, options, env, self) => {
  const slug = slugify(tokens[index + 1].content);
  if (slug) tokens[index].attrSet('id', `article-${slug}`);
  return self.renderToken(tokens, index, options);
};
renderer.renderer.rules.image = (tokens, index, options, env, self) => {
  const token = tokens[index];
  const alt = self.renderInlineAsText(token.children, options, env);
  const source = token.attrGet('src') || '';
  if (!env.itemId || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(source)) return escapeHtml(alt);
  let relative = source;
  try { relative = decodeURIComponent(source); } catch { /* keep the original path */ }
  const path = `/api/items/${env.itemId}/image?${new URLSearchParams({ path: relative })}`;
  return `<img loading="lazy" src="${escapeHtml(path)}" alt="${escapeHtml(alt)}">`;
};
renderer.renderer.rules.link_open = (tokens, index, options, env, self) => {
  const token = tokens[index];
  const href = token.attrGet('href') || '';
  if (/^(?:https?:|mailto:)/i.test(href)) {
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener noreferrer');
  } else {
    token.attrSet('title', href);
    token.attrSet('href', href.startsWith('#') ? href : '#');
    token.attrSet('data-action', href.startsWith('#') ? 'article-anchor' : 'copy-relative');
  }
  return self.renderToken(tokens, index, options);
};

function renderMarkdown(markdown, itemId) {
  return markdown.trim() ? renderer.render(markdown.replace(/^\uFEFF/, ''), { itemId }) : '<p class="loading">这篇文章还没有正文。</p>';
}

function closeButton(label = '关闭记录') {
  return `<button class="icon-button" type="button" data-action="close" aria-label="${label}">${icon('close')}</button>`;
}

function field(name, label, value, { hint = '', placeholder = '', limit = 140, area = false } = {}) {
  const id = `field-${name}`;
  const common = `id="${id}" name="${name}" maxlength="${limit}" placeholder="${escapeHtml(placeholder)}"${hint ? ` aria-describedby="${id}-hint"` : ''}`;
  const input = area ? `<textarea ${common} rows="2">${escapeHtml(value)}</textarea>`
    : `<input ${common} value="${escapeHtml(value)}"${name === 'title' ? ' required' : ''}>`;
  return `<div class="field"><label for="${id}">${label}</label>${input}${hint ? `<small id="${id}-hint">${hint}</small>` : ''}</div>`;
}

function statusField(kind, selected) {
  const options = Object.entries(KINDS[kind].statuses).map(([value, [label]]) => `<option value="${value}"${value === selected ? ' selected' : ''}>${label}</option>`).join('');
  return `<div class="field"><label for="field-status">${kind === 'share' ? '发布状态' : '状态'}</label><select id="field-status" name="status">${options}</select></div>`;
}

function relationField(kind, selected) {
  const options = state.items.filter((item) => item.kind === kind);
  if (!options.length) return '';
  const label = KINDS[kind].singular;
  return `<div class="field"><label for="field-${kind}">关联${label}</label><select id="field-${kind}" name="${kind}_id"><option value="">请选择${label}</option>
    ${options.map((item) => `<option value="${item.id}"${item.id === selected ? ' selected' : ''}>${escapeHtml(item.title)}</option>`).join('')}</select></div>`;
}

function articleSection(editor, values) {
  if (!editor.item) {
    return `<div class="doc-toolbar"><h3>Markdown 正文</h3></div>
      ${field('markdown', '新稿件', values.markdown, { area: true, limit: 1000000, placeholder: '# 文章标题' })}
      ${field('article_path', '已有 Markdown 路径', values.article_path, { limit: 2000, hint: '已有稿件可填写 Markdown 内容库中的文件路径。' })}`;
  }
  const article = editor.article;
  if (!article) return `<div class="field-error" role="alert">${escapeHtml(editor.articleError)}</div>`;
  return `<div class="doc-toolbar"><h3>Markdown 正文</h3><div class="doc-actions">
    <button class="button secondary" type="button" data-action="reload-article">${icon('refresh')}重读</button>
    <button class="button secondary" type="button" data-action="open-article">${icon('arrow-out')}用本机编辑器打开</button>
    <button class="button secondary" type="button" data-action="toggle-markdown" aria-pressed="false">${icon('edit')}编辑 Markdown</button>
  </div></div>
  <div class="markdown" id="markdown-view">${renderMarkdown(article.markdown, editor.item.id)}</div>
  <div class="field document-editor" id="markdown-editor" hidden><label for="field-markdown">Markdown 源文件</label><textarea id="field-markdown" name="markdown" rows="14" maxlength="1000000" spellcheck="false">${escapeHtml(article.markdown)}</textarea></div>
  <button type="button" class="button quiet" data-action="copy-article">${icon('copy')}复制文件路径</button><code class="article-path">${escapeHtml(article.path)}</code>`;
}

function relatedLinks(heading, links) {
  if (!links.length) return '';
  return `<div class="linked-record"><h3>${heading}</h3>${links.map((record) => `<div><a href="${itemHref(record)}">${escapeHtml(record.title)}</a></div>`).join('')}</div>`;
}

function taskFields(values, status) {
  const lanes = Object.entries(TASK_LANES).map(([key, lane]) => `<option value="${key}"${(values.lane || 'side') === key ? ' selected' : ''}>${lane.label}</option>`).join('');
  const lane = `<div class="field"><label for="field-lane">归类</label><select id="field-lane" name="lane">${lanes}</select></div>`;
  const quadrants = Object.entries(state.taskQuadrants).map(([key, label]) => `<option value="${key}"${values.quadrant === key ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('');
  const quadrant = `<div class="field"><label for="field-quadrant">四象限</label><select id="field-quadrant" name="quadrant"><option value="">待归类</option>${quadrants}</select></div>`;
  const date = (name, label) => `<div class="field"><label for="field-${name}">${label}</label><input id="field-${name}" type="date" name="${name}" min="0001-01-01" max="9999-12-31" value="${escapeHtml(values[name])}"></div>`;
  return `<div class="form-grid task-group-fields">${lane}${status}${quadrant}</div><div class="form-grid">${date('start_date', '计划开始')}${date('end_date', '计划结束')}</div>`;
}

function sourceLink(source) {
  try {
    const url = new URL(source);
    if (!['http:', 'https:', 'codex:', 'cursor:', 'claude:', 'workbuddy:'].includes(url.protocol)) return '';
    return `<a class="text-link task-source" href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">打开来源对话${icon('arrow-out')}</a>`;
  } catch { return ''; }
}

function renderEditor() {
  const editor = state.editor;
  const { kind, item } = editor;
  const meta = KINDS[kind];
  const values = item || editor.drafts[kind] || editor.seed || {};
  const title = item ? item.title : `新建${meta.singular}`;
  drawer.dataset.recordId = item?.id || '';
  const titleField = field('title', '标题', values.title, { placeholder: `为${meta.singular}起个标题` });
  const summaryLabel = { task: '说明', project: '当前进展', share: '摘要', idea: '准备讲什么' }[kind];
  const summary = field('summary', summaryLabel, values.summary, { area: true, limit: 4000, hint: kind === 'idea' ? '读者看完能做什么？' : '' });
  const source = field('source', '来源', values.source, { limit: 2000, placeholder: '项目目录、产物或对话链接' });
  const status = statusField(kind, values.status);
  const next = field('next_step', '下一步', values.next_step, { area: true, limit: 2000, placeholder: '下次打开工作台要接着做什么' });
  const tabs = item ? '' : `<div class="segmented" aria-label="记录类型">${Object.entries(KINDS).map(([value, entry]) =>
    `<button type="button" data-action="pick-kind" data-kind="${value}" aria-pressed="${kind === value}">${entry.singular}</button>`).join('')}</div>`;
  let fields = `${titleField}${summary}${source}${status}`;
  if (kind === 'task') {
    fields = `${titleField}${taskFields(values, status)}${next}${summary}${source}${sourceLink(values.source)}${relationField('project', values.project_id)}${relationField('idea', values.idea_id)}`;
  }
  if (kind === 'project') {
    const links = item ? state.items.filter((record) => record.project_id === item.id) : [];
    fields = `${titleField}${summary}${next}${source}${status}
      ${relatedLinks('关联任务', links.filter((record) => record.kind === 'task'))}${relatedLinks('关联选题', links.filter((record) => record.kind === 'idea'))}${relatedLinks('关联文章', links.filter((record) => record.kind === 'share'))}`;
  }
  if (kind === 'idea') {
    const links = item ? state.items.filter((record) => record.idea_id === item.id) : [];
    fields = titleField + summary + ideaEditorFields(values, status, source, Boolean(item)) + relatedLinks('关联任务', links.filter((record) => record.kind === 'task'))
      + relatedLinks('从这条选题写出的文章', links.filter((record) => record.kind === 'share'));
  }
  if (kind === 'share') {
    const publish = item
      ? `<div class="share-workflow">${status}
          ${item.knowledge_published && item.knowledge_path
            ? `<span class="chip green">${icon('check')}已沉淀到知识库 · ${escapeHtml(item.knowledge_path)}</span>`
            : `<button type="button" class="button secondary" data-action="publish-knowledge">${icon('layers')}发布到知识库</button>`}
        </div>`
      : `<div class="share-workflow">${status}<label class="check-field"><input type="checkbox" name="knowledge_published"${values.knowledge_published ? ' checked' : ''}>已发布到知识库</label></div>`;
    const details = `${titleField}${summary}${source}${relationField('idea', values.idea_id)}${relationField('project', values.project_id)}`;
    const idea = itemById(values.idea_id);
    const origin = idea ? `<div class="origin-link"><span>来源选题</span><a href="${itemHref(idea)}" class="text-link">${escapeHtml(idea.title)}${icon('arrow-right')}</a></div>` : '';
    fields = item
      ? `${publish}${origin}${articleSection(editor, values)}<details class="record-details"><summary>稿件信息</summary><div class="fields">${details}</div></details>`
      : `${details}${publish}${articleSection(editor, values)}`;
  }
  const provenance = item ? `<div class="row-meta">${statusChips(item)}${kind === 'idea' ? ideaChips(item) : ''}${kind === 'task' ? laneChip(item) : ''}<span>${shortDate.format(new Date(item.updated_at))} 更新</span>${item.agent ? `<span>${escapeHtml(item.agent)}</span>` : ''}</div>` : '';
  let actions = item ? `<button type="button" class="button quiet" data-action="assistant" data-id="${item.id}">${icon('bulb')}交给助理</button>` : '';
  if (item && kind === 'project') {
    actions += `<button type="button" class="button quiet" data-action="copy-project-prompt">${icon('copy')}复制复盘指令</button>`;
    if (item.status === 'done') actions += `<button type="button" class="button secondary" data-action="new-topic">${icon('plus')}收进选题库</button>`;
  }
  if (item && kind === 'idea') actions += `<button type="button" class="button secondary" data-action="copy-writing-prompt">${icon('copy')}复制 AI 写稿指令</button>`;
  drawer.innerHTML = `<header class="dialog-heading">${kindIcon(kind)}<div><h2 id="record-title">${escapeHtml(title)}</h2>${provenance}</div>${closeButton()}</header>
    <form id="record-form" class="record-form"><div class="drawer-body">${tabs}<div class="fields">${fields}</div><div id="record-error" class="field-error" role="alert" hidden></div></div>
      <footer class="drawer-footer">${actions}<button type="button" class="button quiet" data-action="close">取消</button><button type="submit" class="button primary">${icon('check')}保存</button></footer>
    </form>`;
  editor.initial = formValues();
  if (!drawer.open) drawer.showModal();
}

function formValues() {
  const form = document.querySelector('#record-form');
  const data = new FormData(form);
  const values = Object.fromEntries(data);
  if (Object.hasOwn(values, 'quadrant')) values.quadrant = values.quadrant || null;
  for (const reference of ['project_id', 'idea_id']) {
    if (Object.hasOwn(values, reference)) values[reference] = values[reference] || null;
  }
  if (form.elements.knowledge_published) values.knowledge_published = form.elements.knowledge_published.checked;
  if (form.elements.priority) {
    values.priority = form.elements.priority.checked;
    const references = data.getAll('material_reference');
    values.materials = data.getAll('material_name').map((name, index) => ({ name: name.trim(), reference: references[index].trim() }))
      .filter(({ name, reference }) => name || reference);
    delete values.material_name;
    delete values.material_reference;
  }
  return values;
}

function dirty() {
  const editor = state.editor;
  if (!editor || !document.querySelector('#record-form')) return false;
  const hasContent = (draft) => ['title', 'summary', 'markdown', 'next_step', 'source', 'article_path', 'experience', 'progress', 'verification']
    .some((fieldName) => draft[fieldName]) || draft.materials?.length;
  return JSON.stringify(editor.initial) !== JSON.stringify(formValues()) || Object.values(editor.drafts || {}).some(hasContent);
}

function mayClose() {
  return !dirty() || window.confirm('当前记录还有改动未保存。确定离开？');
}

function openNew(kind, seed) {
  state.editor = { kind: KINDS[kind] ? kind : 'task', drafts: {}, seed };
  renderEditor();
  drawer.querySelector('[name="title"]').focus();
}

async function loadKnowledgeNotes() {
  try {
    const data = await api('/api/knowledge/notes');
    state.knowledgeNotes = data.notes || [];
    state.vault = data.vault || state.vault;
    state.vaultConfigured = data.configured;
  } catch (error) {
    state.knowledgeNotes = [];
    state.vaultConfigured = false;
  }
}

async function showKnowledgeNote(path) {
  const sequence = ++state.loadSequence;
  const stillViewingNote = () => sequence === state.loadSequence && route().page === 'knowledge' && route().id === path;
  try {
    const data = await api(`/api/knowledge/read?path=${encodeURIComponent(path)}`);
    if (!stillViewingNote()) return;
    state.editor = null;
    drawer.dataset.recordId = path;
    drawer.innerHTML = `<header class="dialog-heading"><span class="section-icon purple">${icon('file')}</span><div><h2 id="record-title">${escapeHtml(path)}</h2><p class="row-meta">知识库笔记 · 只读</p></div>${closeButton('关闭笔记')}</header>
      <div class="drawer-body"><div class="markdown">${renderMarkdown(data.markdown, null)}</div></div>`;
    if (!drawer.open) drawer.showModal();
  } catch (error) {
    if (!stillViewingNote()) return;
    state.editor = null;
    drawer.dataset.recordId = path;
    drawer.innerHTML = `<div class="dialog-heading"><h2 id="record-title">无法打开笔记</h2>${closeButton()}</div><div class="drawer-body">${escapeHtml(error.message)}</div>`;
    if (!drawer.open) drawer.showModal();
  }
}

async function showRecord(id, { reload = false } = {}) {
  const sequence = ++state.loadSequence;
  try {
    const data = await api(`/api/items/${encodeURIComponent(id)}`);
    if (sequence !== state.loadSequence || route().id !== id) return;
    if (data.item.kind !== route().page) history.replaceState(null, '', itemHref(data.item));
    state.editor = { kind: data.item.kind, item: data.item, article: data.article, articleError: data.article_error };
    renderEditor();
    if (reload) announce('已读取本机最新版本');
  } catch (error) {
    if (sequence !== state.loadSequence || route().id !== id) return;
    state.editor = null;
    drawer.dataset.recordId = id;
    drawer.innerHTML = `<div class="dialog-heading"><h2 id="record-title">无法打开记录</h2>${closeButton()}</div><div class="drawer-body">${escapeHtml(error.message)}</div>`;
    if (!drawer.open) drawer.showModal();
  }
}

function showError(container, error, reload = false) {
  container.hidden = false;
  container.innerHTML = `${escapeHtml(error.message)}${reload ? '<br><button class="button secondary" type="button" data-action="reload-article">重新读取记录</button>' : ''}`;
}

async function saveRecord(form) {
  const editor = state.editor;
  const values = { kind: editor.kind, ...formValues() };
  if (editor.item) Object.assign(values, { id: editor.item.id, revision: editor.item.revision });
  else values.create_only = true;
  if (editor.article && values.markdown !== editor.initial.markdown) values.markdown_hash = editor.article.markdown_hash;
  if (editor.item ? !values.markdown_hash : !values.markdown?.trim()) delete values.markdown;
  if (values.article_path !== undefined && !values.article_path.trim()) delete values.article_path;
  const save = form.querySelector('[type="submit"]');
  save.disabled = true;
  const errorBox = document.querySelector('#record-error');
  errorBox.hidden = true;
  try {
    const { item } = await api('/api/items', values);
    editor.initial = formValues();
    editor.drafts = {};
    if (route().id === item.id) await showRecord(item.id);
    else location.hash = itemHref(item);
    await refresh();
    announce('已保存到工作台');
  } catch (error) {
    showError(errorBox, error, Boolean(editor.item && error.status === 409));
    errorBox.scrollIntoView({ block: 'nearest' });
  } finally {
    save.disabled = false;
  }
}

function announce(message, success = true) {
  const destination = document.querySelector('dialog[open]') || document.body;
  destination.append(toast);
  toast.innerHTML = `${icon(success ? 'check' : 'clock')}${escapeHtml(message)}`;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3400);
}

async function copy(text, message) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    announce(message);
  } catch {
    const select = document.createElement('textarea');
    select.className = 'clipboard-fallback';
    select.value = text;
    (document.querySelector('dialog[open]') || document.body).append(select);
    select.select();
    const copied = document.execCommand('copy');
    select.remove();
    announce(copied ? message : '系统剪贴板暂不可用。', copied);
  }
}

function toggleMarkdown(button) {
  const preview = document.querySelector('#markdown-view');
  const editor = document.querySelector('#markdown-editor');
  const input = editor.querySelector('textarea');
  const editing = editor.hidden;
  editor.hidden = !editing;
  preview.hidden = editing;
  button.setAttribute('aria-pressed', String(editing));
  button.innerHTML = `${icon(editing ? 'file' : 'edit')}${editing ? '预览修改' : '编辑 Markdown'}`;
  if (editing) input.focus();
  else preview.innerHTML = renderMarkdown(input.value, state.editor.item.id);
}

function showSearch() {
  if (document.querySelector('dialog:modal')) return;
  queryInput.value = '';
  renderSearch();
  searchDialog.showModal();
  queryInput.focus();
}

function finishClosingDrawer() {
  if (drawer.open) return;
  const { page, id } = route();
  if (id && id === drawer.dataset.recordId) {
    state.loadSequence += 1;
    history.replaceState(null, '', `#${page}`);
  }
  state.editor = null;
  delete drawer.dataset.recordId;
  render();
}

function closeDrawer() {
  drawer.close();
  finishClosingDrawer();
}

function followRoute() {
  const { page, id } = route();
  const previous = state.editor?.item;
  if (drawer.open && previous?.id !== id && !mayClose()) {
    history.replaceState(null, '', previous ? itemHref(previous) : '#overview');
    return;
  }
  render();
  if (page === 'knowledge') {
    loadKnowledgeNotes().then(() => { if (route().page === 'knowledge') render(); });
    if (id) {
      showKnowledgeNote(id);
      return;
    }
  } else if (page === 'flow') {
    revealFlowEntry(id);
  } else if (id) {
    if (previous?.id !== id || !drawer.open) showRecord(id);
    return;
  }
  if (drawer.open) closeDrawer();
  else state.loadSequence += 1;
}

document.addEventListener('submit', (event) => {
  const form = event.target;
  if (form.id === 'record-form') {
    event.preventDefault();
    saveRecord(form);
  }
});

document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) {
    if (searchDialog.open && event.target.closest('.record-row')) searchDialog.close();
    return;
  }
  const { action, kind, filter } = target.dataset;
  const editor = state.editor;
  switch (action) {
    case 'new': {
      const page = route().page;
      if (page === 'flow') {
        const input = document.querySelector('#flow-form textarea');
        input?.focus();
        input?.scrollIntoView({ block: 'center' });
        break;
      }
      const lane = target.dataset.lane;
      const recordKind = kind || (page.startsWith('canvas-') ? page.slice(7) : Object.hasOwn(KINDS, page) ? page : 'task');
      const day = page === 'gantt' || lane === 'main' ? isoDate.format(new Date()) : null;
      const seed = { lane, start_date: day, end_date: day };
      if (target.dataset.boardMode) seed[target.dataset.boardMode] = target.dataset.boardGroup === 'unassigned' ? null : target.dataset.boardGroup;
      openNew(recordKind, recordKind === 'task' ? seed : null);
      break;
    }
    case 'close': {
      const dialog = target.closest('dialog');
      if (dialog !== drawer) dialog.close();
      else if (mayClose()) closeDrawer();
      break;
    }
    case 'pick-kind': {
      if (editor.kind === kind) break;
      const draft = formValues();
      editor.drafts[editor.kind] = draft;
      editor.drafts[kind] ||= { title: draft.title, summary: draft.summary, source: draft.source };
      editor.kind = kind;
      renderEditor();
      break;
    }
    case 'search':
      showSearch();
      break;
    case 'connect':
      document.querySelector('#import-error').hidden = true;
      connectDialog.showModal();
      break;
    case 'filter':
      state.filters[route().page] = filter;
      render();
      document.querySelector(`.filter[data-filter="${filter}"]`)?.focus();
      break;
    case 'task-filter':
      state.filters.task = filter;
      selectBoardMode('list');
      location.hash = '#task';
      break;
    case 'toggle-task':
      toggleTask(target.dataset.id, target);
      break;
    case 'gantt-step':
    case 'gantt-today':
    case 'gantt-size':
    case 'gantt-completed':
      moveGantt(target.dataset);
      break;
    case 'assistant':
      if (assistantState.busy) {
        announce('助理正在处理上一条消息。');
        break;
      }
      if (drawer.open) {
        if (!mayClose()) break;
        closeDrawer();
      }
      openAssistant(target.dataset.id);
      break;
    case 'refresh':
      refresh();
      break;
    case 'copy-prompt':
      copy(PROMPTS[Number(target.dataset.prompt)], '已复制同步指令');
      break;
    case 'copy-skill':
      copy(state.skillPath, '已复制 Skill 路径');
      break;
    case 'copy-project-prompt': {
      const item = editor.item;
      copy(`请用 personal-workbench Skill，读回项目「${item.title}」(${item.id}) 和相关成果，把遇到的问题、解决过程、踩过的坑和最后结果收进选题库。`, '已复制项目复盘指令');
      break;
    }
    case 'new-topic': {
      if (!mayClose()) break;
      const item = editor.item;
      history.replaceState(null, '', '#project');
      openNew('idea', { title: item.title, project_id: item.id, source: item.source, experience: item.summary });
      break;
    }
    case 'copy-writing-prompt': {
      const item = editor.item;
      copy(writingPrompt(item, formValues()), '已复制写稿指令和选题素材');
      break;
    }
    case 'copy-article':
      copy(editor.article.path, '已复制 Markdown 路径');
      break;
    case 'toggle-markdown':
      toggleMarkdown(target);
      break;
    case 'reload-article':
      if (mayClose()) showRecord(editor.item.id, { reload: true });
      break;
    case 'open-article':
      try {
        await api(`/api/items/${editor.item.id}/open`, {});
        announce('已打开本机 Markdown 文件');
      } catch (error) { announce(error.message, false); }
      break;
    case 'article-anchor': {
      event.preventDefault();
      let fragment = target.getAttribute('href').slice(1);
      try { fragment = decodeURIComponent(fragment); } catch { /* use the original fragment */ }
      document.getElementById(`article-${slugify(fragment)}`)?.scrollIntoView({ block: 'start' });
      break;
    }
    case 'copy-relative':
      event.preventDefault();
      copy(target.title, '已复制相对路径');
      break;
    case 'publish-knowledge': {
      const item = editor.item;
      const errorBox = document.querySelector('#record-error');
      errorBox.hidden = true;
      try {
        const result = await api('/api/knowledge/publish', { id: item.id });
        announce(`已沉淀到知识库：${result.path}`);
        await showRecord(item.id);
        await refresh();
      } catch (error) {
        showError(errorBox, error);
        errorBox.scrollIntoView({ block: 'nearest' });
      }
      break;
    }
    case 'import':
      document.querySelector('#import-file').click();
      break;
  }
});

document.querySelector('#import-file').addEventListener('change', async (event) => {
  const input = event.target;
  const [file] = input.files;
  if (!file) return;
  const errorBox = document.querySelector('#import-error');
  errorBox.hidden = true;
  try {
    if (file.size > 2_000_000) throw new Error('JSON 文件超过 2 MB。');
    let record;
    try { record = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
    catch { throw new Error('无法读取 JSON，请检查文件格式。'); }
    if (Array.isArray(record) || record?.items || record?.ideas || record?.kind === 'idea') {
      connectDialog.close();
      openIdeaImport(JSON.stringify(record, null, 2));
      return;
    }
    const { item } = await api('/api/items', record);
    connectDialog.close();
    location.hash = itemHref(item);
    await refresh();
    announce('已导入工作台');
  } catch (error) {
    showError(errorBox, error);
  } finally {
    input.value = '';
  }
});

drawer.addEventListener('cancel', (event) => {
  event.preventDefault();
  if (mayClose()) closeDrawer();
});
queryInput.addEventListener('input', renderSearch);
queryInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  const first = searchDialog.querySelector('.record-row');
  if (first) first.click();
});
document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    showSearch();
  }
});
window.addEventListener('hashchange', followRoute);
window.addEventListener('focus', () => refresh());
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

document.querySelector('#prompt-list').innerHTML = PROMPTS.map((prompt, index) =>
  `<button class="prompt" type="button" data-action="copy-prompt" data-prompt="${index}">${prompt}${icon('copy')}</button>`).join('');
if (!navigator.platform.includes('Mac')) document.querySelector('#search-shortcut').textContent = 'Ctrl K';
updateDate();
refresh().then(followRoute);
setInterval(() => { if (!document.hidden) refresh(); }, 6500);
