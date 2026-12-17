// Даты для экранов «Сегодня» и «Календарь». Всё по часовому поясу Europe/Vienna,
// где бы ни было устройство. Без DOM: проверяется тестами (tests/dates.test.js).
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JarvisDates = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TZ = 'Europe/Vienna';
  var DAY = 86400000;
  var WEEKDAYS = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
  var WEEKDAYS_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
  var MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  var MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];

  var fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });

  function parts(ms) {
    var o = {};
    fmt.formatToParts(new Date(ms)).forEach(function (p) { o[p.type] = p.value; });
    return o;
  }

  /** «2026-12-17» по Вене. */
  function isoOf(ms) {
    var p = parts(ms);
    return p.year + '-' + p.month + '-' + p.day;
  }

  /** «17:05» по Вене. */
  function hmOf(ms) {
    var p = parts(ms);
    return p.hour + ':' + p.minute;
  }

  /** «2026-12-18», «17:00» по Вене → миллисекунды. */
  function toMs(iso, hm) {
    var want = Date.parse(iso + 'T' + hm + ':00Z');
    var guess = want;
    for (var i = 0; i < 3; i++) {
      var p = parts(guess);
      var local = Date.parse(p.year + '-' + p.month + '-' + p.day + 'T' + (p.hour === '24' ? '00' : p.hour) + ':' + p.minute + ':00Z');
      if (local === want) break;
      guess += want - local;
    }
    return guess;
  }

  function utc(iso) {
    return Date.parse(iso + 'T12:00:00Z');
  }

  function addDays(iso, n) {
    return new Date(utc(iso) + n * DAY).toISOString().slice(0, 10);
  }

  /** 0 = понедельник … 6 = воскресенье. */
  function weekday(iso) {
    return (new Date(utc(iso)).getUTCDay() + 6) % 7;
  }

  function weekStart(iso) {
    return addDays(iso, -weekday(iso));
  }

  function monthStart(iso) {
    return iso.slice(0, 8) + '01';
  }

  function addMonths(iso, n) {
    var y = Number(iso.slice(0, 4));
    var m = Number(iso.slice(5, 7)) - 1 + n;
    y += Math.floor(m / 12);
    m = ((m % 12) + 12) % 12;
    return y + '-' + String(m + 1).padStart(2, '0') + '-01';
  }

  /** Сетка месяца: 6 недель с понедельника, 42 дня. */
  function monthGrid(iso) {
    var first = weekStart(monthStart(iso));
    var days = [];
    for (var i = 0; i < 42; i++) days.push(addDays(first, i));
    return days;
  }

  function dayNum(iso) {
    return Number(iso.slice(8, 10));
  }

  /** «четверг, 17 декабря». */
  function dayLabel(iso) {
    return WEEKDAYS[weekday(iso)] + ', ' + dayNum(iso) + ' ' + MONTHS_GEN[Number(iso.slice(5, 7)) - 1];
  }

  /** «чт, 17». */
  function dayShort(iso) {
    return WEEKDAYS_SHORT[weekday(iso)] + ', ' + dayNum(iso);
  }

  /** «14–20 декабря», «29 декабря – 4 января». */
  function rangeLabel(from, to) {
    var mf = Number(from.slice(5, 7)) - 1;
    var mt = Number(to.slice(5, 7)) - 1;
    if (mf === mt) return dayNum(from) + '–' + dayNum(to) + ' ' + MONTHS_GEN[mt];
    return dayNum(from) + ' ' + MONTHS_GEN[mf] + ' – ' + dayNum(to) + ' ' + MONTHS_GEN[mt];
  }

  /** «декабрь 2026». */
  function monthLabel(iso) {
    return MONTHS[Number(iso.slice(5, 7)) - 1] + ' ' + iso.slice(0, 4);
  }

  /** Время события для списка: «17:00–23:00», «17:00» (без конца), «весь день», «с 22:00» / «до 02:00» для событий через полночь. */
  function timeText(ev, dayIso) {
    if (ev.allDay) return 'весь день';
    var sIso = isoOf(ev.start);
    var eIso = ev.end > ev.start ? isoOf(ev.end - 1) : sIso; // без конца: конец = начало
    var s = hmOf(ev.start);
    var e = hmOf(ev.end);
    if (!dayIso || (sIso === dayIso && eIso === dayIso)) return ev.end === ev.start ? s : s + '–' + e;
    if (sIso === dayIso) return 'с ' + s;
    if (eIso === dayIso) return 'до ' + e;
    return 'весь день';
  }

  /** {iso: [события]} по дням from..to. Событие через полночь попадает в каждый свой день. */
  function byDay(events, from, to) {
    var out = {};
    for (var d = from; d <= to; d = addDays(d, 1)) out[d] = [];
    events.forEach(function (ev) {
      var s = isoOf(ev.start);
      var e = ev.end > ev.start ? isoOf(ev.end - 1) : s;
      for (var d = s < from ? from : s; d <= e && d <= to; d = addDays(d, 1)) out[d].push(ev);
    });
    return out;
  }

  /** «17:5» → «17:05»; неверное → ''. */
  function normTime(v) {
    var m = String(v || '').trim().match(/^(\d{1,2})(?:[:.](\d{2}))?$/);
    if (!m) return '';
    var h = Number(m[1]);
    var mi = m[2] === undefined ? 0 : Number(m[2]);
    if (h > 23 || mi > 59) return '';
    return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
  }

  return {
    TZ: TZ, isoOf: isoOf, hmOf: hmOf, toMs: toMs, addDays: addDays, weekday: weekday, weekStart: weekStart,
    monthStart: monthStart, addMonths: addMonths, monthGrid: monthGrid, dayLabel: dayLabel, dayShort: dayShort,
    rangeLabel: rangeLabel, monthLabel: monthLabel, timeText: timeText, byDay: byDay, normTime: normTime
  };
});
