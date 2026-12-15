const ideaUI = { column: 'all', bulk: false, selected: new Set(), visible: [], preview: [], working: false };

function columnOptions(selected, empty = '待归类', extra = '') {
  return `${extra}<option value=""${selected == null || selected === '' ? ' selected' : ''}>${empty}</option>${state.ideaColumns.map((column) =>
    `<option value="${escapeHtml(column)}"${selected === column ? ' selected' : ''}>${escapeHtml(column)}</option>`).join('')}`;
}

function ideaRank(item) {
  if (item.status === 'archived') return 5;
  if (item.material_status === 'waiting') return 4;
  if (item.material_status === 'ready') return item.priority ? 0 : 2;
  return item.priority ? 1 : 3;
}

function ideaMatches(item, filter) {
  if (filter === 'all') return true;
  if (filter === 'priority') return item.priority;
  if (filter === 'ready' || filter === 'waiting') return item.material_status === filter;
  if (filter === 'experience') return Boolean(item.experience || item.progress);
  return item.status === filter;
}

function ideaChips(item) {
  const column = item.column ? `<span class="chip gray">${escapeHtml(item.column)}</span>` : '';
  const material = item.material_status === 'ready' ? '<span class="chip green">可写</span>'
    : item.material_status === 'waiting' ? '<span class="chip amber">等补素材</span>' : '';
  const count = item.materials?.length ? `<span>${item.materials.length} 项素材</span>` : '';
  return column + material + count;
}

function ideaRow(item) {
  const checked = ideaUI.selected.has(item.id);
  const select = ideaUI.bulk ? `<input type="checkbox" class="select-idea" data-select-idea="${item.id}" aria-label="选中「${escapeHtml(item.title)}」"${checked ? ' checked' : ''}>` : '';
  const starLabel = item.priority ? `取消「${item.title}」的优先写星标` : `给「${item.title}」加优先写星标`;
  const verify = item.material_status === 'waiting' && item.verification
    ? `<span class="row-description waiting-hint">待补 · ${escapeHtml(item.verification)}</span>` : '';
  return `<div class="idea-row">
    ${select}<button type="button" class="star-button${item.priority ? ' starred' : ''}" aria-label="${escapeHtml(starLabel)}" aria-pressed="${Boolean(item.priority)}" title="${escapeHtml(starLabel)}" data-action="idea-star" data-id="${item.id}">${item.priority ? '★' : '☆'}</button>
    <a class="idea-link" href="${itemHref(item)}"><span class="row-title">${escapeHtml(item.title)}</span>${item.summary ? `<span class="row-description">${escapeHtml(item.summary)}</span>` : ''}
    ${verify}<span class="row-meta">${statusChips(item)}${ideaChips(item)}</span></a>${icon('chevron', 'row-arrow')}
  </div>`;
}

function ideaBulkBar() {
  return `<form id="idea-bulk-form" class="idea-bulk-bar"${ideaUI.bulk ? '' : ' hidden'}>
    <label class="select-all"><input type="checkbox" id="select-visible-ideas">选当前列表</label><span id="idea-selection-count">已选 ${ideaUI.selected.size} 条</span>
    <select name="column" aria-label="批量改栏目">${columnOptions('keep', '清空栏目', '<option value="keep" selected>修改栏目</option>')}</select>
    <select name="priority" aria-label="批量改星标"><option value="keep">修改星标</option><option value="yes">加优先写</option><option value="no">取消优先写</option></select>
    <select name="material_status" aria-label="批量改素材状态"><option value="keep">修改素材状态</option><option value="ready">可写</option><option value="waiting">等补素材</option><option value="unreviewed">未核对</option></select>
    <button type="submit" class="button primary"${ideaUI.selected.size ? '' : ' disabled'}>应用修改</button></form>`;
}

function ideaListPage() {
  const all = state.items.filter((item) => item.kind === 'idea');
  const column = ideaUI.column;
  const channel = all.filter((item) => column === 'all' || (item.column || '') === column);
  const filter = state.filters.idea || 'all';
  const visible = channel.filter((item) => ideaMatches(item, filter)).sort((a, b) => ideaRank(a) - ideaRank(b) || b.created_at.localeCompare(a.created_at));
  ideaUI.visible = visible;
  const filterOptions = { all: '全部', priority: '优先写', ready: '可写', waiting: '等补素材', new: '待筛选', selected: '已选用', archived: '已归档' };
  const filters = Object.entries(filterOptions).map(([key, label]) => `<button class="filter" type="button" data-action="filter" data-filter="${key}" aria-pressed="${filter === key}">${label}<small>${channel.filter((item) => ideaMatches(item, key)).length}</small></button>`).join('');
  const allColumns = `<option value="all"${column === 'all' ? ' selected' : ''}>全部栏目</option>`;
  return `<section class="list-page ideas-page">
    <header class="page-heading ideas-heading">${kindIcon('idea')}<div><h1>选题库</h1><p>先记下想法，写之前再看栏目、星标和素材。</p></div>
      <div class="idea-actions"><a class="button secondary" href="#canvas-idea">自由画板</a><button type="button" class="button secondary" data-action="idea-analyze">${icon('bulb')}分析优先级</button><button type="button" class="button secondary" data-action="idea-import">${icon('download')}批量录入</button></div></header>
    <form id="quick-idea-form" class="idea-quick"><label for="quick-idea-title">${icon('plus')}随手记一个</label><input id="quick-idea-title" name="title" required maxlength="140" placeholder="写一句标题就能存" autocomplete="off"><button type="submit" class="button primary">记下</button></form>
    <div class="idea-filters"><div class="filters" aria-label="筛选选题">${filters}</div><div class="idea-actions"><select id="idea-column-filter" aria-label="按知识库栏目筛选">${columnOptions(column, '待归类', allColumns)}</select><button type="button" class="button quiet" data-action="idea-bulk" aria-pressed="${ideaUI.bulk}">${ideaUI.bulk ? '结束批量编辑' : '批量编辑'}</button></div></div>
    ${ideaBulkBar()}
    <div class="panel idea-list">${visible.length ? visible.map(ideaRow).join('') : `<div class="empty large">${kindIcon('idea')}<h2>${all.length ? '这个筛选下还没有选题' : '还没有选题'}</h2><p>${all.length ? '换一个栏目或素材状态查看。' : '写一句标题，之后可以再补素材。'}</p></div>`}</div>
  </section>`;
}

function ideaMaterialRow(material = {}, index = -1) {
  const name = material.name || '';
  const reference = material.reference || '';
  const label = escapeHtml(name || '这项素材');
  const remote = /^https?:\/\//i.test(reference);
  const open = remote ? `<a class="icon-button material-open" href="${escapeHtml(reference)}" target="_blank" rel="noopener noreferrer" aria-label="打开${label}" title="打开${label}">${icon('arrow-out')}</a>`
    : `<button type="button" class="icon-button material-open" data-action="idea-material-open" data-index="${index}" aria-label="打开${label}" title="打开${label}">${icon('arrow-out')}</button>`;
  return `<div class="material-row" data-original-reference="${escapeHtml(reference)}">
    <input name="material_name" maxlength="120" aria-label="素材名称" placeholder="名称，如成片" value="${escapeHtml(name)}">
    <input name="material_reference" maxlength="2000" aria-label="素材路径或链接" placeholder="粘贴路径或链接" value="${escapeHtml(reference)}">
    <span class="material-actions">${index >= 0 ? open : ''}<button type="button" class="icon-button" data-action="idea-material-remove" aria-label="移除${label}" title="移除${label}">${icon('close')}</button></span>
  </div>`;
}

function ideaEditorFields(item, status, source, saved) {
  const choices = Object.entries(state.materialStates).map(([value, label]) => `<option value="${value}"${value === item.material_status ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('');
  const materials = item.materials || [];
  const notes = field('experience', '当时怎么做的', item.experience, { area: true, limit: 12000 })
    + field('progress', '做到哪一步', item.progress, { area: true, limit: 4000 })
    + field('verification', '写之前还要补什么', item.verification, { area: true, limit: 4000, placeholder: '例如，成交情况待核实' });
  return `<div class="form-grid"><div class="field"><label for="field-column">知识库栏目</label><select id="field-column" name="column">${columnOptions(item.column)}</select></div>${status}</div>
    <div class="form-grid"><div class="field"><label for="field-material-status">素材状态</label><select id="field-material-status" name="material_status">${choices}</select></div>
    <label class="check-field priority-input"><input type="checkbox" name="priority"${item.priority ? ' checked' : ''}>★ 优先写</label></div>
    <section class="material-section"><div class="material-heading"><h3>素材${materials.length ? ` <small>${materials.length} 项</small>` : ''}</h3><button type="button" class="button quiet" data-action="idea-material-add">${icon('plus')}添加素材</button></div>
      <div id="idea-materials">${materials.map((material, index) => ideaMaterialRow(material, saved ? index : -1)).join('')}</div></section>
    <details class="record-details"${item.experience || item.progress || item.verification ? ' open' : ''}><summary>复盘笔记</summary><div class="fields">${notes}${source}${relationField('project', item.project_id)}</div></details>`;
}

function writingPrompt(item, values) {
  const current = { ...item, ...values };
  const lines = [`请用 personal-workbench Skill 读回选题「${current.title}」(${item.id}) 和关联项目。写成一篇可对外分享的 Markdown，保存到待分享计划并关联原选题。`];
  if (current.column) lines.push(`知识库栏目 · ${current.column}`);
  if (current.summary) lines.push(`准备讲什么 · ${current.summary}`);
  if (current.materials?.length) lines.push('素材', ...current.materials.map((entry) => `- ${entry.name} — ${entry.reference}`));
  if (current.source) lines.push(`来源 · ${current.source}`);
  if (current.experience) lines.push(`当时怎么做的 · ${current.experience}`);
  if (current.progress) lines.push(`做到哪一步 · ${current.progress}`);
  if (current.verification) lines.push(`写之前还要补什么 · ${current.verification}`);
  if (current.material_status === 'waiting') lines.push('这条选题标记为等补素材。');
  lines.push('请核对可访问的素材和复盘。将待核验项明示为待核验。');
  return lines.join('\n\n');
}

function refreshIdeaSelection() {
  const form = document.querySelector('#idea-bulk-form');
  if (!form) return;
  const count = ideaUI.visible.filter((item) => ideaUI.selected.has(item.id)).length;
  const selectAll = form.querySelector('#select-visible-ideas');
  selectAll.checked = ideaUI.visible.length > 0 && count === ideaUI.visible.length;
  selectAll.indeterminate = count > 0 && count < ideaUI.visible.length;
  selectAll.disabled = !ideaUI.visible.length;
  form.querySelector('#idea-selection-count').textContent = `已选 ${ideaUI.selected.size} 条`;
  form.querySelector('[type="submit"]').disabled = !ideaUI.selected.size;
}

async function createQuickIdea(form) {
  const button = form.querySelector('[type="submit"]');
  const title = form.elements.title.value.trim();
  if (button.disabled) return;
  if (!title) return announce('先写一句标题。', false);
  button.disabled = true;
  try {
    await api('/api/items', { kind: 'idea', title, column: ideaUI.column === 'all' ? null : ideaUI.column || null, create_only: true });
    form.reset();
    state.filters.idea = 'all';
    await refresh();
    announce('已存入选题库');
  } catch (error) { announce(error.message, false); }
  finally { button.disabled = false; }
}

async function bulkEditIdeas(form) {
  const changes = Object.fromEntries([...new FormData(form)].filter(([, value]) => value !== 'keep'));
  if (Object.hasOwn(changes, 'priority')) changes.priority = changes.priority === 'yes';
  if (!Object.keys(changes).length) return announce('请选择想改的栏目、星标或素材状态。', false);
  const selection = state.items.filter((item) => ideaUI.selected.has(item.id)).map(({ id, revision }) => ({ id, revision }));
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    const result = await api('/api/ideas/edit', { selection, changes });
    ideaUI.selected.clear();
    ideaUI.bulk = false;
    await refresh();
    render();
    announce(`已更新 ${result.items.length} 条选题`);
  } catch (error) { announce(error.message, false); }
  finally { button.disabled = false; }
}

async function starIdea(button, id) {
  const item = itemById(id);
  if (!item) return;
  button.disabled = true;
  try {
    await api('/api/items', { id, revision: item.revision, priority: !item.priority });
    await refresh();
    announce(item.priority ? '已取消星标' : '已设为优先写');
  } catch (error) { announce(error.message, false); }
  finally { button.disabled = false; }
}

function ideaImportDialog() {
  return document.querySelector('#idea-import-dialog');
}

function openIdeaImport(text = '') {
  const dialog = ideaImportDialog();
  dialog.querySelector('#idea-import-text').value = text;
  dialog.querySelector('#idea-import-column').innerHTML = columnOptions(ideaUI.column === 'all' ? null : ideaUI.column, '保留待归类');
  ideaUI.preview = [];
  ideaUI.working = false;
  dialog.querySelector('#idea-import-error').hidden = true;
  paintIdeaPreview();
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('textarea').focus();
}

function paintImportCount() {
  const dialog = ideaImportDialog();
  const rows = ideaUI.preview;
  const count = rows.filter((row) => row.selected).length;
  dialog.querySelector('#idea-import-count').textContent = rows.length ? `识别 ${rows.length} 条 · 已选 ${count} 条` : '';
  dialog.querySelector('#idea-import-commit').disabled = !count || ideaUI.working;
  dialog.querySelector('#idea-import-preview-button').disabled = ideaUI.working;
}

function paintIdeaPreview() {
  const root = ideaImportDialog().querySelector('#idea-import-preview');
  root.innerHTML = ideaUI.preview.map((row, index) => {
    const item = row.item || {};
    const disabled = row.error || row.duplicate === 'exact';
    const duplicateNames = row.duplicates.map((match) => `「${match.title}」`).join('、');
    const flags = [row.error, ...row.warnings];
    if (row.duplicate) flags.push(`${row.duplicate === 'exact' ? '已有同名' : '疑似重复'} · ${duplicateNames}`);
    return `<div class="idea-preview-row"><input type="checkbox" data-preview-check="${index}" aria-label="保存「${escapeHtml(item.title || row.title || `第 ${row.row} 条`)}」"${row.selected ? ' checked' : ''}${disabled ? ' disabled' : ''}>
      <div><strong>${escapeHtml(item.title || row.title || `第 ${row.row} 条`)}</strong>${flags.filter(Boolean).map((flag) => `<p class="preview-warning">${escapeHtml(flag)}</p>`).join('')}</div>
      <select data-preview-column="${index}" aria-label="第 ${row.row} 条的知识库栏目"${disabled ? ' disabled' : ''}>${columnOptions(item.column)}</select>
      <label class="check-field"><input type="checkbox" data-preview-priority="${index}"${item.priority ? ' checked' : ''}${disabled ? ' disabled' : ''}>★ 优先写</label></div>`;
  }).join('');
  paintImportCount();
}

async function previewIdeaImport(form) {
  if (ideaUI.working) return;
  const errorBox = document.querySelector('#idea-import-error');
  errorBox.hidden = true;
  ideaUI.working = true;
  ideaUI.preview = [];
  paintIdeaPreview();
  try {
    const text = form.elements.text.value;
    const column = form.elements.column.value || null;
    const result = await api('/api/ideas/preview', { text, column });
    if (form.elements.text.value === text && (form.elements.column.value || null) === column) {
      ideaUI.preview = result.rows.map((row) => ({ ...row, selected: Boolean(row.item && !row.duplicate) }));
    }
  } catch (error) { showError(errorBox, error); }
  finally {
    ideaUI.working = false;
    paintIdeaPreview();
  }
}

async function commitIdeaImport() {
  if (ideaUI.working) return;
  const items = ideaUI.preview.filter((row) => row.selected && row.item).map((row) => row.item);
  if (!items.length) return;
  const errorBox = document.querySelector('#idea-import-error');
  errorBox.hidden = true;
  ideaUI.working = true;
  paintImportCount();
  try {
    const result = await api('/api/ideas/import', { items });
    ideaImportDialog().close();
    ideaUI.column = 'all';
    state.filters.idea = 'all';
    ideaUI.selected = new Set(result.saved.map((item) => item.id));
    ideaUI.bulk = result.saved.length > 1;
    location.hash = '#idea';
    await refresh();
    render();
    announce(`已保存 ${result.saved.length} 条选题${result.skipped.length ? `，发现 ${result.skipped.length} 条同名` : ''}`);
  } catch (error) { showError(errorBox, error); }
  finally {
    ideaUI.working = false;
    paintImportCount();
  }
}

function invalidateIdeaPreview() {
  if (!ideaUI.preview.length) return;
  ideaUI.preview = [];
  paintIdeaPreview();
}

document.addEventListener('submit', (event) => {
  const entries = { 'quick-idea-form': createQuickIdea, 'idea-bulk-form': bulkEditIdeas, 'idea-import-form': previewIdeaImport };
  const action = entries[event.target.id];
  if (!action) return;
  event.preventDefault();
  action(event.target);
});

document.addEventListener('change', (event) => {
  const target = event.target;
  if (target.id === 'idea-column-filter') {
    ideaUI.column = target.value;
    render();
    document.querySelector('#idea-column-filter')?.focus();
    return;
  }
  if (target.id === 'select-visible-ideas') {
    for (const input of document.querySelectorAll('[data-select-idea]')) {
      input.checked = target.checked;
      if (input.checked) ideaUI.selected.add(input.dataset.selectIdea);
      else ideaUI.selected.delete(input.dataset.selectIdea);
    }
    refreshIdeaSelection();
    return;
  }
  if (target.dataset.selectIdea) {
    if (target.checked) ideaUI.selected.add(target.dataset.selectIdea);
    else ideaUI.selected.delete(target.dataset.selectIdea);
    refreshIdeaSelection();
  }
  if (target.id === 'idea-import-column') invalidateIdeaPreview();
  if (target.dataset.previewCheck !== undefined) {
    ideaUI.preview[Number(target.dataset.previewCheck)].selected = target.checked;
    paintImportCount();
  }
  if (target.dataset.previewColumn !== undefined) ideaUI.preview[Number(target.dataset.previewColumn)].item.column = target.value || null;
  if (target.dataset.previewPriority !== undefined) ideaUI.preview[Number(target.dataset.previewPriority)].item.priority = target.checked;
});

document.addEventListener('input', (event) => {
  const target = event.target;
  if (target.id === 'idea-import-text') invalidateIdeaPreview();
  if (target.name !== 'material_reference') return;
  const row = target.closest('.material-row');
  const open = row?.querySelector('.material-open');
  if (open) open.hidden = row.dataset.originalReference !== target.value;
});

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action^="idea-"]');
  if (!button) return;
  const { action, id, index } = button.dataset;
  switch (action) {
    case 'idea-star':
      starIdea(button, id);
      break;
    case 'idea-bulk':
      ideaUI.bulk = !ideaUI.bulk;
      if (!ideaUI.bulk) ideaUI.selected.clear();
      render();
      break;
    case 'idea-import':
      openIdeaImport();
      break;
    case 'idea-commit':
      commitIdeaImport();
      break;
    case 'idea-analyze':
      openAssistant(null, '帮我分析选题库的写稿优先级，哪些现在能写，哪些还要补素材？');
      break;
    case 'idea-material-add': {
      const root = document.querySelector('#idea-materials');
      root.insertAdjacentHTML('beforeend', ideaMaterialRow());
      root.lastElementChild.querySelector('input').focus();
      break;
    }
    case 'idea-material-remove':
      button.closest('.material-row').remove();
      break;
    case 'idea-material-open':
      try {
        await api(`/api/items/${state.editor.item.id}/materials/${index}`, {});
        announce('已交给系统打开');
      } catch (error) { announce(error.message, false); }
      break;
  }
});
