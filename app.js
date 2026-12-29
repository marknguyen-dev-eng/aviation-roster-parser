import {
  parseRoster,
  buildPersonalSchedule,
  formatScheduleAsText,
  formatTimeColon,
} from './parser.js';
import {
  SAMPLE_ROSTER_DEMO,
  SAMPLE_DEFAULT_STAFF_ID,
} from './sample-data.js';

const STORAGE_KEYS = {
  staffId: 'av_roster_staff_id_v1',
  recentIds: 'av_roster_recent_ids_v1',
  rosterText: 'av_roster_raw_text_v1',
  showRaw: 'av_roster_show_raw_v1',
  theme: 'av_roster_theme_v1',
};

const GAP_ALERT_MINUTES = 90;
const MAX_RECENT_IDS = 6;

const state = {
  staffId: '',
  recentIds: [],
  rosterText: '',
  showRawLines: false,
  theme: 'auto',
  parsedRoster: null,
  currentSchedule: null,
  pickerOpen: false,
  inputCollapsed: false,
  expandedCrewKeys: new Set(),
};

// DOM References
const els = {
  infoBtn: document.getElementById('infoBtn'),
  infoPopover: document.getElementById('infoPopover'),
  closeInfoBtn: document.getElementById('closeInfoBtn'),
  offlineReadyBadge: document.getElementById('offlineReadyBadge'),
  offlineReadyText: document.getElementById('offlineReadyText'),
  checkUpdateBtn: document.getElementById('checkUpdateBtn'),
  offlineStatusPill: document.getElementById('offlineStatusPill'),
  offlineStatusText: document.getElementById('offlineStatusText'),
  updateBanner: document.getElementById('updateBanner'),
  applyUpdateBtn: document.getElementById('applyUpdateBtn'),
  dismissUpdateBtn: document.getElementById('dismissUpdateBtn'),
  rosterDateBadge: document.getElementById('rosterDateBadge'),
  rosterDateText: document.getElementById('rosterDateText'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),
  themeIconSun: document.getElementById('themeIconSun'),
  themeIconMoon: document.getElementById('themeIconMoon'),

  staffIdInput: document.getElementById('staffIdInput'),
  clearStaffBtn: document.getElementById('clearStaffBtn'),
  savedIndicator: document.getElementById('savedIndicator'),
  quickSwitchToggleBtn: document.getElementById('quickSwitchToggleBtn'),
  recentStaffBar: document.getElementById('recentStaffBar'),
  staffPickerPanel: document.getElementById('staffPickerPanel'),
  staffPickerCount: document.getElementById('staffPickerCount'),
  staffPickerList: document.getElementById('staffPickerList'),

  toggleInputCollapseBtn: document.getElementById('toggleInputCollapseBtn'),
  rosterInputBody: document.getElementById('rosterInputBody'),
  rosterTextarea: document.getElementById('rosterTextarea'),
  parseBtn: document.getElementById('parseBtn'),
  loadSampleBtn: document.getElementById('loadSampleBtn'),
  clearRosterBtn: document.getElementById('clearRosterBtn'),

  kpiShiftCount: document.getElementById('kpiShiftCount'),
  kpiOtCount: document.getElementById('kpiOtCount'),

  scheduleHeading: document.getElementById('scheduleHeading'),
  alertCountBadge: document.getElementById('alertCountBadge'),
  rawToggleCheckbox: document.getElementById('rawToggleCheckbox'),
  copyScheduleBtn: document.getElementById('copyScheduleBtn'),
  timelineContainer: document.getElementById('timelineContainer'),

  unrecognizedDetails: document.getElementById('unrecognizedDetails'),
  unrecognizedCountBadge: document.getElementById('unrecognizedCountBadge'),
  unrecognizedBody: document.getElementById('unrecognizedBody'),
  toast: document.getElementById('toast'),
};

let toastTimer = null;
let swRegistration = null;
let swWaitingWorker = null;
let swRefreshing = false;

function safeGet(key, fallback = null) {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

function safeSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 忽略隱私模式或容量受限例外
  }
}

function showToast(message) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2400);
}

function addRecentStaffId(id) {
  const clean = String(id || '').replace(/\s+/g, '').toUpperCase();
  if (!clean || clean.length < 4) return;
  const next = [clean, ...state.recentIds.filter((item) => item !== clean)].slice(0, MAX_RECENT_IDS);
  state.recentIds = next;
  safeSet(STORAGE_KEYS.recentIds, JSON.stringify(next));
}

function setStaffId(nextId, { recordRecent = false } = {}) {
  const clean = String(nextId || '').replace(/\s+/g, '').toUpperCase();
  if (clean !== state.staffId) {
    state.expandedCrewKeys.clear();
  }
  state.staffId = clean;
  els.staffIdInput.value = clean;
  safeSet(STORAGE_KEYS.staffId, clean);
  if (recordRecent && clean) {
    addRecentStaffId(clean);
  }
  updateStaffControlsUI();
  recomputeAndRenderSchedule();
}

function applyTheme(theme) {
  state.theme = theme;
  safeSet(STORAGE_KEYS.theme, theme);
  const root = document.documentElement;
  if (theme === 'dark') {
    root.setAttribute('data-theme', 'dark');
  } else if (theme === 'light') {
    root.setAttribute('data-theme', 'light');
  } else {
    root.removeAttribute('data-theme');
  }

  const isDarkEffective =
    theme === 'dark' ||
    (theme === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);

  els.themeIconSun.hidden = !isDarkEffective;
  els.themeIconMoon.hidden = isDarkEffective;
}

function updateStaffControlsUI() {
  const hasId = state.staffId.length > 0;
  els.clearStaffBtn.hidden = !hasId;
  els.savedIndicator.hidden = !hasId;

  // 渲染最近使用的編號快捷膠囊
  els.recentStaffBar.replaceChildren();
  if (state.recentIds.length > 0) {
    els.recentStaffBar.hidden = false;
    for (const id of state.recentIds) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `staff-chip${id === state.staffId ? ' is-active' : ''}`;
      btn.textContent = id;
      btn.addEventListener('click', () => {
        setStaffId(id, { recordRecent: true });
      });
      els.recentStaffBar.appendChild(btn);
    }
  } else {
    els.recentStaffBar.hidden = true;
  }

  renderStaffPicker();
}

function renderStaffPicker() {
  els.staffPickerPanel.hidden = !state.pickerOpen;
  els.quickSwitchToggleBtn.setAttribute('aria-expanded', String(state.pickerOpen));
  if (!state.pickerOpen) return;

  els.staffPickerList.replaceChildren();
  const parsed = state.parsedRoster;
  if (!parsed || parsed.staffIds.length === 0) {
    els.staffPickerCount.textContent = '0 人';
    const note = document.createElement('span');
    note.className = 'muted-count';
    note.textContent = '尚未解析更表';
    els.staffPickerList.appendChild(note);
    return;
  }

  // 計算每位員工的班次數量
  const countMap = new Map();
  for (const shift of parsed.allShifts) {
    countMap.set(shift.staffId, (countMap.get(shift.staffId) || 0) + 1);
  }

  els.staffPickerCount.textContent = `${parsed.staffIds.length} 人`;
  for (const id of parsed.staffIds) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `staff-chip${id === state.staffId ? ' is-active' : ''}`;
    btn.textContent = `${id} (${countMap.get(id) || 0})`;
    btn.addEventListener('click', () => {
      setStaffId(id, { recordRecent: true });
      state.pickerOpen = false;
      renderStaffPicker();
    });
    els.staffPickerList.appendChild(btn);
  }
}

function runParse({ notify = false, scrollOnMobile = false } = {}) {
  state.rosterText = els.rosterTextarea.value;
  safeSet(STORAGE_KEYS.rosterText, state.rosterText);

  if (state.staffId) {
    addRecentStaffId(state.staffId);
  }

  state.expandedCrewKeys.clear();
  state.parsedRoster = parseRoster(state.rosterText);
  updateStaffControlsUI();
  renderRosterDate();
  recomputeAndRenderSchedule();
  renderUnrecognizedLines();

  if (notify) {
    if (!state.rosterText.trim()) {
      showToast('請先貼上更表內容');
    } else if (!state.staffId) {
      showToast(`已解析 ${state.parsedRoster.totalEntries} 筆更次，請輸入員工編號`);
    } else {
      const count = state.currentSchedule?.summary.shiftCount || 0;
      showToast(`已解析：員工 ${state.staffId} 共 ${count} 班`);
    }
  }

  if (scrollOnMobile && window.innerWidth < 960 && state.currentSchedule?.shifts.length > 0) {
    els.kpiShiftCount.closest('.kpi-grid')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function renderRosterDate() {
  const dateStr = state.parsedRoster?.rosterDate;
  if (dateStr) {
    els.rosterDateText.textContent = dateStr;
    els.rosterDateBadge.hidden = false;
  } else {
    els.rosterDateBadge.hidden = true;
  }
}

function recomputeAndRenderSchedule() {
  if (!state.parsedRoster || !state.rosterText.trim()) {
    state.currentSchedule = null;
    renderSummary({ shiftCount: 0, totalPax: 0, otCount: 0, alertCount: 0 });
    renderEmptyTimeline('no-roster');
    els.copyScheduleBtn.disabled = true;
    return;
  }

  const schedule = buildPersonalSchedule(state.parsedRoster, state.staffId, GAP_ALERT_MINUTES);
  state.currentSchedule = schedule;

  renderSummary(schedule.summary);
  els.copyScheduleBtn.disabled = schedule.shifts.length === 0;

  if (!state.staffId) {
    renderEmptyTimeline('no-staff');
    return;
  }

  if (schedule.shifts.length === 0) {
    renderEmptyTimeline('no-match');
    return;
  }

  renderTimeline(schedule);
}

function renderSummary(summary) {
  els.kpiShiftCount.textContent = String(summary.shiftCount);
  els.kpiOtCount.textContent = String(summary.otCount);
  els.kpiOtCount.classList.toggle('has-ot', summary.otCount > 0);

  if (state.staffId && summary.shiftCount > 0) {
    els.scheduleHeading.textContent = `${state.staffId} 個人更表`;
  } else {
    els.scheduleHeading.textContent = '個人更表';
  }

  if (summary.alertCount > 0) {
    els.alertCountBadge.textContent = `${summary.alertCount} 項提醒`;
    els.alertCountBadge.hidden = false;
  } else {
    els.alertCountBadge.hidden = true;
  }
}

function renderEmptyTimeline(mode) {
  els.timelineContainer.replaceChildren();
  const box = document.createElement('div');
  box.className = 'empty-state';

  const title = document.createElement('p');
  title.className = 'empty-title';

  const actions = document.createElement('div');
  actions.className = 'empty-actions';

  if (mode === 'no-roster') {
    title.textContent = '尚未貼上更表';
    const sampleBtn = document.createElement('button');
    sampleBtn.type = 'button';
    sampleBtn.className = 'btn btn-secondary';
    sampleBtn.textContent = '填入範例';
    sampleBtn.addEventListener('click', loadSampleRoster);
    actions.appendChild(sampleBtn);
  } else if (mode === 'no-staff') {
    title.textContent = '請輸入員工編號查看個人更表';
    const focusBtn = document.createElement('button');
    focusBtn.type = 'button';
    focusBtn.className = 'btn btn-secondary';
    focusBtn.textContent = '輸入編號';
    focusBtn.addEventListener('click', () => els.staffIdInput.focus());
    actions.appendChild(focusBtn);
  } else {
    title.textContent = `今日更表找不到編號 ${state.staffId}`;
    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = 'btn btn-secondary';
    pickBtn.textContent = '選擇更表內員工';
    pickBtn.addEventListener('click', () => {
      state.pickerOpen = true;
      renderStaffPicker();
      els.staffPickerPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    actions.appendChild(pickBtn);

    if (state.parsedRoster?.staffIds.includes(SAMPLE_DEFAULT_STAFF_ID)) {
      const demoBtn = document.createElement('button');
      demoBtn.type = 'button';
      demoBtn.className = 'btn btn-primary';
      demoBtn.textContent = `切換至 ${SAMPLE_DEFAULT_STAFF_ID}`;
      demoBtn.addEventListener('click', () => setStaffId(SAMPLE_DEFAULT_STAFF_ID, { recordRecent: true }));
      actions.appendChild(demoBtn);
    }
  }

  box.appendChild(title);
  if (actions.childElementCount > 0) {
    box.appendChild(actions);
  }
  els.timelineContainer.appendChild(box);
}

function renderTimeline(schedule) {
  els.timelineContainer.replaceChildren();

  schedule.shifts.forEach((shift, index) => {
    // 相鄰兩更之間的轉場間隔連接線
    if (index > 0 && shift.gapMinutes !== null) {
      const connector = document.createElement('div');
      const isTight = shift.gapMinutes < GAP_ALERT_MINUTES;
      const isDanger = shift.gapMinutes < 60;
      connector.className = 'gap-connector';
      if (isTight) {
        connector.classList.add(isDanger ? 'is-danger' : 'is-warn');
      }

      const pill = document.createElement('span');
      pill.className = 'gap-pill';
      if (shift.gapMinutes <= 0) {
        pill.textContent = shift.gapMinutes === 0 ? '⚠ 報到時間重疊' : `⚠ 間隔 ${shift.gapMinutes} 分鐘`;
      } else if (isTight) {
        pill.textContent = `⚠ 轉場僅 ${shift.gapMinutes} 分鐘`;
      } else {
        pill.textContent = `間隔 ${shift.gapMinutes} 分鐘`;
      }

      connector.appendChild(pill);
      els.timelineContainer.appendChild(connector);
    }

    els.timelineContainer.appendChild(createShiftCard(shift));
  });
}

function createShiftCard(shift) {
  const card = document.createElement('article');
  card.className = 'shift-card';

  const hasDanger = shift.alerts.some((a) => a.severity === 'danger');
  const hasWarn = shift.alerts.some((a) => a.severity === 'warning');
  if (hasDanger) {
    card.classList.add('has-danger');
  } else if (hasWarn) {
    card.classList.add('has-warn');
  }

  // 1. 頂部轉場雷達／特殊警示列
  if (shift.alerts.length > 0) {
    const ribbon = document.createElement('div');
    ribbon.className = 'alert-ribbon';
    for (const alert of shift.alerts) {
      const badge = document.createElement('span');
      badge.className = `alert-badge alert-badge-${alert.severity}`;
      badge.textContent = `▲ ${alert.label}`;
      ribbon.appendChild(badge);
    }
    card.appendChild(ribbon);
  }

  const body = document.createElement('div');
  body.className = 'shift-card-body';

  // 2. 主列：報到時間 + 航班號 + 崗位
  const mainRow = document.createElement('div');
  mainRow.className = 'shift-main-row';

  const timeBlock = document.createElement('div');
  timeBlock.className = 'time-block';

  const reportTime = document.createElement('span');
  reportTime.className = 'report-time';
  reportTime.textContent = shift.onPost ? formatTimeColon(shift.onPost) : '—';
  timeBlock.appendChild(reportTime);

  const reportMode = document.createElement('span');
  reportMode.className = 'report-mode';
  reportMode.textContent = shift.onPostMode;
  timeBlock.appendChild(reportMode);

  if (shift.isNextDayOnPost) {
    const nextDay = document.createElement('span');
    nextDay.className = 'nextday-badge';
    nextDay.textContent = '翌日凌晨';
    timeBlock.appendChild(nextDay);
  }

  const flightBlock = document.createElement('div');
  flightBlock.className = 'flight-block';

  const flightHeaderLine = document.createElement('div');
  flightHeaderLine.className = 'flight-header-line';

  const flightCode = document.createElement('h3');
  flightCode.className = 'flight-code';
  flightCode.textContent = shift.flight;

  flightHeaderLine.appendChild(flightCode);
  if (shift.isIC || shift.staffPrefix) {
    const roleGroup = document.createElement('div');
    roleGroup.className = 'role-badge-group';
    if (shift.isIC) {
      const icBadge = document.createElement('span');
      icBadge.className = 'role-badge role-badge-ic';
      icBadge.textContent = 'I/C';
      roleGroup.appendChild(icBadge);
    }
    if (shift.staffPrefix) {
      const prefixBadge = document.createElement('span');
      prefixBadge.className = 'role-badge role-badge-prefix';
      prefixBadge.textContent = shift.staffPrefix;
      roleGroup.appendChild(prefixBadge);
    }
    flightHeaderLine.appendChild(roleGroup);
  }
  flightBlock.appendChild(flightHeaderLine);

  mainRow.appendChild(timeBlock);
  mainRow.appendChild(flightBlock);
  body.appendChild(mainRow);

  // 3. 三欄核心數據格：STD/ETD、Pax、同場 I/C
  const telemetry = document.createElement('div');
  telemetry.className = 'telemetry-grid';

  // STD / ETD
  const stdCell = createTelemetryCell(
    shift.timeType || 'STD / ETD',
    shift.stdEtd ? formatTimeColon(shift.stdEtd) : '—',
    shift.isNextDayStd ? '翌日' : ''
  );
  telemetry.appendChild(stdCell);

  // Pax
  const paxCell = createTelemetryCell(
    'Pax',
    typeof shift.pax === 'number' ? String(shift.pax) : '—'
  );
  telemetry.appendChild(paxCell);

  // 同場 I/C
  let icText = '—';
  let icSub = '';
  if (shift.sectionIC) {
    icText = shift.sectionIC;
    if (shift.isIC) {
      icSub = '本人';
    }
  }
  const icCell = createTelemetryCell('同場 I/C', icText, icSub);
  telemetry.appendChild(icCell);

  body.appendChild(telemetry);

  // 4. 底部標記與同班成員展開列
  const hasTags = Boolean(
    shift.group || shift.isOT || shift.isTakeOver || shift.isUntilCicEnd || shift.extraNote
  );
  const crew = Array.isArray(shift.sectionCrew) ? shift.sectionCrew : [];
  const hasCrew = crew.length > 0;
  const crewKey = `${shift.flight}__${shift.lineNo}`;
  const isCrewExpanded = hasCrew && state.expandedCrewKeys.has(crewKey);

  if (hasTags || hasCrew) {
    const footerRow = document.createElement('div');
    footerRow.className = 'card-footer-row';

    if (hasTags) {
      const tagRow = document.createElement('div');
      tagRow.className = 'tag-row';

      if (shift.group) {
        tagRow.appendChild(createMetaTag(shift.group, ''));
      }
      if (shift.isOT) {
        tagRow.appendChild(createMetaTag('OT', 'meta-tag-ot'));
      }
      if (shift.isTakeOver) {
        tagRow.appendChild(createMetaTag('take over', 'meta-tag-takeover'));
      }
      if (shift.isUntilCicEnd) {
        tagRow.appendChild(createMetaTag('until CIC END', 'meta-tag-cic'));
      }
      if (shift.extraNote) {
        tagRow.appendChild(createMetaTag(shift.extraNote, ''));
      }

      footerRow.appendChild(tagRow);
    }

    if (hasCrew) {
      const crewPanelId = `crew-panel-${shift.lineNo}`;
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = `crew-toggle-btn${isCrewExpanded ? ' is-expanded' : ''}`;
      toggleBtn.setAttribute('aria-expanded', String(isCrewExpanded));
      toggleBtn.setAttribute('aria-controls', crewPanelId);

      const labelSpan = document.createElement('span');
      labelSpan.textContent = `同班成員 (${crew.length})`;
      toggleBtn.appendChild(labelSpan);
      toggleBtn.appendChild(createChevronIcon());

      const crewPanel = createCrewPanel(crewPanelId, crew, shift.staffId, isCrewExpanded);

      toggleBtn.addEventListener('click', () => {
        const nextOpen = crewPanel.hidden;
        crewPanel.hidden = !nextOpen;
        toggleBtn.classList.toggle('is-expanded', nextOpen);
        toggleBtn.setAttribute('aria-expanded', String(nextOpen));
        if (nextOpen) {
          state.expandedCrewKeys.add(crewKey);
        } else {
          state.expandedCrewKeys.delete(crewKey);
        }
      });

      footerRow.appendChild(toggleBtn);
      body.appendChild(footerRow);
      body.appendChild(crewPanel);
    } else {
      body.appendChild(footerRow);
    }
  }

  // 5. 原始行文對照區（受開關控制）
  if (state.showRawLines) {
    const rawBox = document.createElement('div');
    rawBox.className = 'raw-compare-box';

    const rawHead = document.createElement('div');
    rawHead.className = 'raw-compare-head';
    rawHead.textContent = `原始行文對照（第 ${shift.lineNo} 行）`;
    rawBox.appendChild(rawHead);

    shift.rawContext.forEach((line, idx) => {
      const lineDiv = document.createElement('div');
      lineDiv.className = `raw-line-item${idx === shift.rawContext.length - 1 ? ' is-highlight' : ''}`;
      lineDiv.textContent = line;
      rawBox.appendChild(lineDiv);
    });

    body.appendChild(rawBox);
  }

  card.appendChild(body);
  return card;
}

function createTelemetryCell(label, value, sub = '') {
  const cell = document.createElement('div');
  cell.className = 'telemetry-cell';

  const lbl = document.createElement('span');
  lbl.className = 'telemetry-label';
  lbl.textContent = label;

  const val = document.createElement('span');
  val.className = 'telemetry-value';
  val.textContent = value;

  if (sub) {
    const subEl = document.createElement('span');
    subEl.className = 'telemetry-sub';
    subEl.textContent = sub;
    val.appendChild(subEl);
  }

  cell.appendChild(lbl);
  cell.appendChild(val);
  return cell;
}

function createMetaTag(text, extraClass) {
  const tag = document.createElement('span');
  tag.className = `meta-tag${extraClass ? ` ${extraClass}` : ''}`;
  tag.textContent = text;
  return tag;
}

function createChevronIcon() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('crew-chevron');

  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', 'm6 9 6 6 6-6');
  svg.appendChild(path);
  return svg;
}

function createCrewPanel(panelId, crew, currentStaffId, isExpanded) {
  const panel = document.createElement('div');
  panel.id = panelId;
  panel.className = 'crew-panel';
  panel.hidden = !isExpanded;

  const list = document.createElement('ul');
  list.className = `crew-list${crew.length >= 4 ? ' is-multi' : ''}`;

  for (const member of crew) {
    const isSelf = member.staffId === currentStaffId;
    const item = document.createElement('li');
    item.className = `crew-row${isSelf ? ' is-self' : ''}`;

    const main = document.createElement('div');
    main.className = 'crew-row-main';

    if (member.isIC) {
      const role = document.createElement('span');
      role.className = 'crew-role crew-role-ic';
      role.textContent = 'I/C';
      main.appendChild(role);
    }

    if (member.staffPrefix) {
      const prefixRole = document.createElement('span');
      prefixRole.className = 'crew-role crew-role-prefix';
      prefixRole.textContent = member.staffPrefix;
      main.appendChild(prefixRole);
    }

    const idSpan = document.createElement('span');
    idSpan.className = 'crew-id';
    idSpan.textContent = member.staffId;
    main.appendChild(idSpan);

    if (member.group) {
      main.appendChild(createMetaTag(member.group, 'crew-meta-tag'));
    }

    item.appendChild(main);

    const meta = document.createElement('div');
    meta.className = 'crew-row-meta';

    if (member.hasInlineTime && member.onPost) {
      const timeTag = document.createElement('span');
      timeTag.className = 'crew-time-tag';
      timeTag.textContent = formatTimeColon(member.onPost);
      meta.appendChild(timeTag);
    }
    if (member.isOT) {
      meta.appendChild(createMetaTag('OT', 'meta-tag-ot crew-meta-tag'));
    }
    if (member.isTakeOver) {
      meta.appendChild(createMetaTag('take over', 'meta-tag-takeover crew-meta-tag'));
    }
    if (member.isUntilCicEnd) {
      meta.appendChild(createMetaTag('until CIC END', 'meta-tag-cic crew-meta-tag'));
    }
    if (member.extraNote) {
      meta.appendChild(createMetaTag(member.extraNote, 'crew-meta-tag'));
    }

    if (meta.childElementCount > 0) {
      item.appendChild(meta);
    }

    list.appendChild(item);
  }

  panel.appendChild(list);
  return panel;
}

function renderUnrecognizedLines() {
  const list = state.parsedRoster?.unrecognizedLines || [];
  els.unrecognizedCountBadge.textContent = `${list.length} 行`;
  els.unrecognizedCountBadge.className = `count-pill ${list.length > 0 ? 'count-pill-warn' : 'count-pill-ok'}`;

  els.unrecognizedBody.replaceChildren();
  if (list.length === 0) {
    const p = document.createElement('p');
    p.className = 'unrecognized-empty';
    p.textContent = state.rosterText.trim()
      ? '全部非空白行文皆已成功辨識。'
      : '尚未解析更表。';
    els.unrecognizedBody.appendChild(p);
    return;
  }

  const ul = document.createElement('ul');
  ul.className = 'unrecognized-list';
  for (const item of list) {
    const li = document.createElement('li');
    li.className = 'unrecognized-item';

    const meta = document.createElement('div');
    meta.className = 'unrecognized-line-meta';

    const lineSpan = document.createElement('span');
    lineSpan.textContent = `第 ${item.lineNo} 行`;
    const reasonSpan = document.createElement('span');
    reasonSpan.textContent = item.reason;
    meta.appendChild(lineSpan);
    meta.appendChild(reasonSpan);

    const rawDiv = document.createElement('div');
    rawDiv.className = 'unrecognized-raw';
    rawDiv.textContent = item.raw;

    li.appendChild(meta);
    li.appendChild(rawDiv);
    ul.appendChild(li);
  }
  els.unrecognizedBody.appendChild(ul);
}

function loadSampleRoster() {
  els.rosterTextarea.value = SAMPLE_ROSTER_DEMO;
  if (!state.staffId) {
    setStaffId(SAMPLE_DEFAULT_STAFF_ID, { recordRecent: true });
  }
  if (state.inputCollapsed) {
    setInputCollapsed(false);
  }
  runParse({ notify: true, scrollOnMobile: true });
}

function clearRoster() {
  els.rosterTextarea.value = '';
  state.rosterText = '';
  state.parsedRoster = null;
  state.currentSchedule = null;
  state.expandedCrewKeys.clear();
  safeSet(STORAGE_KEYS.rosterText, '');
  renderRosterDate();
  recomputeAndRenderSchedule();
  renderUnrecognizedLines();
  renderStaffPicker();
  showToast('已清空更表內容');
}

async function copyPersonalSchedule() {
  const text = formatScheduleAsText(state.currentSchedule);
  if (!text) return;

  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      fallbackCopyText(text);
    }
    showToast('已複製個人更表到剪貼簿');
  } catch {
    try {
      fallbackCopyText(text);
      showToast('已複製個人更表到剪貼簿');
    } catch {
      showToast('複製失敗，請手動選取');
    }
  }
}

function fallbackCopyText(text) {
  const helper = document.createElement('textarea');
  helper.value = text;
  helper.setAttribute('readonly', '');
  helper.style.position = 'fixed';
  helper.style.opacity = '0';
  document.body.appendChild(helper);
  helper.select();
  document.execCommand('copy');
  document.body.removeChild(helper);
}

function setInputCollapsed(collapsed) {
  state.inputCollapsed = collapsed;
  els.rosterInputBody.hidden = collapsed;
  els.toggleInputCollapseBtn.textContent = collapsed ? '展開' : '收合';
  els.toggleInputCollapseBtn.setAttribute('aria-expanded', String(!collapsed));
}

function toggleInfoPopover(forceState) {
  const nextOpen = typeof forceState === 'boolean' ? forceState : els.infoPopover.hidden;
  els.infoPopover.hidden = !nextOpen;
  els.infoBtn.setAttribute('aria-expanded', String(nextOpen));
}

function bindEvents() {
  // Info popover
  els.infoBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleInfoPopover();
  });
  els.closeInfoBtn.addEventListener('click', () => toggleInfoPopover(false));
  document.addEventListener('click', (e) => {
    if (!els.infoPopover.hidden && !els.infoPopover.contains(e.target) && e.target !== els.infoBtn) {
      toggleInfoPopover(false);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.infoPopover.hidden) {
      toggleInfoPopover(false);
    }
  });

  // 深淺色主題切換
  els.themeToggleBtn.addEventListener('click', () => {
    const isDarkNow =
      state.theme === 'dark' ||
      (state.theme === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    applyTheme(isDarkNow ? 'light' : 'dark');
  });

  // 員工編號輸入即時記憶與篩選
  els.staffIdInput.addEventListener('input', (e) => {
    setStaffId(e.target.value, { recordRecent: false });
  });
  els.staffIdInput.addEventListener('change', (e) => {
    setStaffId(e.target.value, { recordRecent: true });
  });
  els.staffIdInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      setStaffId(els.staffIdInput.value, { recordRecent: true });
      els.staffIdInput.blur();
    }
  });

  els.clearStaffBtn.addEventListener('click', () => {
    setStaffId('', { recordRecent: false });
    els.staffIdInput.focus();
  });

  els.quickSwitchToggleBtn.addEventListener('click', () => {
    state.pickerOpen = !state.pickerOpen;
    renderStaffPicker();
  });

  // 更表文字框控制
  els.toggleInputCollapseBtn.addEventListener('click', () => {
    setInputCollapsed(!state.inputCollapsed);
  });
  els.parseBtn.addEventListener('click', () => runParse({ notify: true, scrollOnMobile: true }));
  els.loadSampleBtn.addEventListener('click', loadSampleRoster);
  els.clearRosterBtn.addEventListener('click', clearRoster);

  // 原始行文對照開關
  els.rawToggleCheckbox.addEventListener('change', (e) => {
    state.showRawLines = e.target.checked;
    safeSet(STORAGE_KEYS.showRaw, String(state.showRawLines));
    recomputeAndRenderSchedule();
  });

  // 一鍵複製個人更表
  els.copyScheduleBtn.addEventListener('click', copyPersonalSchedule);

  // 新版更新橫幅與手動檢查更新
  els.applyUpdateBtn?.addEventListener('click', applyPendingUpdate);
  els.dismissUpdateBtn?.addEventListener('click', () => {
    if (els.updateBanner) els.updateBanner.hidden = true;
  });
  els.checkUpdateBtn?.addEventListener('click', checkForAppUpdate);

  // 網路連線狀態與回前景自動背景檢查更新
  window.addEventListener('online', updateOfflineStatusUI);
  window.addEventListener('offline', updateOfflineStatusUI);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine && swRegistration) {
      swRegistration.update().catch(() => {});
    }
  });
}

function hydrateFromStorage() {
  state.staffId = safeGet(STORAGE_KEYS.staffId, '') || '';
  try {
    const savedRecent = JSON.parse(safeGet(STORAGE_KEYS.recentIds, '[]'));
    if (Array.isArray(savedRecent)) {
      state.recentIds = savedRecent.filter((x) => typeof x === 'string' && x.trim().length >= 4);
    }
  } catch {
    state.recentIds = [];
  }

  state.rosterText = safeGet(STORAGE_KEYS.rosterText, '') || '';
  state.showRawLines = safeGet(STORAGE_KEYS.showRaw, 'false') === 'true';
  state.theme = safeGet(STORAGE_KEYS.theme, 'auto') || 'auto';

  els.staffIdInput.value = state.staffId;
  els.rosterTextarea.value = state.rosterText;
  els.rawToggleCheckbox.checked = state.showRawLines;

  applyTheme(state.theme);
  updateStaffControlsUI();

  if (state.rosterText.trim()) {
    runParse({ notify: false, scrollOnMobile: false });
  } else {
    renderEmptyTimeline('no-roster');
    renderUnrecognizedLines();
  }
}

function updateOfflineStatusUI() {
  const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
  const isControlled = Boolean('serviceWorker' in navigator && navigator.serviceWorker.controller);

  if (els.offlineStatusText) {
    if (isOfflineNow) {
      els.offlineStatusText.textContent = '離線中';
    } else if (isControlled) {
      els.offlineStatusText.textContent = '離線就緒';
    } else {
      els.offlineStatusText.textContent = '本機';
    }
  }

  if (els.offlineReadyText && els.offlineReadyBadge) {
    els.offlineReadyBadge.classList.toggle('is-ready', isControlled || isOfflineNow);
    if (isOfflineNow) {
      els.offlineReadyText.textContent = '目前離線中（本機運作）';
    } else if (isControlled) {
      els.offlineReadyText.textContent = '已離線就緒（飛航模式可用）';
    } else {
      els.offlineReadyText.textContent = '首次快取準備中';
    }
  }
}

function showUpdateBanner(worker) {
  swWaitingWorker = worker;
  if (els.updateBanner) {
    els.updateBanner.hidden = false;
  }
}

function applyPendingUpdate() {
  if (!swWaitingWorker) {
    window.location.reload();
    return;
  }
  if (els.applyUpdateBtn) {
    els.applyUpdateBtn.disabled = true;
    els.applyUpdateBtn.textContent = '更新中...';
  }
  swWaitingWorker.postMessage({ type: 'SKIP_WAITING' });
}

async function checkForAppUpdate() {
  if (!navigator.onLine) {
    showToast('目前離線，有網路時再檢查更新');
    return;
  }
  if (!swRegistration) {
    showToast('目前版本無需手動更新');
    return;
  }
  if (swRegistration.waiting) {
    showUpdateBanner(swRegistration.waiting);
    toggleInfoPopover(false);
    showToast('發現新版本，請點「立即更新」');
    return;
  }
  try {
    await swRegistration.update();
    if (swRegistration.waiting) {
      showUpdateBanner(swRegistration.waiting);
      toggleInfoPopover(false);
      showToast('發現新版本，請點「立即更新」');
    } else if (swRegistration.installing) {
      showToast('正在下載新版本...');
    } else {
      showToast('已是最新版本');
    }
  } catch {
    showToast('暫時無法連線檢查更新');
  }
}

function registerServiceWorker() {
  updateOfflineStatusUI();
  if (
    !('serviceWorker' in navigator) ||
    !(location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ) {
    return;
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    updateOfflineStatusUI();
    if (swWaitingWorker && !swRefreshing) {
      swRefreshing = true;
      window.location.reload();
    }
  });

  navigator.serviceWorker
    .register('./sw.js')
    .then((reg) => {
      swRegistration = reg;
      updateOfflineStatusUI();

      if (reg.waiting && navigator.serviceWorker.controller) {
        showUpdateBanner(reg.waiting);
      }

      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed') {
            if (navigator.serviceWorker.controller) {
              showUpdateBanner(newWorker);
            } else {
              updateOfflineStatusUI();
            }
          }
        });
      });

      // 有網時背景靜音檢查一次新版，不阻塞本機快取秒開
      if (navigator.onLine) {
        reg.update().catch(() => {});
      }
    })
    .catch(() => {
      // 忽略本地不支援或停用 SW 的情況
    });
}

bindEvents();
hydrateFromStorage();
registerServiceWorker();
