(() => {
  'use strict';

  const STORAGE_KEY = 'apex-weekly-v1';
  const CLOUD_PREFIX = 'apex_v1_';
  const CHUNK_SIZE = 3800;
  const RING_CIRCUMFERENCE = 2 * Math.PI * 37;

  const CATEGORIES = [
    { id: 'work', code: '01 / WORK', name: 'Работа' },
    { id: 'study', code: '02 / STUDY', name: 'Учёба' },
    { id: 'sport', code: '03 / TRAIN', name: 'Тренировки' },
    { id: 'other', code: '04 / OTHER', name: 'Прочее' },
  ];

  const DAYS = [
    { id: '', short: 'Вся неделя', full: 'Вся неделя' },
    { id: 'Пн', short: 'Пн', full: 'Понедельник' },
    { id: 'Вт', short: 'Вт', full: 'Вторник' },
    { id: 'Ср', short: 'Ср', full: 'Среда' },
    { id: 'Чт', short: 'Чт', full: 'Четверг' },
    { id: 'Пт', short: 'Пт', full: 'Пятница' },
    { id: 'Сб', short: 'Сб', full: 'Суббота' },
    { id: 'Вс', short: 'Вс', full: 'Воскресенье' },
  ];

  const $ = (id) => document.getElementById(id);

  // Telegram WebApp адаптер
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const hasCloud = Boolean(tg && tg.CloudStorage && typeof tg.CloudStorage.getItem === 'function');

  function haptic(type, style = 'light') {
    if (!tg || !tg.HapticFeedback) return;
    try {
      if (type === 'impact') tg.HapticFeedback.impactOccurred(style);
      else if (type === 'notify') tg.HapticFeedback.notificationOccurred(style);
      else if (type === 'select') tg.HapticFeedback.selectionChanged();
    } catch (_) {}
  }

  function initTelegram() {
    if (!tg) return;
    try {
      tg.ready();
      tg.expand();
      if (typeof tg.disableVerticalSwipes === 'function') tg.disableVerticalSwipes();
      if (typeof tg.setHeaderColor === 'function') tg.setHeaderColor('#0A0A0C');
      if (typeof tg.setBackgroundColor === 'function') tg.setBackgroundColor('#0A0A0C');
      const user = tg.initDataUnsafe && tg.initDataUnsafe.user;
      if (user && user.first_name) {
        $('userName').textContent = user.first_name.toUpperCase();
      }
      if (tg.BackButton) {
        tg.BackButton.onClick(() => {
          if ($('taskDialog').open) {
            $('taskDialog').close();
          } else if ($('confirmDialog').open) {
            $('confirmDialog').close('cancel');
          } else if (state.tab !== 'tasks') {
            switchTab('tasks');
          }
        });
      }
    } catch (_) {}
  }

  function syncBackButton() {
    if (!tg || !tg.BackButton) return;
    const shouldShow = $('taskDialog').open || $('confirmDialog').open || state.tab !== 'tasks';
    try {
      if (shouldShow) tg.BackButton.show();
      else tg.BackButton.hide();
    } catch (_) {}
  }

  // Даты и недели (понедельник — начало недели)
  function toIso(date) {
    const d = new Date(date);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 10);
  }

  function getMonday(isoStr) {
    const d = new Date(isoStr + 'T12:00:00');
    const diff = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - diff);
    return toIso(d);
  }

  function addDays(isoStr, days) {
    const d = new Date(isoStr + 'T12:00:00');
    d.setDate(d.getDate() + days);
    return toIso(d);
  }

  function formatWeekRange(mondayIso) {
    const start = new Date(mondayIso + 'T12:00:00');
    const end = new Date(addDays(mondayIso, 6) + 'T12:00:00');
    const sameMonth = start.getMonth() === end.getMonth();
    const s = start.toLocaleDateString('ru-RU', sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' });
    const e = end.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
    return `${s} — ${e}`;
  }

  const CURRENT_MONDAY = getMonday(toIso(new Date()));

  const state = {
    db: { weeks: {} },
    weekKey: CURRENT_MONDAY,
    filterCat: null,
    tab: 'tasks',
    selectedCat: 'work',
    selectedDay: '',
    lastDeleted: null,
    toastTimer: null,
    debriefTimer: null,
  };

  function getWeek(key = state.weekKey) {
    if (!state.db.weeks[key]) {
      state.db.weeks[key] = { tasks: [], review: '' };
    }
    return state.db.weeks[key];
  }

  // Хранилище: localStorage + Telegram CloudStorage (чанками по 3800 символов)
  function saveLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.db));
    } catch (_) {}
  }

  function saveCloud() {
    if (!hasCloud) return;
    try {
      const raw = JSON.stringify(state.db);
      const count = Math.max(1, Math.ceil(raw.length / CHUNK_SIZE));
      tg.CloudStorage.setItem(CLOUD_PREFIX + 'meta', JSON.stringify({ count, ts: Date.now() }));
      for (let i = 0; i < count; i++) {
        tg.CloudStorage.setItem(CLOUD_PREFIX + i, raw.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE));
      }
    } catch (_) {}
  }

  function persist() {
    saveLocal();
    saveCloud();
  }

  function loadLocal() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (parsed && parsed.weeks) state.db = parsed;
    } catch (_) {}
  }

  function loadCloud() {
    if (!hasCloud) {
      $('storageNote').textContent = 'Хранилище: локально на этом устройстве';
      return;
    }
    $('storageNote').textContent = 'Синхронизация: Telegram Cloud';
    try {
      tg.CloudStorage.getItem(CLOUD_PREFIX + 'meta', (err, metaRaw) => {
        if (err || !metaRaw) return;
        let meta;
        try { meta = JSON.parse(metaRaw); } catch (_) { return; }
        if (!meta || !meta.count) return;
        const keys = Array.from({ length: meta.count }, (_, i) => CLOUD_PREFIX + i);
        tg.CloudStorage.getItems(keys, (err2, values) => {
          if (err2 || !values) return;
          const joined = keys.map((k) => values[k] || '').join('');
          try {
            const cloudDb = JSON.parse(joined);
            if (cloudDb && cloudDb.weeks) {
              state.db = cloudDb;
              saveLocal();
              render();
            }
          } catch (_) {}
        });
      });
    } catch (_) {}
  }

  // Тост с поддержкой Undo
  function showToast(message, undoHandler = null) {
    clearTimeout(state.toastTimer);
    $('toastMsg').textContent = message;
    const undoBtn = $('toastUndo');
    if (undoHandler) {
      undoBtn.classList.remove('hidden');
      undoBtn.onclick = () => {
        clearTimeout(state.toastTimer);
        $('toast').classList.remove('show');
        undoHandler();
      };
    } else {
      undoBtn.classList.add('hidden');
      undoBtn.onclick = null;
    }
    $('toast').classList.add('show');
    state.toastTimer = setTimeout(() => {
      $('toast').classList.remove('show');
    }, undoHandler ? 4200 : 2400);
  }

  // Кастомный диалог подтверждения на нативном <dialog>
  function askConfirm(title, body, okLabel = 'Подтвердить') {
    return new Promise((resolve) => {
      const dlg = $('confirmDialog');
      $('confirmTitle').textContent = title;
      $('confirmBody').textContent = body;
      $('confirmOkBtn').textContent = okLabel;
      const onClose = () => {
        const res = dlg.returnValue === 'confirm';
        dlg.returnValue = '';
        dlg.removeEventListener('close', onClose);
        syncBackButton();
        resolve(res);
      };
      dlg.addEventListener('close', onClose);
      dlg.showModal();
      syncBackButton();
    });
  }

  // Безопасный текст
  function esc(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function statusFor(percent, total) {
    if (total === 0) return { title: 'НЕДЕЛЯ ОТКРЫТА', meta: 'Зафиксируй первые цели и забирай контроль.' };
    if (percent === 0) return { title: 'ПОРА ДЕЙСТВОВАТЬ', meta: `Впереди ${total} задач. Закрой первую прямо сегодня.` };
    if (percent < 40) return { title: 'НАБИРАЙ ОБОРОТЫ', meta: 'Хороший старт, но расслабляться рано.' };
    if (percent < 75) return { title: 'В РАБОЧЕМ ТЕМПЕ', meta: 'Держи фокус и не сбавляй давление.' };
    if (percent < 100) return { title: 'ДОЖИМАЙ ДО КОНЦА', meta: 'Остался последний рывок до чистой недели.' };
    return { title: 'ТОТАЛЬНЫЙ КОНТРОЛЬ', meta: 'Все цели закрыты. Ставь планку выше.' };
  }

  // Рендер всего интерфейса
  function render() {
    const w = getWeek();
    const tasks = w.tasks || [];
    const total = tasks.length;
    const doneCount = tasks.filter((t) => t.done).length;
    const leftCount = total - doneCount;
    const percent = total ? Math.round((doneCount / total) * 100) : 0;

    // Неделя
    $('weekRange').textContent = formatWeekRange(state.weekKey);
    if (state.weekKey === CURRENT_MONDAY) {
      $('weekTag').textContent = 'ТЕКУЩАЯ НЕДЕЛЯ';
    } else if (state.weekKey < CURRENT_MONDAY) {
      $('weekTag').textContent = 'АРХИВ · ВЕРНУТЬСЯ';
    } else {
      $('weekTag').textContent = 'ПЛАН · ВЕРНУТЬСЯ';
    }

    // Hero
    const st = statusFor(percent, total);
    $('heroStatus').textContent = st.title;
    $('heroMeta').textContent = st.meta;
    $('percentVal').textContent = percent;
    $('statTotal').textContent = total;
    $('statDone').textContent = doneCount;
    $('statLeft').textContent = leftCount;

    const offset = RING_CIRCUMFERENCE * (1 - percent / 100);
    $('ringFill').style.strokeDashoffset = offset.toFixed(2);
    $('linearBar').style.width = percent + '%';

    // Категории
    $('clearFilter').classList.toggle('hidden', !state.filterCat);
    $('catGrid').innerHTML = CATEGORIES.map((cat) => {
      const catTasks = tasks.filter((t) => t.cat === cat.id);
      const catDone = catTasks.filter((t) => t.done).length;
      const catPct = catTasks.length ? Math.round((catDone / catTasks.length) * 100) : 0;
      const isActive = state.filterCat === cat.id;
      return `
        <button type="button" class="cat-card ${isActive ? 'active' : ''}" data-cat-filter="${cat.id}" aria-pressed="${isActive}">
          <div class="cat-top">
            <span class="cat-code">${cat.code}</span>
            <span class="cat-stat">${catDone}/${catTasks.length}</span>
          </div>
          <span class="cat-name">${cat.name}</span>
          <div class="cat-bar"><span style="width:${catPct}%"></span></div>
        </button>
      `;
    }).join('');

    // Список задач
    const activeCatObj = CATEGORIES.find((c) => c.id === state.filterCat);
    $('boardTitle').textContent = activeCatObj ? `ЦЕЛИ · ${activeCatObj.name.toUpperCase()}` : 'ЦЕЛИ НЕДЕЛИ';

    const visible = state.filterCat ? tasks.filter((t) => t.cat === state.filterCat) : tasks;
    $('boardCount').textContent = String(visible.length);

    const dayOrder = DAYS.map((d) => d.id);
    const sortTasks = (list) => [...list].sort((a, b) => {
      if (Boolean(b.priority) !== Boolean(a.priority)) return b.priority ? 1 : -1;
      const da = a.day === '' ? 99 : dayOrder.indexOf(a.day);
      const db = b.day === '' ? 99 : dayOrder.indexOf(b.day);
      return da - db;
    });

    const activeTasks = sortTasks(visible.filter((t) => !t.done));
    const completedTasks = sortTasks(visible.filter((t) => t.done));

    if (visible.length === 0) {
      $('taskList').innerHTML = `
        <div class="empty-state">
          <div class="empty-title">${state.filterCat ? 'В этом направлении пусто' : 'Задач на неделю пока нет'}</div>
          <p class="empty-sub">Нажми золотую кнопку «+» внизу, чтобы зафиксировать цель.</p>
        </div>
      `;
    } else {
      const renderItem = (t) => {
        const catObj = CATEGORIES.find((c) => c.id === t.cat) || CATEGORIES[3];
        const dayObj = DAYS.find((d) => d.id === t.day) || DAYS[0];
        return `
          <article class="task-item ${t.done ? 'done' : ''} ${t.priority && !t.done ? 'priority' : ''}">
            <button type="button" class="check-btn" data-toggle="${t.id}" aria-label="${t.done ? 'Вернуть в работу' : 'Отметить выполненной'}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
            </button>
            <div class="task-body" data-edit="${t.id}">
              <div class="task-title">${esc(t.title)}</div>
              <div class="task-meta">
                ${t.priority ? '<span class="badge badge-focus">FOCUS</span>' : ''}
                <span class="badge">${catObj.name}</span>
                <span>${dayObj.full}</span>
              </div>
            </div>
            <button type="button" class="task-del" data-del="${t.id}" aria-label="Удалить цель">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
            </button>
          </article>
        `;
      };

      let html = activeTasks.map(renderItem).join('');
      if (completedTasks.length) {
        if (activeTasks.length) {
          html += `<div class="done-divider">Выполнено · ${completedTasks.length}</div>`;
        }
        html += completedTasks.map(renderItem).join('');
      }
      $('taskList').innerHTML = html;
    }

    // Вкладка Штаб
    if ($('debriefInput').value !== (w.review || '')) {
      $('debriefInput').value = w.review || '';
    }
    renderHistory();
  }

  function renderHistory() {
    const keys = Object.keys(state.db.weeks)
      .filter((k) => (state.db.weeks[k].tasks && state.db.weeks[k].tasks.length > 0) || k === state.weekKey)
      .sort((a, b) => (a < b ? 1 : -1))
      .slice(0, 8);

    $('historyCount').textContent = `${keys.length} НЕД.`;
    if (!keys.length) {
      $('historyList').innerHTML = '<p class="card-hint">История появится после первых задач.</p>';
      return;
    }

    $('historyList').innerHTML = keys.map((k) => {
      const ts = state.db.weeks[k].tasks || [];
      const done = ts.filter((t) => t.done).length;
      const pct = ts.length ? Math.round((done / ts.length) * 100) : 0;
      return `
        <button type="button" class="history-row ${k === state.weekKey ? 'current' : ''}" data-jump-week="${k}">
          <span class="history-dates">${formatWeekRange(k)} · ${done}/${ts.length}</span>
          <span class="history-pct">${pct}%</span>
          <div class="history-bar"><span style="width:${pct}%"></span></div>
        </button>
      `;
    }).join('');
  }

  // Пикеры в шторке
  function renderSheetPickers() {
    $('catPicker').innerHTML = CATEGORIES.map((c) => `
      <button type="button" class="choice-pill" role="radio" aria-checked="${state.selectedCat === c.id}" data-pick-cat="${c.id}">
        ${c.name}
      </button>
    `).join('');

    $('dayPicker').innerHTML = DAYS.map((d) => `
      <button type="button" class="day-pill" role="radio" aria-checked="${state.selectedDay === d.id}" data-pick-day="${d.id}">
        ${d.short}
      </button>
    `).join('');
  }

  function openTaskSheet(task = null) {
    const dlg = $('taskDialog');
    if (task) {
      $('sheetTitle').textContent = 'Редактировать цель';
      $('editTaskId').value = task.id;
      $('taskTitleInput').value = task.title;
      state.selectedCat = task.cat;
      state.selectedDay = task.day || '';
      $('taskPriorityInput').checked = Boolean(task.priority);
      $('submitTaskBtn').textContent = 'Сохранить изменения';
      $('deleteInSheetBtn').classList.remove('hidden');
    } else {
      $('sheetTitle').textContent = 'Новая цель';
      $('editTaskId').value = '';
      $('taskTitleInput').value = '';
      state.selectedCat = state.filterCat || 'work';
      state.selectedDay = '';
      $('taskPriorityInput').checked = false;
      $('submitTaskBtn').textContent = 'Зафиксировать цель';
      $('deleteInSheetBtn').classList.add('hidden');
    }
    renderSheetPickers();
    haptic('impact', 'light');
    dlg.showModal();
    syncBackButton();
  }

  function switchTab(tab) {
    state.tab = tab;
    $('viewTasks').classList.toggle('hidden', tab !== 'tasks');
    $('viewCommand').classList.toggle('hidden', tab !== 'command');
    document.querySelectorAll('.nav-item').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    haptic('select');
    syncBackButton();
  }

  function deleteTaskById(id) {
    const w = getWeek();
    const idx = w.tasks.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const [removed] = w.tasks.splice(idx, 1);
    const weekSnapshotKey = state.weekKey;
    persist();
    render();
    haptic('impact', 'medium');
    showToast('Цель удалена', () => {
      getWeek(weekSnapshotKey).tasks.splice(idx, 0, removed);
      persist();
      render();
      haptic('notify', 'success');
    });
  }

  // Fallback для closedby="any" в Safari / WebKit (по modern-web-guidance)
  function installDialogLightDismissFallback() {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dialog)) dialog.close();
      });
    });
  }

  // Обработчики событий
  function bindEvents() {
    $('prevWeek').onclick = () => {
      state.weekKey = addDays(state.weekKey, -7);
      haptic('select');
      render();
    };

    $('nextWeek').onclick = () => {
      state.weekKey = addDays(state.weekKey, 7);
      haptic('select');
      render();
    };

    $('todayWeek').onclick = () => {
      if (state.weekKey === CURRENT_MONDAY) return;
      state.weekKey = CURRENT_MONDAY;
      haptic('impact', 'light');
      render();
    };

    $('catGrid').onclick = (e) => {
      const btn = e.target.closest('[data-cat-filter]');
      if (!btn) return;
      const cat = btn.dataset.catFilter;
      state.filterCat = state.filterCat === cat ? null : cat;
      haptic('select');
      render();
    };

    $('clearFilter').onclick = () => {
      state.filterCat = null;
      haptic('select');
      render();
    };

    $('taskList').onclick = (e) => {
      const toggleBtn = e.target.closest('[data-toggle]');
      if (toggleBtn) {
        const t = getWeek().tasks.find((x) => x.id === toggleBtn.dataset.toggle);
        if (!t) return;
        t.done = !t.done;
        persist();
        render();
        haptic(t.done ? 'notify' : 'impact', t.done ? 'success' : 'light');
        return;
      }

      const delBtn = e.target.closest('[data-del]');
      if (delBtn) {
        deleteTaskById(delBtn.dataset.del);
        return;
      }

      const editBox = e.target.closest('[data-edit]');
      if (editBox) {
        const t = getWeek().tasks.find((x) => x.id === editBox.dataset.edit);
        if (t) openTaskSheet(t);
      }
    };

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });

    $('openAddBtn').onclick = () => openTaskSheet(null);
    $('closeTaskDialog').onclick = () => $('taskDialog').close();
    $('taskDialog').addEventListener('close', () => {
      $('taskDialog').returnValue = '';
      syncBackButton();
    });

    $('catPicker').onclick = (e) => {
      const btn = e.target.closest('[data-pick-cat]');
      if (!btn) return;
      state.selectedCat = btn.dataset.pickCat;
      haptic('select');
      renderSheetPickers();
    };

    $('dayPicker').onclick = (e) => {
      const btn = e.target.closest('[data-pick-day]');
      if (!btn) return;
      state.selectedDay = btn.dataset.pickDay;
      haptic('select');
      renderSheetPickers();
    };

    $('taskForm').onsubmit = (e) => {
      e.preventDefault();
      const title = $('taskTitleInput').value.trim();
      if (!title) return;

      const editId = $('editTaskId').value;
      const w = getWeek();
      if (editId) {
        const existing = w.tasks.find((t) => t.id === editId);
        if (existing) {
          existing.title = title;
          existing.cat = state.selectedCat;
          existing.day = state.selectedDay;
          existing.priority = $('taskPriorityInput').checked;
        }
        showToast('Цель обновлена');
      } else {
        w.tasks.push({
          id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          title,
          cat: state.selectedCat,
          day: state.selectedDay,
          priority: $('taskPriorityInput').checked,
          done: false,
        });
        showToast('Цель зафиксирована');
      }

      persist();
      render();
      haptic('notify', 'success');
      $('taskDialog').close();
    };

    $('deleteInSheetBtn').onclick = () => {
      const id = $('editTaskId').value;
      $('taskDialog').close();
      if (id) deleteTaskById(id);
    };

    // Debrief автосохранение
    $('debriefInput').oninput = (e) => {
      getWeek().review = e.target.value;
      $('debriefSaved').textContent = 'СОХРАНЕНИЕ...';
      clearTimeout(state.debriefTimer);
      state.debriefTimer = setTimeout(() => {
        persist();
        $('debriefSaved').textContent = 'СОХРАНЕНО';
      }, 350);
    };

    // Переход на неделю из истории
    $('historyList').onclick = (e) => {
      const row = e.target.closest('[data-jump-week]');
      if (!row) return;
      state.weekKey = row.dataset.jumpWeek;
      switchTab('tasks');
      render();
    };

    // Перенос незавершённого
    $('carryBtn').onclick = async () => {
      const unfinished = getWeek().tasks.filter((t) => !t.done);
      if (!unfinished.length) {
        showToast('Незавершённых задач нет');
        return;
      }
      const ok = await askConfirm(
        'Перенести задачи?',
        `Незавершённые цели (${unfinished.length} шт.) будут скопированы на следующую неделю.`,
        'Перенести'
      );
      if (!ok) return;

      const nextKey = addDays(state.weekKey, 7);
      const nextWeek = getWeek(nextKey);
      unfinished.forEach((t) => {
        nextWeek.tasks.push({
          ...t,
          id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
          done: false,
        });
      });
      state.weekKey = nextKey;
      persist();
      switchTab('tasks');
      render();
      haptic('notify', 'success');
      showToast(`Перенесено: ${unfinished.length}`);
    };

    // Копирование бэкапа в буфер (удобно в Telegram)
    $('copyBackupBtn').onclick = async () => {
      const json = JSON.stringify(state.db, null, 2);
      try {
        await navigator.clipboard.writeText(json);
        haptic('notify', 'success');
        showToast('Бэкап скопирован в буфер');
      } catch (_) {
        showToast('Не удалось скопировать');
      }
    };

    // Скачивание JSON
    $('exportBtn').onclick = () => {
      const blob = new Blob([JSON.stringify(state.db, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `apex-backup-${toIso(new Date())}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Файл бэкапа сохранён');
    };

    // Импорт JSON
    $('importInput').onchange = async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const incoming = JSON.parse(await file.text());
        if (!incoming || !incoming.weeks) throw new Error('bad format');
        const ok = await askConfirm(
          'Восстановить копию?',
          'Текущие недели и задачи будут заменены данными из выбранного файла.',
          'Восстановить'
        );
        if (!ok) return;
        state.db = incoming;
        persist();
        render();
        haptic('notify', 'success');
        showToast('Данные восстановлены');
      } catch (_) {
        haptic('notify', 'error');
        showToast('Неверный формат файла');
      }
    };
  }

  // Старт
  loadLocal();
  initTelegram();
  installDialogLightDismissFallback();
  bindEvents();
  render();
  loadCloud();
})();
