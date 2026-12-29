/**
 * 離線航空地勤更表解析器核心模組
 * 零外部依賴，可同時於瀏覽器 (ES Module) 與 Node.js 測試環境執行
 */

const DATE_LINE_RE = /^(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4})$/;
const BLOCK_ON_POST_RE = /^([01]\d|2[0-3])([0-5]\d)\s*(?:hrs?\s+)?ON\s+POST(?:\b.*)?$/i;
const OFF_POST_LINE_RE = /^(?:,\s*)?([01]\d|2[0-3])([0-5]\d)\s*(?:hrs?\s+)?OFF\s+POST(?:\b.*)?$/i;
const HEADER_WITH_STD_RE =
  /^(.*?)\b(STD|ETD)\s*:?\s*([01]\d|2[0-3])([0-5]\d)(?:\s+(\d{2,3})(?=\s|$))?(.*)$/i;
const FLIGHT_HEADER_NO_STD_RE =
  /^[A-Z]{2}\s*\d{2,4}(?:\s*\/\s*\d{2,4})*(?:\s+(?:CIC|GATE|RAMP|ARR|DEP|MAIN|T[12]|BAY|\+|&|[A-Z0-9-]+))*$/i;
const ZONE_HEADER_RE = /^(?:[A-Z]{2,4}\s*)?CIC(?:\s*[\+&/]\s*(?:GATE|RAMP|[A-Z0-9]+))*$/i;

const STAFF_IC_RE = /^I\/?C\s+((?:[A-Z]{1,3}\s*)?\d{4,6})(.*)$/i;
const STAFF_POS_RE = /^(\d{1,2})[.)]?\s+((?:[A-Z]{1,3}\s*)?\d{4,6})(.*)$/i;
const STAFF_DIRECT_RE = /^((?:[A-Z]{1,3}\s*)?\d{4,6})(.*)$/i;

function splitStaffToken(token) {
  const clean = String(token || '').trim().toUpperCase();
  const match = clean.match(/^([A-Z]{1,3})?\s*(\d{4,6})$/);
  if (!match) {
    return { staffPrefix: null, staffId: clean.replace(/\s+/g, '') };
  }
  return {
    staffPrefix: match[1] || null,
    staffId: match[2],
  };
}

/**
 * 將 4 位時間字串（如 "0815"、"0210"）轉換為跨午夜邏輯分鐘數
 * 00:00–05:59 視為翌日凌晨（+1440 分鐘）
 */
export function toLogicalMinutes(hhmm) {
  if (!hhmm || !/^\d{4}$/.test(hhmm)) return null;
  const hh = Number(hhmm.slice(0, 2));
  const mm = Number(hhmm.slice(2, 4));
  if (hh > 23 || mm > 59) return null;
  const total = hh * 60 + mm;
  return hh < 6 ? total + 1440 : total;
}

export function isEarlyMorningTime(hhmm) {
  if (!hhmm || !/^\d{4}$/.test(hhmm)) return false;
  const hh = Number(hhmm.slice(0, 2));
  return hh >= 0 && hh < 6;
}

export function formatTimeColon(hhmm) {
  if (!hhmm || !/^\d{4}$/.test(hhmm)) return '—';
  return `${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}`;
}

function normalizeLine(raw) {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/[\u00A0\u200B\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeFlightTitle(rawTitle) {
  const cleaned = rawTitle.replace(/\s+/g, ' ').trim();
  // 單一航班號如 "XX 101" 統一正規化為 "XX101"；複合任務如 "BB 200/202/204 CIC" 保持清晰可讀
  const singleFlightMatch = cleaned.match(/^([A-Z]{2})\s+(\d{2,4})$/i);
  if (singleFlightMatch) {
    return `${singleFlightMatch[1].toUpperCase()}${singleFlightMatch[2]}`;
  }
  return cleaned.toUpperCase();
}

function parseStaffRemainder(rest) {
  let work = rest || '';

  // 1. 擷取括號內組別，例如 (GA02) 或 (GB02)；抽離時以空白取代，解決 "(GB01)1600" 無空格黏連
  let group = null;
  const groupMatch = work.match(/\(([^)]+)\)/);
  if (groupMatch) {
    group = groupMatch[1].trim().toUpperCase();
    work = work.replace(groupMatch[0], ' ');
  }

  // 2. 檢查 OT 標記（相容 10002OT、10005 OT、10005(GA02)OT）
  const otRe = /(?:^|[\s/,(])OT(?=$|[\s/,)])/i;
  const isOT = otRe.test(work);
  if (isOT) {
    work = work.replace(/(?:^|[\s/,(])OT(?=$|[\s/,)])/gi, ' ');
  }

  // 3. 檢查特殊標記：take over / until CIC END
  const isTakeOver = /\btake\s*over\b/i.test(work);
  const isUntilCicEnd = /\buntil\s+CIC\s+END\b/i.test(work);

  // 4. 先擷取行內 OFF POST（避免後續全局時間清理將 OFF POST 時間一併清走）
  let offPostLabel = null;
  const offPostMatch = work.match(/\b([01]\d|2[0-3])([0-5]\d)\s*(?:hrs?\s+)?off\s*post\b/i);
  if (offPostMatch) {
    offPostLabel = `${offPostMatch[1]}${offPostMatch[2]} OFF POST`;
    work = work.replace(offPostMatch[0], ' ');
  }

  // 5. 檢查行內報到時間（例如 0715 hrs on post / 1600 hrs take over / 0800 take over）
  let inlineTime = null;
  const timeMatch = work.match(/\b([01]\d|2[0-3])([0-5]\d)\b(?:\s*hrs?)?/i);
  if (timeMatch) {
    inlineTime = `${timeMatch[1]}${timeMatch[2]}`;
  }

  const hasOnPostKeyword = /\bon\s*post\b/i.test(work);
  const hasHrsKeyword = /\bhrs?\b/i.test(work);

  // 清理已知關鍵字後，保留任何未預期但有意義的補充備註
  let extraNote = work
    .replace(/\b([01]\d|2[0-3])([0-5]\d)\b(?:\s*hrs?)?/gi, ' ')
    .replace(/\buntil\s+CIC\s+END\b/gi, ' ')
    .replace(/\btake\s*over\b/gi, ' ')
    .replace(/\bon\s*post\b/gi, ' ')
    .replace(/\bhrs?\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s,，、;:/-]+|[\s,，、;:/-]+$/g, '')
    .trim();

  if (extraNote === '-' || extraNote === '/' || extraNote === ':') {
    extraNote = '';
  }

  if (offPostLabel) {
    extraNote = extraNote ? `${extraNote} / ${offPostLabel}` : offPostLabel;
  }

  return {
    group,
    isOT,
    isTakeOver,
    isUntilCicEnd,
    inlineTime,
    hasTimeSignal: Boolean(inlineTime || hasOnPostKeyword || hasHrsKeyword || isTakeOver || offPostLabel),
    extraNote,
  };
}

function tryParseStaffLine(normalized, raw, lineNo, currentSection) {
  let roleType = null; // 'IC' | 'POS' | 'STAFF'
  let position = null;
  let staffId = null;
  let rest = '';

  const icMatch = normalized.match(STAFF_IC_RE);
  if (icMatch) {
    roleType = 'IC';
    position = 'I/C';
    staffId = icMatch[1];
    rest = icMatch[2] || '';
  } else {
    const posMatch = normalized.match(STAFF_POS_RE);
    if (posMatch) {
      const posNum = Number(posMatch[1]);
      if (posNum >= 1 && posNum <= 20) {
        roleType = 'POS';
        position = `${posNum} 號位`;
        staffId = posMatch[2];
        rest = posMatch[3] || '';
      }
    }
  }

  if (!staffId) {
    // 防止 4 位數航班標題（如 "XX1234 STD 2245" 或 "XX1234 CIC"）被 STAFF_DIRECT_RE 誤判為員工行
    if (
      HEADER_WITH_STD_RE.test(normalized) ||
      FLIGHT_HEADER_NO_STD_RE.test(normalized) ||
      ZONE_HEADER_RE.test(normalized)
    ) {
      return null;
    }

    const directMatch = normalized.match(STAFF_DIRECT_RE);
    if (directMatch) {
      const candidateId = directMatch[1];
      const candidateRest = directMatch[2] || '';
      const parsedRest = parseStaffRemainder(candidateRest);

      // 防止雜訊 4 位數字誤判為員工行：直接編號行須符合括號組別、OT、行內時間/關鍵字，或已處於區塊內且數字部分為 5–6 位編號
      const hasStrongSignal =
        Boolean(parsedRest.group) ||
        parsedRest.isOT ||
        parsedRest.hasTimeSignal ||
        parsedRest.isUntilCicEnd;

      const isBareValidStaffInSection =
        Boolean(currentSection) &&
        splitStaffToken(candidateId).staffId.length >= 5 &&
        candidateRest.trim() === '';

      if (hasStrongSignal || isBareValidStaffInSection) {
        roleType = 'STAFF';
        position = null;
        staffId = candidateId;
        rest = candidateRest;
      }
    }
  }

  if (!staffId) return null;

  const { staffPrefix, staffId: normalizedStaffId } = splitStaffToken(staffId);
  const details = parseStaffRemainder(rest);
  return {
    roleType,
    position,
    staffId: normalizedStaffId,
    staffPrefix,
    group: details.group,
    isIC: roleType === 'IC',
    isOT: details.isOT,
    isTakeOver: details.isTakeOver,
    isUntilCicEnd: details.isUntilCicEnd,
    inlineTime: details.inlineTime,
    extraNote: details.extraNote,
    rawLine: raw,
    lineNo,
  };
}

function tryParseSectionHeader(normalized, raw, lineNo) {
  const stdMatch = normalized.match(HEADER_WITH_STD_RE);
  if (stdMatch) {
    const titlePart = stdMatch[1].trim();
    if (!titlePart || /^\d+$/.test(titlePart)) {
      return null;
    }
    const timeType = stdMatch[2].toUpperCase(); // STD or ETD
    const stdEtdTime = `${stdMatch[3]}${stdMatch[4]}`;
    const paxRaw = stdMatch[5];
    const pax = paxRaw !== undefined ? Number(paxRaw) : null;

    return {
      title: normalizeFlightTitle(titlePart),
      rawTitle: titlePart,
      timeType,
      stdEtd: stdEtdTime,
      pax,
      defaultOnPost: null,
      onPostRawLine: null,
      headerRawLine: raw,
      headerLineNo: lineNo,
      icStaffIds: [],
      entries: [],
    };
  }

  if (FLIGHT_HEADER_NO_STD_RE.test(normalized) || ZONE_HEADER_RE.test(normalized)) {
    return {
      title: normalizeFlightTitle(normalized),
      rawTitle: normalized,
      timeType: null,
      stdEtd: null,
      pax: null,
      defaultOnPost: null,
      onPostRawLine: null,
      headerRawLine: raw,
      headerLineNo: lineNo,
      icStaffIds: [],
      entries: [],
    };
  }

  return null;
}

/**
 * 解析整份純文字更表
 */
export function parseRoster(rawText) {
  const text = typeof rawText === 'string' ? rawText : '';
  const lines = text.split(/\r?\n/);

  let rosterDate = null;
  const sections = [];
  let currentSection = null;
  const unrecognizedLines = [];
  const staffIndex = new Set();

  lines.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    const normalized = normalizeLine(rawLine);
    if (!normalized) return;

    // 1. 日期標頭
    const dateMatch = normalized.match(DATE_LINE_RE);
    if (dateMatch) {
      if (!rosterDate) {
        rosterDate = dateMatch[1];
      }
      return;
    }

    // 2. 區塊共用報到時間（例如 "0815 ON POST" 或 "2315 ON POST 888"）
    const onPostMatch = normalized.match(BLOCK_ON_POST_RE);
    if (onPostMatch) {
      if (currentSection) {
        currentSection.defaultOnPost = `${onPostMatch[1]}${onPostMatch[2]}`;
        currentSection.onPostRawLine = rawLine.trim();
      } else {
        unrecognizedLines.push({ lineNo, raw: rawLine.trim(), reason: '未歸屬航班區塊的 ON POST 行' });
      }
      return;
    }

    // 2.5 折行 OFF POST（例如上一行 "10006 (GA02) 2100 ON POST," 後接 "2300 OFF POST"）
    const offPostMatch = normalized.match(OFF_POST_LINE_RE);
    if (offPostMatch) {
      if (currentSection && currentSection.entries.length > 0) {
        const lastEntry = currentSection.entries[currentSection.entries.length - 1];
        const offLabel = `${offPostMatch[1]}${offPostMatch[2]} OFF POST`;
        lastEntry.extraNote = lastEntry.extraNote ? `${lastEntry.extraNote} / ${offLabel}` : offLabel;
        lastEntry.rawLine = `${lastEntry.rawLine}\n${rawLine.trim()}`;
      } else {
        unrecognizedLines.push({ lineNo, raw: rawLine.trim(), reason: '未歸屬人員的 OFF POST 行' });
      }
      return;
    }

    // 3. 人員行（先於標題判斷，避免含 "until CIC END" 的人員行誤判為區塊標題）
    const staffEntry = tryParseStaffLine(normalized, rawLine.trim(), lineNo, currentSection);
    if (staffEntry) {
      if (!currentSection) {
        unrecognizedLines.push({ lineNo, raw: rawLine.trim(), reason: '未歸屬航班區塊的人員行' });
        return;
      }
      if (staffEntry.isIC && !currentSection.icStaffIds.includes(staffEntry.staffId)) {
        currentSection.icStaffIds.push(staffEntry.staffId);
      }
      currentSection.entries.push(staffEntry);
      staffIndex.add(staffEntry.staffId);
      return;
    }

    // 4. 航班 / 任務區塊標題
    const sectionHeader = tryParseSectionHeader(normalized, rawLine.trim(), lineNo);
    if (sectionHeader) {
      currentSection = sectionHeader;
      sections.push(currentSection);
      return;
    }

    // 5. 無法辨識的非空白行（保留供使用者核對，避免靜默漏更）
    unrecognizedLines.push({
      lineNo,
      raw: rawLine.trim(),
      reason: '格式未符合已知航班或人員規則',
    });
  });

  // 展平所有更次並回填同場 I/C、區塊預設 ON POST 與同班完整成員清單
  const allShifts = [];
  for (const section of sections) {
    const icDisplay = section.icStaffIds.length > 0 ? section.icStaffIds.join(' / ') : null;
    const sectionCrew = section.entries.map((member) => ({
      staffId: member.staffId,
      staffPrefix: member.staffPrefix,
      position: member.position,
      isIC: member.isIC,
      group: member.group,
      onPost: member.inlineTime || section.defaultOnPost || null,
      onPostMode: member.isTakeOver ? 'take over' : 'ON POST',
      hasInlineTime: Boolean(member.inlineTime),
      isOT: member.isOT,
      isTakeOver: member.isTakeOver,
      isUntilCicEnd: member.isUntilCicEnd,
      extraNote: member.extraNote,
      lineNo: member.lineNo,
    }));

    for (const entry of section.entries) {
      const onPost = entry.inlineTime || section.defaultOnPost || null;
      const onPostMinutes = toLogicalMinutes(onPost);
      const stdEtdMinutes = toLogicalMinutes(section.stdEtd);

      const tags = [];
      if (entry.staffPrefix) tags.push(entry.staffPrefix);
      if (entry.isOT) tags.push('OT');
      if (entry.isTakeOver) tags.push('take over');
      if (entry.isUntilCicEnd) tags.push('until CIC END');
      if (entry.extraNote) tags.push(entry.extraNote);

      const rawContext = [section.headerRawLine];
      if (!entry.inlineTime && section.onPostRawLine) {
        rawContext.push(section.onPostRawLine);
      }
      rawContext.push(entry.rawLine);

      allShifts.push({
        staffId: entry.staffId,
        staffPrefix: entry.staffPrefix,
        group: entry.group,
        flight: section.title,
        timeType: section.timeType,
        stdEtd: section.stdEtd,
        pax: section.pax,
        onPost,
        onPostMode: entry.isTakeOver ? 'take over' : 'ON POST',
        onPostMinutes,
        stdEtdMinutes,
        isNextDayOnPost: isEarlyMorningTime(onPost),
        isNextDayStd: isEarlyMorningTime(section.stdEtd),
        position: entry.position,
        isIC: entry.isIC,
        sectionIC: icDisplay,
        sectionCrew,
        isOT: entry.isOT,
        isTakeOver: entry.isTakeOver,
        isUntilCicEnd: entry.isUntilCicEnd,
        extraNote: entry.extraNote,
        tags,
        lineNo: entry.lineNo,
        rawLine: entry.rawLine,
        rawContext,
      });
    }
  }

  return {
    rosterDate,
    sections,
    allShifts,
    unrecognizedLines,
    staffIds: Array.from(staffIndex).sort(),
    totalSections: sections.length,
    totalEntries: allShifts.length,
  };
}

/**
 * 依員工編號篩選、按跨午夜時間軸排序，並計算轉場雷達警示與統計摘要
 */
export function buildPersonalSchedule(parsedRoster, staffId, gapThresholdMinutes = 90) {
  const rawClean = String(staffId || '').replace(/\s+/g, '').toUpperCase();
  const cleanId = rawClean ? splitStaffToken(rawClean).staffId : '';
  const threshold = Number.isFinite(Number(gapThresholdMinutes))
    ? Math.max(15, Math.min(360, Number(gapThresholdMinutes)))
    : 90;

  if (!parsedRoster || !cleanId) {
    return {
      staffId: cleanId,
      rosterDate: parsedRoster?.rosterDate || null,
      shifts: [],
      summary: {
        shiftCount: 0,
        totalPax: 0,
        otCount: 0,
        alertCount: 0,
      },
    };
  }

  const matched = parsedRoster.allShifts
    .filter((shift) => shift.staffId === cleanId)
    .map((shift) => ({ ...shift }));

  matched.sort((a, b) => {
    const aMin = a.onPostMinutes ?? a.stdEtdMinutes ?? Number.MAX_SAFE_INTEGER;
    const bMin = b.onPostMinutes ?? b.stdEtdMinutes ?? Number.MAX_SAFE_INTEGER;
    if (aMin !== bMin) return aMin - bMin;
    return a.lineNo - b.lineNo;
  });

  let totalPax = 0;
  let otCount = 0;
  let alertCount = 0;

  const enriched = matched.map((shift, index) => {
    if (typeof shift.pax === 'number') {
      totalPax += shift.pax;
    }
    if (shift.isOT) {
      otCount += 1;
    }

    let gapMinutes = null;
    if (index > 0) {
      const prev = matched[index - 1];
      if (prev.onPostMinutes !== null && shift.onPostMinutes !== null) {
        gapMinutes = shift.onPostMinutes - prev.onPostMinutes;
      }
    }

    const alerts = [];
    if (gapMinutes !== null && gapMinutes < threshold) {
      if (gapMinutes <= 0) {
        alerts.push({
          type: 'overlap',
          severity: 'danger',
          label: gapMinutes === 0 ? '報到時間重疊' : `時間倒掛（${gapMinutes} 分鐘）`,
        });
      } else {
        alerts.push({
          type: 'tight-gap',
          severity: gapMinutes < 60 ? 'danger' : 'warning',
          label: `間隔僅 ${gapMinutes} 分鐘`,
        });
      }
    }

    if (shift.isOT) {
      alerts.push({
        type: 'ot',
        severity: 'danger',
        label: 'OT 加班更',
      });
    }

    if (shift.isTakeOver) {
      alerts.push({
        type: 'take-over',
        severity: 'warning',
        label: 'take over 接更',
      });
    }

    if (alerts.length > 0) {
      alertCount += 1;
    }

    return {
      ...shift,
      order: index + 1,
      gapMinutes,
      alerts,
    };
  });

  return {
    staffId: cleanId,
    rosterDate: parsedRoster.rosterDate,
    shifts: enriched,
    summary: {
      shiftCount: enriched.length,
      totalPax,
      otCount,
      alertCount,
    },
  };
}

/**
 * 將個人更表轉換為整齊的純文字，供一鍵複製貼到 WhatsApp / 備忘錄
 */
export function formatScheduleAsText(schedule) {
  if (!schedule || !schedule.shifts || schedule.shifts.length === 0) {
    return '';
  }

  const dateStr = schedule.rosterDate ? `${schedule.rosterDate}｜` : '';
  const lines = [
    `${dateStr}員工 ${schedule.staffId} 更表`,
    `跟機 ${schedule.summary.shiftCount} 班｜OT ${schedule.summary.otCount} 次`,
    '────────────────',
  ];

  for (const s of schedule.shifts) {
    const timeLabel = s.onPost ? `${s.onPost} ${s.onPostMode}` : '待定時間';
    const nextDayMark = s.isNextDayOnPost ? ' (翌日)' : '';
    const stdPart = s.stdEtd ? `${s.timeType || 'STD'} ${s.stdEtd}` : null;
    const paxPart = typeof s.pax === 'number' ? `Pax ${s.pax}` : null;
    const meta = [stdPart, paxPart].filter(Boolean).join(' · ');

    const headerLine = `${s.order}) ${timeLabel}${nextDayMark}｜${s.flight}${meta ? ` (${meta})` : ''}`;
    lines.push(headerLine);

    const detailParts = [];
    if (s.isIC) {
      detailParts.push('崗位：I/C');
    }
    if (s.sectionIC) {
      detailParts.push(`I/C：${s.isIC ? `${s.sectionIC}（本人）` : s.sectionIC}`);
    }
    if (s.tags.length > 0) {
      detailParts.push(`標記：${s.tags.join(' / ')}`);
    }
    if (s.gapMinutes !== null && s.alerts.some((a) => a.type === 'tight-gap' || a.type === 'overlap')) {
      const gapAlert = s.alerts.find((a) => a.type === 'tight-gap' || a.type === 'overlap');
      detailParts.push(`⚠ ${gapAlert.label}`);
    }

    if (detailParts.length > 0) {
      lines.push(`   ${detailParts.join('｜')}`);
    }
  }

  return lines.join('\n');
}
