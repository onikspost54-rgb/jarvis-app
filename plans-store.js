// Планы на устройстве: сохранённые месяцы и мои изменения, которые ещё сохраняются.
// Без DOM и без сети: проверяется тестами (tests/plans-store.test.js).
//
// Правила:
// - экран сразу показывает сохранённое, свежее приходит в фоне;
// - у каждого месяца время начала запроса, которым он получен; ответ на более ранний запрос
//   не заменяет более новый (старый ответ не перезаписывает новый);
// - моё изменение видно сразу («сохраняется»), «готово» только после ответа сервера;
//   при ошибке изменение убирается и на экране снова как было;
// - подтверждённое изменение держится поверх данных, пока не придёт ответ на запрос,
//   начатый уже после подтверждения (в нём изменение точно есть).
// Здесь только то, что и раньше было на устройстве: ответы сервера (личные данные в них метками).
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JarvisPlansStore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var KEY = 'jarvis.plans2';
  var MAX_MONTHS = 24; // больше не храним: память устройства
  var STALE_MS = 30000; // моложе этого не перезапрашиваем при переключении экранов
  var MAX_RUN = 4; // месяцев в одном запросе (сервер принимает до 125 дней)

  function pad(n) { return String(n).padStart(2, '0'); }
  function monthOf(iso) { return iso.slice(0, 7); }
  function addMonth(m, n) {
    var y = Number(m.slice(0, 4));
    var mm = Number(m.slice(5, 7)) - 1 + n;
    y += Math.floor(mm / 12);
    mm = ((mm % 12) + 12) % 12;
    return y + '-' + pad(mm + 1);
  }
  function monthsBetween(a, b) {
    var out = [];
    for (var m = a; m <= b && out.length < 240; m = addMonth(m, 1)) out.push(m);
    return out;
  }
  /** Месяцы, которые задевает период дат. */
  function monthsOf(fromIso, toIso) { return monthsBetween(monthOf(fromIso), monthOf(toIso)); }
  function lastDay(m) {
    var d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0));
    return m + '-' + pad(d.getUTCDate());
  }
  function uniqSorted(list) {
    return list.slice().sort().filter(function (m, i, a) { return i === 0 || a[i - 1] !== m; });
  }
  /** Период запроса для месяцев: с 1-го числа первого по последнее число последнего. */
  function rangeOf(months) {
    var s = uniqSorted(months);
    return [s[0] + '-01', lastDay(s[s.length - 1])];
  }
  /** Подряд идущие месяцы кусками не больше MAX_RUN: каждый кусок одним запросом. */
  function runs(months) {
    var out = [];
    uniqSorted(months).forEach(function (m) {
      var cur = out[out.length - 1];
      if (cur && cur.length < MAX_RUN && addMonth(cur[cur.length - 1], 1) === m) cur.push(m);
      else out.push([m]);
    });
    return out;
  }

  function create(opts) {
    var storage = opts.storage;
    var D = opts.dates;
    var now = opts.now || Date.now;
    var state = load();
    var pending = []; // события: {key, ev, orig, months, state, doneAt}
    var pendingTasks = []; // задачи: {key, kind: 'set'|'add', id, done, task, state, doneAt}
    var seq = 0;
    var staleBefore = 0;

    function empty() { return { v: 1, months: {}, tasks: null, readPrimary: false }; }
    function load() {
      try {
        var s = JSON.parse(storage.getItem(KEY) || 'null');
        if (s && s.v === 1 && s.months) return s;
      } catch (e) { /* испорчено: начнём заново */ }
      return empty();
    }
    function save() {
      var keys = Object.keys(state.months);
      if (keys.length > MAX_MONTHS) {
        keys.sort(function (a, b) { return state.months[b].req - state.months[a].req; })
          .slice(MAX_MONTHS).forEach(function (k) { delete state.months[k]; });
      }
      try { storage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* память заполнена: остаётся в памяти страницы */ }
    }
    function evMonths(ev) {
      var s = D.isoOf(ev.start);
      var e = ev.end > ev.start ? D.isoOf(ev.end - 1) : s;
      return monthsOf(s, e);
    }
    /** Событие задевает дни from..to (по Вене). */
    function overlaps(ev, from, to) {
      var s = D.isoOf(ev.start);
      var e = ev.end > ev.start ? D.isoOf(ev.end - 1) : s;
      return s <= to && e >= from;
    }
    /** Удаление касается события: то же событие или, для всей серии, любой её повтор. */
    function delMatches(p, ev) {
      return ev.id === p.orig.id && (p.orig.series || ev.start === p.orig.start);
    }
    function find(list, key) {
      for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
      return null;
    }

    /** Ответ сервера за месяцы months на запрос, начатый в reqStart. Возвращает, что изменилось. */
    function apply(resp, reqStart, months, withTasks) {
      var changed = [];
      months.forEach(function (m) {
        var old = state.months[m];
        if (old && old.req > reqStart) return; // уже есть ответ на более поздний запрос
        state.months[m] = { req: reqStart, events: [], noteDates: [] };
        changed.push(m);
      });
      var set = {};
      changed.forEach(function (m) { set[m] = true; });
      (resp.events || []).forEach(function (ev) {
        evMonths(ev).forEach(function (m) { if (set[m]) state.months[m].events.push(ev); });
      });
      (resp.noteDates || []).forEach(function (d) {
        var m = monthOf(String(d.date || ''));
        if (set[m]) state.months[m].noteDates.push(d);
      });
      var tasksChanged = false;
      if (withTasks && Array.isArray(resp.tasks) && (!state.tasks || state.tasks.req <= reqStart)) {
        state.tasks = { req: reqStart, list: resp.tasks };
        tasksChanged = true;
      }
      if (typeof resp.readPrimary === 'boolean' && changed.length) state.readPrimary = resp.readPrimary;
      pending = pending.filter(function (p) {
        // >=: запрос, начатый в ту же миллисекунду, отправлен уже после подтверждения (подтверждение раньше в коде).
        return !(p.state === 'done' && p.months.every(function (m) { return state.months[m] && state.months[m].req >= p.doneAt; }));
      });
      pendingTasks = pendingTasks.filter(function (p) {
        return !(p.state === 'done' && state.tasks && state.tasks.req >= p.doneAt);
      });
      save();
      return { months: changed, tasks: tasksChanged };
    }

    /** Что показать за период: события (с моими несохранёнными), даты из заметок, каких месяцев нет. */
    function view(from, to) {
      var ms = monthsOf(from, to);
      var hidden = {};
      pending.forEach(function (p) { if (p.orig && !p.del) hidden[p.orig.id + '|' + p.orig.start] = true; });
      var dels = pending.filter(function (p) { return p.del; });
      var seen = {};
      var events = [];
      var noteDates = [];
      var oldest = null;
      var missing = [];
      ms.forEach(function (m) {
        var x = state.months[m];
        if (!x) { missing.push(m); return; }
        if (oldest === null || x.req < oldest) oldest = x.req;
        x.events.forEach(function (ev) {
          var k = ev.id + '|' + ev.start;
          if (seen[k] || hidden[k] || !overlaps(ev, from, to)) return;
          seen[k] = true;
          // Удаление: пока сохраняется, событие видно с пометкой; после «готово» его нет.
          var d = null;
          dels.forEach(function (p) { if (delMatches(p, ev)) d = p; });
          if (d && d.state === 'done') return;
          if (d) {
            var c = {};
            Object.keys(ev).forEach(function (key) { c[key] = ev[key]; });
            c.pending = 'deleting';
            events.push(c);
            return;
          }
          events.push(ev);
        });
        x.noteDates.forEach(function (d) { if (d.date >= from && d.date <= to) noteDates.push(d); });
      });
      pending.forEach(function (p) {
        if (p.del || !overlaps(p.ev, from, to)) return;
        var ev = {};
        Object.keys(p.ev).forEach(function (k) { ev[k] = p.ev[k]; });
        ev.pending = p.state;
        ev.doneAt = p.doneAt;
        events.push(ev);
      });
      events.sort(function (a, b) { return a.start - b.start || a.end - b.end; });
      return { events: events, noteDates: noteDates, missing: missing, at: oldest, readPrimary: !!state.readPrimary };
    }

    function tasks() {
      var list = state.tasks ? state.tasks.list.map(function (t) {
        var c = {};
        Object.keys(t).forEach(function (k) { c[k] = t[k]; });
        return c;
      }) : null;
      if (!list && !pendingTasks.length) return { list: null, at: null };
      list = list || [];
      pendingTasks.forEach(function (p) {
        if (p.kind === 'set') {
          list.forEach(function (t) { if (t.id === p.id) { t.done = p.done; t.pending = p.state; t.doneAt = p.doneAt; } });
        } else if (!list.some(function (t) { return t.id === p.task.id; })) {
          var c = {};
          Object.keys(p.task).forEach(function (k) { c[k] = p.task[k]; });
          c.pending = p.state;
          c.doneAt = p.doneAt;
          list.push(c);
        }
      });
      return { list: list, at: state.tasks ? state.tasks.req : null };
    }

    function isStale(months) {
      var t = now();
      return months.some(function (m) {
        var x = state.months[m];
        return !x || t - x.req > STALE_MS || x.req < staleBefore;
      });
    }

    return {
      apply: apply,
      view: view,
      tasks: tasks,
      has: function (m) { return !!state.months[m]; },
      isStale: isStale,
      tasksStale: function () { return !state.tasks || now() - state.tasks.req > STALE_MS || state.tasks.req < staleBefore; },
      /** Что-то изменилось на сервере (чат, заметки): при следующем открытии экраны перезапросят. */
      invalidate: function () { staleBefore = now(); },
      clear: function () { state = empty(); save(); },
      // ---- мои изменения событий ----
      addPending: function (ev, orig, months) {
        var p = { key: ++seq, ev: ev, orig: orig || null, months: uniqSorted(months), state: 'saving', doneAt: 0 };
        pending.push(p);
        return p.key;
      },
      confirm: function (key) {
        var p = find(pending, key);
        if (!p) return;
        p.state = 'done';
        p.doneAt = now();
        if (p.del) {
          // Сервер удалил и проверил: убираем из всех сохранённых месяцев (у серии повторы и в тех, что сейчас не перечитываем).
          Object.keys(state.months).forEach(function (m) {
            state.months[m].events = state.months[m].events.filter(function (ev) { return !delMatches(p, ev); });
          });
          save();
        }
      },
      /** Удалить событие (series: всю серию). Сразу «удаляется», после «готово» исчезает, при ошибке как было. */
      addDelete: function (orig, months) {
        var p = { key: ++seq, del: true, ev: null, orig: { id: orig.id, start: orig.start, series: !!orig.series }, months: uniqSorted(months), state: 'saving', doneAt: 0 };
        pending.push(p);
        return p.key;
      },
      drop: function (key) { pending = pending.filter(function (p) { return p.key !== key; }); },
      // ---- мои изменения задач ----
      setTask: function (id, done) {
        var p = { key: ++seq, kind: 'set', id: id, done: !!done, state: 'saving', doneAt: 0 };
        pendingTasks.push(p);
        return p.key;
      },
      addTask: function (task) {
        var p = { key: ++seq, kind: 'add', id: task.id, task: task, state: 'saving', doneAt: 0 };
        pendingTasks.push(p);
        return p.key;
      },
      confirmTask: function (key, serverTask) {
        var p = find(pendingTasks, key);
        if (!p) return;
        p.state = 'done';
        p.doneAt = now();
        if (serverTask && p.kind === 'add') { p.task = serverTask; p.id = serverTask.id; }
        if (serverTask && p.kind === 'set') p.done = !!serverTask.done;
      },
      dropTask: function (key) { pendingTasks = pendingTasks.filter(function (p) { return p.key !== key; }); },
      pendingCount: function () { return pending.length + pendingTasks.length; }
    };
  }

  return {
    KEY: KEY, STALE_MS: STALE_MS, MAX_RUN: MAX_RUN,
    monthOf: monthOf, addMonth: addMonth, monthsBetween: monthsBetween, monthsOf: monthsOf,
    rangeOf: rangeOf, runs: runs, create: create
  };
});
