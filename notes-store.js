// Заметки на устройстве: дерево папок и заметок, тексты открытых заметок, мои изменения, которые ещё сохраняются.
// Без DOM и без сети: проверяется тестами (tests/notes-store.test.js).
//
// Правила (как у планов, pwa/plans-store.js):
// - экран сразу показывает сохранённое, свежее дерево приходит в фоне одним запросом notesTree;
// - у дерева время начала запроса, которым оно получено: ответ на более ранний запрос не заменяет более новый;
// - моё изменение видно сразу («сохраняется»), «готово» только после ответа сервера; при ошибке как было;
// - подтверждённое изменение держится поверх дерева, пока не придёт ответ на запрос, начатый после подтверждения;
// - текст заметки хранится с её версией (время изменения на Диске): другая версия значит, что текст устарел.
// Здесь только то, что и так приходит с сервера (личные данные в нём метками).
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JarvisNotesStore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TREE_KEY = 'jarvis.notesTree';
  var TEXT_KEY = 'jarvis.noteTexts';
  var OLD_KEY = 'jarvis.notes'; // прежний вид (списки папок по одной): больше не нужен
  var STALE_MS = 30000;
  var TEXT_BUDGET = 1500000; // знаков текста на устройстве; самые давно открытые удаляются первыми

  function norm(s) {
    return String(s || '').toLowerCase().replace(/ё/g, 'е');
  }
  /** Слово без окончания: «заметки», «заметку» → «замет». */
  function stem(w) {
    return w.length > 5 ? w.slice(0, w.length - 2) : w.length > 3 ? w.slice(0, w.length - 1) : w;
  }
  function words(q) {
    return norm(q).split(/[^\p{L}\d]+/u).filter(function (w) { return w.length >= 2; }).map(stem);
  }

  function create(opts) {
    var storage = opts.storage;
    var now = opts.now || Date.now;
    var seq = 0;
    var edits = []; // {id, op, data, state: 'saving' | 'done', doneAt}
    var stale = false;

    function load(key, empty) {
      try { return JSON.parse(storage.getItem(key) || 'null') || empty; } catch (e) { return empty; }
    }
    function save(key, value) {
      try { storage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
    }
    try { if (storage.removeItem) storage.removeItem(OLD_KEY); } catch (e) { /* ничего */ }

    var tree = load(TREE_KEY, null); // {at, req, folders, notes}
    var texts = load(TEXT_KEY, {}); // id → {v, t, at}

    // ---------- Тексты ----------

    function trimTexts() {
      var ids = Object.keys(texts).sort(function (a, b) { return texts[b].at - texts[a].at; });
      var total = 0;
      ids.forEach(function (id) {
        total += texts[id].t.length;
        if (total > TEXT_BUDGET) delete texts[id];
      });
      // Память устройства заполнена: убираем самые старые, пока не сохранится.
      while (!save(TEXT_KEY, texts) && Object.keys(texts).length) {
        var oldest = Object.keys(texts).sort(function (a, b) { return texts[a].at - texts[b].at; })[0];
        delete texts[oldest];
      }
    }
    function putTexts(list) {
      var t = now();
      list.forEach(function (x) { texts[x.id] = { v: String(x.version), t: String(x.text), at: t }; });
      if (list.length) trimTexts();
    }

    // ---------- Дерево ----------

    function applyTree(resp, reqStart) {
      if (!resp || !resp.ok) return false;
      if (tree && tree.req > reqStart) return false;
      var withText = [];
      var notes = (resp.notes || []).map(function (n) {
        if (typeof n.text === 'string') withText.push({ id: n.id, version: n.version, text: n.text });
        return { id: n.id, title: n.title, folderId: n.folderId || '', updated: n.updated, version: String(n.version), dates: n.dates || [] };
      });
      tree = { at: now(), req: reqStart, folders: (resp.folders || []).map(function (f) { return { id: f.id, name: f.name, parentId: f.parentId || '' }; }), notes: notes };
      // Тексты из дерева сохраняем, только если у нас нет текста этой же версии (не трогаем время открытия).
      putTexts(withText.filter(function (x) { return !texts[x.id] || texts[x.id].v !== String(x.version); }));
      if (!save(TREE_KEY, tree)) { texts = {}; save(TEXT_KEY, texts); save(TREE_KEY, tree); }
      edits = edits.filter(function (e) { return !(e.state === 'done' && e.doneAt <= reqStart); });
      stale = false;
      return true;
    }

    /** Дерево с моими изменениями поверх. Элементы со «сохраняется» помечены pending. */
    function view() {
      var folders = tree ? tree.folders.map(function (f) { return Object.assign({}, f); }) : [];
      var notes = tree ? tree.notes.map(function (n) { return Object.assign({}, n); }) : [];
      edits.forEach(function (e) {
        var mark = e.state === 'saving' ? 'saving' : '';
        if (e.op === 'note') {
          notes = notes.filter(function (n) { return n.id !== e.data.id && n.id !== e.data.tmpId; });
          notes.push(Object.assign({}, e.data, { pending: mark }));
        } else if (e.op === 'noteGone') {
          notes = notes.filter(function (n) { return n.id !== e.data.id; });
        } else if (e.op === 'folder') {
          folders = folders.filter(function (f) { return f.id !== e.data.id && f.id !== e.data.tmpId; });
          folders.push(Object.assign({}, e.data, { pending: mark }));
        } else if (e.op === 'folderGone') {
          var gone = {};
          gone[e.data.id] = true;
          // Вложенные папки уходят вместе с ней.
          for (var changed = true; changed;) {
            changed = false;
            folders.forEach(function (f) { if (!gone[f.id] && gone[f.parentId]) { gone[f.id] = true; changed = true; } });
          }
          folders = folders.filter(function (f) { return !gone[f.id]; });
          notes = notes.filter(function (n) { return !gone[n.folderId]; });
        }
      });
      return { folders: folders, notes: notes };
    }

    function folderOf(v, id) {
      if (!id) return { id: '', name: 'Jarvis', parentId: null };
      for (var i = 0; i < v.folders.length; i++) if (v.folders[i].id === id) return v.folders[i];
      return null;
    }

    function crumbs(id) {
      var v = view();
      var out = [];
      for (var f = folderOf(v, id), d = 0; f && f.id && d < 40; f = folderOf(v, f.parentId), d++) out.unshift({ id: f.id, name: f.name, pending: f.pending });
      return out;
    }

    function path(id) {
      return crumbs(id).map(function (c) { return c.name; }).join(' / ');
    }

    function countDeep(v, id) {
      var n = v.notes.filter(function (x) { return x.folderId === id; }).length;
      v.folders.forEach(function (f) { if (f.parentId === id) n += countDeep(v, f.id); });
      return n;
    }

    /** Содержимое папки: папки по имени, заметки от новых к старым. null, если такой папки нет. */
    function list(id) {
      var v = view();
      if (!folderOf(v, id || '')) return null;
      var key = id || '';
      return {
        folders: v.folders.filter(function (f) { return f.parentId === key; })
          .map(function (f) { return { id: f.id, name: f.name, pending: f.pending, count: countDeep(v, f.id) }; })
          .sort(function (a, b) { return a.name.localeCompare(b.name, 'ru'); }),
        notes: v.notes.filter(function (n) { return n.folderId === key; })
          .sort(function (a, b) { return String(b.updated).localeCompare(String(a.updated)); })
      };
    }

    /** Все папки для «Переместить»: корень первым, дальше по пути. */
    function allFolders() {
      var v = view();
      return [{ id: '', path: '' }].concat(v.folders.filter(function (f) { return !f.pending; })
        .map(function (f) { return { id: f.id, path: path(f.id) }; })
        .sort(function (a, b) { return a.path.localeCompare(b.path, 'ru'); }));
    }

    function note(id) {
      var v = view();
      for (var i = 0; i < v.notes.length; i++) if (v.notes[i].id === id || v.notes[i].tmpId === id) return v.notes[i];
      return null;
    }

    function text(id) {
      var x = texts[id];
      return x ? { version: x.v, text: x.t } : null;
    }

    /** Поиск на устройстве: название, папка, сохранённые тексты. Сервер потом пришлёт свой (по всем текстам). */
    function search(q, limit) {
      var ws = words(q);
      if (!ws.length) return [];
      var v = view();
      return v.notes.map(function (n) {
        var title = norm(n.title);
        var folder = norm(path(n.folderId));
        var body = texts[n.id] && texts[n.id].v === n.version ? texts[n.id].t : '';
        var low = norm(body);
        var score = 0;
        var at = -1;
        ws.forEach(function (w) {
          if (title.indexOf(w) >= 0) score += 5;
          if (folder.indexOf(w) >= 0) score += 2;
          var i = low.indexOf(w);
          if (i >= 0) { score += 1; if (at < 0 || i < at) at = i; }
        });
        var from = Math.max(0, at - 60);
        var snippet = at < 0 ? body.slice(0, 140) : (from ? '…' : '') + body.slice(from, from + 160);
        return { id: n.id, title: n.title, folder: path(n.folderId), snippet: snippet.replace(/\s+/g, ' ').trim(), score: score, updated: n.updated, pending: n.pending };
      }).filter(function (x) { return x.score > 0; }).sort(function (a, b) {
        return b.score - a.score || String(b.updated).localeCompare(String(a.updated));
      }).slice(0, limit || 20);
    }

    // ---------- Мои изменения ----------

    /** Начать изменение: видно сразу. op: note (создать, изменить, перенести), noteGone, folder, folderGone. */
    function begin(op, data) {
      var e = { id: ++seq, op: op, data: Object.assign({}, data), state: 'saving', doneAt: 0 };
      edits.push(e);
      return e.id;
    }
    /** Сервер ответил «готово». data: то, что вернул сервер (например, настоящий номер вместо временного). */
    function confirm(id, data) {
      edits.forEach(function (e) {
        if (e.id !== id) return;
        if (data) e.data = Object.assign({}, e.data, data);
        e.state = 'done';
        e.doneAt = now();
        stale = true;
      });
    }
    /** Не получилось: изменение убирается, на экране как было. */
    function fail(id) {
      edits = edits.filter(function (e) { return e.id !== id; });
    }
    function saving() {
      return edits.some(function (e) { return e.state === 'saving'; });
    }

    return {
      applyTree: applyTree,
      hasTree: function () { return !!tree; },
      at: function () { return tree ? tree.at : 0; },
      isStale: function () { return stale || !tree || now() - tree.at > STALE_MS; },
      invalidate: function () { stale = true; },
      view: view,
      list: list,
      crumbs: crumbs,
      path: path,
      count: function (id) { return countDeep(view(), id || ''); },
      exists: function (id) { return !!folderOf(view(), id || ''); },
      allFolders: allFolders,
      note: note,
      text: text,
      putText: function (id, version, t) { putTexts([{ id: id, version: version, text: t }]); },
      search: search,
      begin: begin,
      confirm: confirm,
      fail: fail,
      saving: saving
    };
  }

  return { create: create, words: words, STALE_MS: STALE_MS };
});
