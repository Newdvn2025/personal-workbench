const BOARD_MODES = {
  status: { label: '状态看板', detail: '拖到待办、进行中或已完成，也可以调整一列里的顺序。' },
  lane: { label: '主支线', detail: '按主线、支线、稍后做和灵感看任务。' },
  quadrant: { label: '四象限', detail: '按重要程度和紧急程度摆放。待归类的卡片放在象限下方。' },
  list: { label: '列表', detail: '用筛选查找任务，或打开详情修改安排。' },
};
const board = { mode: 'status', drag: null, highlight: null, pending: false, keyboard: null, deferRender: false };
try {
  const saved = localStorage.getItem('workbench.taskBoardMode');
  if (Object.hasOwn(BOARD_MODES, saved)) board.mode = saved;
} catch { /* the board still works without local preferences */ }

function modeControls() {
  return `<div class="board-toolbar"><div class="segmented board-modes" aria-label="任务视图">${Object.entries(BOARD_MODES).map(([mode, view]) =>
    `<button type="button" data-action="board-mode" data-mode="${mode}" aria-pressed="${mode === board.mode}">${view.label}</button>`).join('')}</div>
    <p>${BOARD_MODES[board.mode].detail}</p></div>`;
}

function groupsFor(mode) {
  if (mode === 'lane') return TASK_LANES;
  if (mode === 'quadrant') {
    const colors = { urgent_important: 'amber', important: 'purple', urgent: 'blue', neither: 'gray' };
    return Object.fromEntries(Object.entries({ ...state.taskQuadrants, unassigned: '待归类' }).map(([key, label]) =>
      [key, { label, color: colors[key] || 'gray' }]));
  }
  return Object.fromEntries(Object.entries(KINDS.task.statuses).map(([key, [label, color]]) => [key, { label, color }]));
}

function taskGroup(item, mode) {
  return item[mode] || 'unassigned';
}

function groupTasks(mode, group) {
  const ranks = state.boardOrder[mode] || {};
  return state.items.filter((item) => item.kind === 'task' && taskGroup(item, mode) === group)
    .sort((a, b) => (ranks[a.id] ?? Infinity) - (ranks[b.id] ?? Infinity) || taskOrder(a, b));
}

function boardCard(item, mode) {
  const note = item.next_step || item.summary;
  const dates = scheduleLabel(item);
  return `<article class="board-card${item.status === 'done' ? ' board-card-done' : ''}" data-task-card="${item.id}" draggable="true">
    <header><button class="board-grip" type="button" data-action="board-move" data-id="${item.id}" aria-label="移动「${escapeHtml(item.title)}」" title="拖动卡片，或点此选择位置"><span aria-hidden="true"></span></button>
      <a class="board-card-title" href="${itemHref(item)}" draggable="false">${escapeHtml(item.title)}</a>${taskToggle(item)}</header>
    ${note ? `<p>${escapeHtml(note)}</p>` : ''}
    <div class="row-meta">${mode !== 'status' ? statusChips(item) : ''}${mode !== 'lane' ? laneChip(item) : ''}${dates ? `<span>${icon('calendar')}${dates}</span>` : ''}${item.agent ? `<span>${escapeHtml(item.agent)}</span>` : ''}</div>
  </article>`;
}

function boardColumn(mode, group, info) {
  const items = groupTasks(mode, group);
  return `<section class="board-column board-${info.color}" data-task-group="${group}" aria-label="${info.label}">
    <header><span class="board-column-dot"></span><h2>${info.label}</h2><span class="board-count">${items.length}</span>
      <button type="button" class="icon-button board-add" data-action="new" data-kind="task" data-board-mode="${mode}" data-board-group="${group}" aria-label="在${info.label}新建任务">${icon('plus')}</button></header>
    <div class="board-cards">${items.length ? items.map((item) => boardCard(item, mode)).join('') : '<p class="board-empty">可将任务拖到这里</p>'}<div class="board-drop-end" aria-hidden="true"></div></div>
  </section>`;
}

function taskBoardPage() {
  const mode = board.mode;
  if (mode === 'list') return `<div class="canvas-entry"><a class="button secondary" href="#canvas-task">自由画板</a></div>${listPage('task')}`;
  const groups = Object.entries(groupsFor(mode));
  const tiles = groups.filter(([key]) => key !== 'unassigned').map(([key, info]) => boardColumn(mode, key, info)).join('');
  const unassigned = mode === 'quadrant' ? boardColumn(mode, 'unassigned', groupsFor(mode).unassigned) : '';
  const count = state.items.filter((item) => item.kind === 'task').length;
  return `<section class="task-board-page"><header class="work-heading"><div><h1>全部任务</h1><p>${count} 张任务卡片</p></div><a class="button secondary" href="#canvas-task">自由画板</a></header>
    ${modeControls()}<div class="task-board board-view-${mode}" id="task-board" tabindex="0" aria-label="${BOARD_MODES[mode].label}">${tiles}</div>${unassigned}</section>`;
}

function selectBoardMode(mode) {
  if (!Object.hasOwn(BOARD_MODES, mode)) return;
  board.mode = mode;
  try { localStorage.setItem('workbench.taskBoardMode', mode); }
  catch { /* keep the selected mode until this page is closed */ }
  if (route().page !== 'task') return;
  render();
  document.querySelector(`.board-modes [data-mode="${mode}"]`)?.focus();
}

function moveTaskMenu(id) {
  const item = itemById(id);
  const mode = board.mode;
  if (item?.kind !== 'task' || mode === 'list') return;
  board.keyboard = { id, mode, revision: item.revision };
  const dialog = document.querySelector('#task-move-dialog');
  const form = dialog.querySelector('form');
  dialog.querySelector('#task-move-name').textContent = item.title;
  const picker = form.elements.group;
  picker.replaceChildren(...Object.entries(groupsFor(mode)).map(([key, info]) => new Option(info.label, key)));
  picker.value = taskGroup(item, mode);
  fillMovePositions(form);
  dialog.showModal();
}

function fillMovePositions(form) {
  if (!board.keyboard) return;
  const { id, mode } = board.keyboard;
  const tasks = groupTasks(mode, form.elements.group.value).filter((item) => item.id !== id);
  form.elements.position.replaceChildren(new Option('放在分组末尾', ''), ...tasks.map((item) => new Option(`放在「${item.title}」之前`, item.id)));
}

async function submitBoardMove(payload, onSuccess) {
  if (board.pending) return;
  board.pending = true;
  try {
    await api('/api/tasks/move', payload);
    onSuccess?.();
    await refresh(true);
    announce('已保存卡片位置');
  } catch (error) {
    if (error.status === 409) await refresh(true);
    announce(error.message, false);
  } finally { board.pending = false; }
}

function clearDropMark() {
  if (!board.highlight) return;
  board.highlight.column.classList.remove('board-over');
  board.highlight.line.classList.remove('board-drop-mark');
  board.highlight = null;
}

function dropPosition(column, y) {
  const peers = [...column.querySelectorAll('[data-task-card]')].filter((peer) => peer.dataset.taskCard !== board.drag.id);
  const anchor = peers.find((peer) => {
    const box = peer.getBoundingClientRect();
    return y < box.top + box.height / 2;
  });
  return { before: anchor?.dataset.taskCard || null, line: anchor || column.querySelector('.board-drop-end') };
}

function previewBoardDrop(column, y) {
  const position = dropPosition(column, y);
  if (board.highlight?.column !== column || board.highlight?.line !== position.line) {
    clearDropMark();
    column.classList.add('board-over');
    position.line.classList.add('board-drop-mark');
    board.highlight = { column, line: position.line };
  }
  return position;
}

function endBoardDrag() {
  if (board.drag) board.drag.card.classList.remove('board-dragging');
  board.drag = null;
  clearDropMark();
  if (board.deferRender) {
    board.deferRender = false;
    render();
  }
}

document.addEventListener('dragstart', (event) => {
  const card = event.target.closest('[data-task-card]');
  if (!card) return;
  const item = itemById(card.dataset.taskCard);
  if (!item || !event.dataTransfer || board.pending) {
    event.preventDefault();
    return;
  }
  board.drag = { id: item.id, revision: item.revision, mode: board.mode, card };
  event.dataTransfer.setData('text/plain', item.id);
  event.dataTransfer.effectAllowed = 'move';
  requestAnimationFrame(() => { if (board.drag?.card === card) card.classList.add('board-dragging'); });
});

document.addEventListener('dragover', (event) => {
  if (!board.drag || board.drag.mode !== board.mode) return;
  const column = event.target.closest('[data-task-group]');
  if (!column) { clearDropMark(); return; }
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  previewBoardDrop(column, event.clientY);
});

document.addEventListener('drop', (event) => {
  if (!board.drag || board.drag.mode !== board.mode) return;
  const column = event.target.closest('[data-task-group]');
  if (!column) { endBoardDrag(); return; }
  event.preventDefault();
  const { before } = dropPosition(column, event.clientY);
  const { id, revision, mode } = board.drag;
  endBoardDrag();
  submitBoardMove({ id, revision, mode, group: column.dataset.taskGroup, before });
});

document.addEventListener('dragend', endBoardDrag);

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action^="board-"]');
  if (button?.dataset.action === 'board-mode') selectBoardMode(button.dataset.mode);
  if (button?.dataset.action === 'board-move') moveTaskMenu(button.dataset.id);
});

const moveForm = document.querySelector('#task-move-form');
moveForm.elements.group.addEventListener('change', () => fillMovePositions(moveForm));
moveForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!board.keyboard) return;
  submitBoardMove({ ...board.keyboard, group: moveForm.elements.group.value, before: moveForm.elements.position.value || null },
    () => document.querySelector('#task-move-dialog').close());
});
