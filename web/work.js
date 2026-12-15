const TASK_LANES = {
  main: { label: '主线', color: 'purple', icon: 'layers' },
  side: { label: '支线', color: 'blue', icon: 'file' },
  later: { label: '稍后做', color: 'gray', icon: 'clock' },
  spark: { label: '灵感', color: 'amber', icon: 'bulb' },
};
const ganttState = { start: '', days: 14, width: 53, taskWidth: 214, showDone: true, follow: true };
let ganttDrag = null;

function dateAt(day) {
  return new Date(`${day}T12:00:00Z`);
}

function shiftDay(day, count) {
  return new Date(dateAt(day).getTime() + count * DAY).toISOString().slice(0, 10);
}

function monday(day) {
  return shiftDay(day, -((dateAt(day).getUTCDay() + 6) % 7));
}

function showDay(day) {
  return shortDate.format(dateAt(day));
}

function taskSchedule(item) {
  const start = item.start_date || item.end_date;
  const end = item.end_date || start;
  return { start, end };
}

function scheduleLabel(item) {
  const { start, end } = taskSchedule(item);
  if (!start) return '';
  return start === end ? showDay(start) : `${showDay(start)} – ${showDay(end)}`;
}

function taskOrder(a, b) {
  const rank = { doing: 0, todo: 1, done: 2 };
  return rank[a.status] - rank[b.status]
    || (a.end_date || a.start_date || '9999').localeCompare(b.end_date || b.start_date || '9999')
    || b.updated_at.localeCompare(a.updated_at);
}

function laneChip(item) {
  const lane = TASK_LANES[item.lane];
  return lane ? `<span class="chip ${lane.color}">${lane.label}</span>` : '';
}

function taskToggle(item) {
  const done = item.status === 'done';
  const label = done ? `把「${item.title}」恢复为待办` : `标记「${item.title}」完成`;
  return `<button type="button" class="task-toggle${done ? ' checked' : ''}" data-action="toggle-task" data-id="${item.id}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${done ? icon('check') : '<span aria-hidden="true"></span>'}</button>`;
}

function taskRow(item, { showLane = false } = {}) {
  const { end } = taskSchedule(item);
  const overdue = item.status !== 'done' && end && end < isoDate.format(new Date());
  const schedule = scheduleLabel(item);
  return `<div class="task-row${item.status === 'done' ? ' is-complete' : ''}">
    ${taskToggle(item)}<a href="${itemHref(item)}" class="task-link">
      <span class="row-title">${escapeHtml(item.title)}</span>
      ${item.next_step ? `<span class="row-description">${escapeHtml(item.next_step)}</span>` : ''}
      <span class="row-meta">${statusChips(item)}${showLane ? laneChip(item) : ''}${schedule ? `<span${overdue ? ' class="stale-text"' : ''}>${overdue ? '已过计划日期 · ' : ''}${schedule}</span>` : ''}${item.agent ? `<span>${escapeHtml(item.agent)}</span>` : ''}</span>
    </a>${icon('chevron', 'row-arrow')}
  </div>`;
}

function taskRows(items, options) {
  return `<div class="task-list">${items.map((item) => taskRow(item, options)).join('')}</div>`;
}

function taskLane(lane, tasks, empty) {
  const { label, color, icon: glyph } = TASK_LANES[lane];
  return `<section class="panel lane-panel">
    <div class="panel-head"><h2><span class="lane-symbol ${color}">${icon(glyph)}</span>${label}<small>${tasks.length}</small></h2><button type="button" class="icon-button lane-add" data-action="new" data-kind="task" data-lane="${lane}" aria-label="新增${label}任务">${icon('plus')}</button></div>
    ${tasks.length ? taskRows(tasks.slice(0, 4)) : `<p class="lane-empty">${empty}</p>`}
    ${tasks.length > 4 ? `<button class="button quiet lane-all" data-action="task-filter" data-filter="${lane}" type="button">查看全部${icon('arrow-right')}</button>` : ''}
  </section>`;
}

function workOverview(expandMain = false) {
  const today = isoDate.format(new Date());
  const all = state.items.filter((item) => item.kind === 'task');
  const active = all.filter((item) => item.status !== 'done').sort(taskOrder);
  const lead = active.filter((item) => item.lane === 'main' && (!taskSchedule(item).start || taskSchedule(item).start <= today));
  const extraLead = lead.slice(4);
  const done = all.filter((item) => item.completed_at && isoDate.format(new Date(item.completed_at)) === today);
  return `<div class="work-heading"><h1>今日工作</h1>
    <a class="button secondary" href="#gantt">${icon('calendar')}打开甘特图</a></div>
    <div class="work-overview">
      <section class="panel focus-card"><header><div><span class="section-icon purple">${icon('layers')}</span><h2>今日主线 <small>${lead.length}</small></h2></div>
        <button class="button ${lead.length ? 'secondary' : 'primary'}" type="button" data-action="new" data-kind="task" data-lane="main">${icon('plus')}定主线</button></header>
        ${lead.length ? taskRows(lead.slice(0, 4)) : '<div class="focus-empty">选一件今天值得专心推进的事。</div>'}
        ${extraLead.length ? `<details id="today-main-more" class="focus-more"${expandMain ? ' open' : ''}>
          <summary><span class="focus-expand">展开其余 ${extraLead.length} 项</span><span class="focus-collapse">收起其余任务</span></summary>${taskRows(extraLead)}</details>` : ''}
      </section>
      <div class="task-lanes">
        ${taskLane('side', active.filter((item) => item.lane === 'side'), '这里放需要做、可以穿插推进的事。')}
        ${taskLane('later', active.filter((item) => item.lane === 'later'), '一会或晚一些要做的事放在这里。')}
        ${taskLane('spark', active.filter((item) => item.lane === 'spark'), '先记下突然冒出的想法。')}
      </div>
      <section class="panel completed-panel"><div class="panel-head"><h2>今日已完成 <small>${done.length}</small></h2><button class="button quiet lane-all" data-action="task-filter" data-filter="done" type="button">查看已完成${icon('arrow-right')}</button></div>
        ${done.length ? taskRows(done.slice(0, 4)) : '<p class="lane-empty">打勾完成的任务会出现在这里。</p>'}</section>
    </div>`;
}

function ganttRow(item, dates, today) {
  const { start, end } = taskSchedule(item);
  const completed = item.completed_at && isoDate.format(new Date(item.completed_at));
  const barColor = { todo: 'blue', doing: 'purple', done: 'green' }[item.status];
  const first = dates.findIndex(day => day >= start);
  const last = dates.findLastIndex(day => day <= end);
  const finishedColumn = dates.indexOf(completed);
  const overdue = start && item.status !== 'done' && end < today;
  const overdueFirst = overdue ? dates.findIndex(day => day > end && day <= today) : -1;
  const overdueLast = overdue ? dates.findLastIndex(day => day <= today) : -1;
  const cells = dates.map(day => `<span class="gantt-tick${day === today ? ' today-col' : ''}" aria-hidden="true"></span>`).join('');
  const grip = (mode, label) => `<span class="gantt-grip" draggable="true" data-gantt-drag="${mode}" title="${label}" aria-hidden="true"></span>`;
  const bar = start && first >= 0 && last >= first ? `<div class="gantt-slot" data-grid-from="${first + 1}" data-grid-to="${last + 2}">
    <a href="${itemHref(item)}" draggable="true" data-gantt-drag="move" class="gantt-bar ${barColor}${item.status === 'done' ? ' done-bar' : ''}" title="${escapeHtml(item.title)} · ${scheduleLabel(item)}">${escapeHtml(item.title)}</a>
    ${dates.includes(start) ? grip('start', '拖动调整开始日期') : ''}
    ${dates.includes(end) ? grip('end', '拖动调整结束日期') : ''}
  </div>` : '';
  const late = overdueFirst >= 0 && overdueLast >= overdueFirst ? `<a href="${itemHref(item)}" draggable="true" data-gantt-drag="overdue" class="gantt-late" data-grid-from="${overdueFirst + 1}" data-grid-to="${overdueLast + 2}" title="已超期。拖到某一天，将该日设为新的计划结束日。">超期</a>` : '';
  const done = finishedColumn >= 0 ? `<span class="gantt-done-marker" data-grid-from="${finishedColumn + 1}" data-grid-to="${finishedColumn + 2}" title="实际完成 ${showDay(completed)}" aria-label="实际完成 ${showDay(completed)}">✓</span>` : '';
  return `<tr data-gantt-item="${item.id}"><th scope="row" class="gantt-task"><div>${taskToggle(item)}<a href="${itemHref(item)}" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</a></div></th>
    <td colspan="${dates.length}" class="gantt-track-cell"><div class="gantt-track gantt-track-${dates.length}">${cells}${late}${bar}${done}</div></td></tr>`;
}

function ganttView() {
  const today = isoDate.format(new Date());
  if (!ganttState.start || (ganttState.follow && ganttState.today !== today)) {
    ganttState.start = shiftDay(today, -Math.min(6, ganttState.days - 1));
  }
  ganttState.today = today;
  const { start, days, showDone } = ganttState;
  const dates = Array.from({ length: days }, (_, index) => shiftDay(start, index));
  const end = dates.at(-1);
  const tasks = state.items.filter(item => item.kind === 'task' && (showDone || item.status !== 'done')).sort(taskOrder);
  const scheduled = tasks.filter(item => {
    const plan = taskSchedule(item);
    const completed = item.completed_at && isoDate.format(new Date(item.completed_at));
    return (completed && completed >= start && completed <= end)
      || (plan.start && plan.start <= end && (plan.end >= start || (item.status !== 'done' && plan.end < today && today >= start)));
  });
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const columns = dates.map(day => `<th scope="col" data-gantt-day="${day}" class="gantt-day${day === today ? ' today-col' : ''}"><span>${showDay(day)}</span><small>${day === today ? '今天' : `周${weekdays[dateAt(day).getUTCDay()]}`}</small></th>`).join('');
  const lanes = Object.entries(TASK_LANES).map(([key, lane]) => {
    const rows = scheduled.filter(item => item.lane === key);
    if (!rows.length) return '';
    return `<tr class="gantt-lane"><th colspan="${days + 1}"><span class="chip ${lane.color}">${lane.label}</span></th></tr>${rows.map(item => ganttRow(item, dates, today)).join('')}`;
  }).join('');
  const rangeButtons = [7, 14, 30].map(size => `<button type="button" class="filter" data-action="gantt-size" data-days="${size}" aria-pressed="${days === size}">${size} 天</button>`).join('');
  const unscheduled = tasks.filter(item => !taskSchedule(item).start && item.status !== 'done');
  return `<div class="work-heading"><div><h1>甘特图</h1><p>拖整条移动计划，拖两端调整日期。待排期任务可直接拖到某一天。</p></div>
    <button class="button primary" type="button" data-action="new" data-kind="task">${icon('plus')}新建排期</button></div>
    <section class="panel gantt-panel"><header class="gantt-toolbar">
      <div><button type="button" class="icon-button" data-action="gantt-step" data-step="-1" aria-label="查看前一段日期">${icon('chevron', 'turn-left')}</button>
        <strong>${showDay(start)} – ${showDay(end)}</strong><button type="button" class="icon-button" data-action="gantt-step" data-step="1" aria-label="查看后一段日期">${icon('chevron')}</button>
        <button class="button secondary" data-action="gantt-today" type="button">今天</button></div>
      <div>${rangeButtons}<button type="button" class="filter" data-action="gantt-completed" aria-pressed="${showDone}">显示已完成</button></div></header>
    <div class="gantt-options"><label>日期列宽 <input type="range" min="32" max="118" value="${ganttState.width}" data-gantt-width="width"></label>
      <label>任务列宽 <input type="range" min="115" max="360" value="${ganttState.taskWidth}" data-gantt-width="taskWidth"></label>
      <span class="chip blue">待办</span><span class="chip purple">进行中</span><span class="chip green">已完成 · ✓ 实际完成日</span><span class="chip amber">虚线为超期</span></div>
    <div class="gantt-scroll" tabindex="0" aria-label="甘特图时间轴"><table class="gantt-table"><thead><tr><th scope="col" class="gantt-task">任务</th>${columns}</tr></thead><tbody>
      ${lanes || `<tr><td colspan="${days + 1}" class="gantt-empty">这段日期里还没有排期。可以拖入下面的任务。</td></tr>`}
    </tbody></table></div></section>
    <section class="panel gantt-unplanned"><div class="panel-head"><h2>待排期 <small>${unscheduled.length}</small></h2></div>
      ${unscheduled.length ? `<div class="task-list">${unscheduled.map(item => `<div class="gantt-inbox" data-gantt-item="${item.id}"><button type="button" class="gantt-inbox-handle" draggable="true" data-gantt-drag="schedule" data-open-schedule="${item.id}" aria-label="为${escapeHtml(item.title)}排期">⠿</button>${taskRow(item)}</div>`).join('')}</div>` : '<p class="lane-empty">还没定日期的任务会留在这里。</p>'}</section>`;
}

function applyGanttWidth() {
  const table = document.querySelector('.gantt-table');
  if (!table) return;
  table.style.setProperty('--gantt-task-width', ganttState.taskWidth + 'px');
  table.style.width = (ganttState.taskWidth + ganttState.width * ganttState.days) + 'px';
}

function mountGantt() {
  applyGanttWidth();
  for (const range of document.querySelectorAll('[data-grid-from]')) {
    range.style.gridColumn = range.dataset.gridFrom + ' / ' + range.dataset.gridTo;
  }
}

function moveGantt({ action, step, days }) {
  if (action === 'gantt-today') {
    ganttState.follow = true;
    ganttState.start = '';
  }
  if (action === 'gantt-step') {
    ganttState.follow = false;
    ganttState.start = shiftDay(ganttState.start, Number(step) * ganttState.days);
  }
  if (action === 'gantt-size') {
    ganttState.days = Number(days);
    if (ganttState.follow) ganttState.start = '';
  }
  if (action === 'gantt-completed') ganttState.showDone = !ganttState.showDone;
  render();
}

document.addEventListener('input', event => {
  const key = event.target.dataset.ganttWidth;
  if (!key) return;
  ganttState[key] = Number(event.target.value);
  applyGanttWidth();
});

function ganttDayAt(x) {
  const viewport = document.querySelector('.gantt-scroll');
  const sticky = viewport?.querySelector('.gantt-task')?.getBoundingClientRect();
  if (!sticky || x < sticky.right || x >= viewport.getBoundingClientRect().right) return null;
  return [...viewport.querySelectorAll('[data-gantt-day]')].find(cell => {
    const rect = cell.getBoundingClientRect();
    return x >= rect.left && x < rect.right;
  });
}

function ganttDatesForDrop(drag, day) {
  const { start, end } = taskSchedule(drag.item);
  if (drag.mode === 'schedule') return [day, day];
  if (drag.mode === 'start') return [day > end ? end : day, end];
  if (drag.mode === 'end') return [start, day < start ? start : day];
  const offset = Math.round((dateAt(day) - dateAt(drag.mode === 'overdue' ? end : drag.grabDay)) / DAY);
  return [shiftDay(start, offset), shiftDay(end, offset)];
}

document.addEventListener('dragstart', event => {
  const handle = event.target.closest('[data-gantt-drag]');
  if (!handle) return;
  const item = itemById(handle.closest('[data-gantt-item]').dataset.ganttItem);
  const mode = handle.dataset.ganttDrag;
  const grabDay = ganttDayAt(event.clientX)?.dataset.ganttDay;
  if (!item || (mode === 'move' && !grabDay)) {
    event.preventDefault();
    return;
  }
  ganttDrag = { item, mode, grabDay };
  event.dataTransfer.setData('text/plain', item.title);
  event.dataTransfer.effectAllowed = 'move';
});

document.addEventListener('dragover', event => {
  if (!ganttDrag || !event.target.closest('.gantt-scroll')) return;
  const view = event.target.closest('.gantt-scroll');
  const rect = view.getBoundingClientRect();
  if (event.clientX > rect.right - 28) view.scrollLeft += 16;
  if (event.clientX < view.querySelector('.gantt-task').getBoundingClientRect().right + 18) view.scrollLeft -= 16;
  const cell = ganttDayAt(event.clientX);
  if (!cell) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  document.querySelector('.gantt-drop-day')?.classList.remove('gantt-drop-day');
  cell.classList.add('gantt-drop-day');
});

function clearGanttDrag() {
  ganttDrag = null;
  document.querySelector('.gantt-drop-day')?.classList.remove('gantt-drop-day');
}

document.addEventListener('dragend', clearGanttDrag);
document.addEventListener('drop', async event => {
  if (!ganttDrag || !event.target.closest('.gantt-scroll')) return;
  const day = ganttDayAt(event.clientX)?.dataset.ganttDay;
  if (!day) return;
  event.preventDefault();
  const drag = ganttDrag;
  clearGanttDrag();
  const [start_date, end_date] = ganttDatesForDrop(drag, day);
  try {
    await api('/api/items', { id: drag.item.id, revision: drag.item.revision, start_date, end_date });
    await refresh(true);
    announce(`排期已更新为 ${showDay(start_date)} – ${showDay(end_date)}`);
  } catch (error) {
    announce(error.message, false);
    await refresh(true);
  }
});
document.addEventListener('click', event => {
  const button = event.target.closest('[data-open-schedule]');
  if (button) location.hash = '#task/' + button.dataset.openSchedule;
});

async function toggleTask(id, button) {
  const item = itemById(id);
  if (item?.kind !== 'task') return;
  button.disabled = true;
  try {
    await api('/api/items', { id, revision: item.revision, status: item.status === 'done' ? 'todo' : 'done' });
    await refresh();
    announce(item.status === 'done' ? '已恢复待办' : '已完成');
  } catch (error) {
    announce(error.message, false);
  } finally {
    button.disabled = false;
  }
}
