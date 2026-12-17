// Защита личных данных. Работает только на устройстве владельца.
// 1) Перед отправкой заменяет имя, телефон, адрес, почту и дату рождения метками.
// 2) Не отправляет сообщение, если в нём что-то похожее на номер карты, IBAN, номер страховки или пароль.
// Тесты: tests/privacy.test.js (запуск: npm test).
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JarvisPrivacy = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LABELS = {
    names: '[ИМЯ]',
    phones: '[ТЕЛЕФОН]',
    addresses: '[АДРЕС]',
    emails: '[ПОЧТА]',
    birthdates: '[ДАТА_РОЖДЕНИЯ]'
  };

  var B = '(?<![\\p{L}\\d])'; // перед совпадением не буква и не цифра
  var A = '(?![\\p{L}\\d])'; // после совпадения не буква и не цифра
  var SEP = '[\\s\\-().\\/]*'; // разделители внутри телефона

  function esc(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /** Список значений: имена и телефоны через запятую или с новой строки, адреса по строкам. */
  function list(v, byLineOnly) {
    if (!v) return [];
    if (Array.isArray(v)) return v.map(function (s) { return String(s).trim(); }).filter(Boolean);
    return String(v).split(byLineOnly ? /\n+/ : /[\n,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  }

  function normalizePersonal(p) {
    p = p || {};
    return {
      names: list(p.names),
      phones: list(p.phones),
      addresses: list(p.addresses, true),
      emails: list(p.emails),
      birthdates: list(p.birthdates)
    };
  }

  // ---------- Имя ----------

  var RU_ENDINGS = ['', 'а', 'я', 'у', 'ю', 'е', 'и', 'ы', 'о', 'ь', 'й', 'ой', 'ей', 'ом', 'ем', 'ою', 'ею', 'ью'];

  function nameWordPattern(w) {
    if (/[а-яё]/i.test(w) && w.length >= 3) {
      var stem = w.replace(/[аяоеьйиыу]$/i, '');
      return esc(stem) + '(?:' + RU_ENDINGS.map(esc).join('|') + ')';
    }
    return esc(w);
  }

  function namePatterns(name) {
    var words = name.split(/\s+/).filter(Boolean);
    var out = [words.map(nameWordPattern).join('\\s+')];
    words.forEach(function (w) { if (w.length >= 3) out.push(nameWordPattern(w)); });
    return out;
  }

  // ---------- Телефон ----------

  function spacedDigits(d) {
    return d.split('').join(SEP);
  }

  function phonePattern(phone) {
    var raw = String(phone).trim();
    var digits = raw.replace(/\D/g, '');
    if (digits.length < 6) return null;
    var nsn = [];
    if (/^\+/.test(raw) || /^00/.test(digits)) {
      var d = digits.replace(/^00/, '');
      for (var cc = 1; cc <= 3; cc++) if (d.length - cc >= 6) nsn.push(d.slice(cc));
      nsn.push(d);
    } else {
      nsn.push(digits.replace(/^0/, ''));
      nsn.push(digits);
    }
    var core = nsn.map(spacedDigits).join('|');
    return '(?<!\\d)(?:(?:\\+|00)\\d{1,3}' + SEP + ')?(?:\\(?0\\)?' + SEP + ')?(?:' + core + ')(?!\\d)';
  }

  // ---------- Дата рождения ----------

  var MONTHS = [
    'январ[яь]|jänner|januar|january|jan', 'феврал[яь]|februar|feber|february|feb', 'марта?|märz|maerz|march|mar',
    'апрел[яь]|april|apr', 'ма[яй]|mai|may', 'июн[яь]|juni|june|jun', 'июл[яь]|juli|july|jul',
    'августа?|august|aug', 'сентябр[яь]|september|sept|sep', 'октябр[яь]|oktober|october|okt|oct',
    'ноябр[яь]|november|nov', 'декабр[яь]|dezember|december|dez|dec'
  ];

  function parseBirthdate(s) {
    var m = String(s).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) return { y: m[1], m: Number(m[2]), d: Number(m[3]) };
    m = String(s).trim().match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
    if (m) return { y: m[3], m: Number(m[2]), d: Number(m[1]) };
    return null;
  }

  function birthdatePatterns(s) {
    var b = parseBirthdate(s);
    if (!b) return [esc(s)];
    var dd = (b.d < 10 ? '0?' : '') + b.d;
    var mm = (b.m < 10 ? '0?' : '') + b.m;
    var yy = '(?:' + b.y + '|' + b.y.slice(2) + ')';
    var ds = '\\s*[./\\-]\\s*';
    return [
      '(?<!\\d)' + dd + ds + mm + ds + yy + '(?!\\d)',
      '(?<!\\d)' + b.y + ds + mm + ds + dd + '(?!\\d)',
      '(?<!\\d)' + dd + '\\.?\\s*(?:' + MONTHS[b.m - 1] + ')\\.?\\s*,?\\s*' + yy + '(?!\\d)(?:\\s*(?:г\\.|года?|г)' + A + ')?',
      B + '(?:' + MONTHS[b.m - 1] + ')\\.?\\s+' + dd + ',?\\s+' + yy + '(?!\\d)'
    ];
  }

  // ---------- Адрес ----------

  function addressTokenPattern(tok) {
    var st = tok.match(/^(.*?)(stra(?:ß|ss)e|str\.?)$/i);
    if (st) return esc(st[1]) + '\\s*-?\\s*(?:stra(?:ß|ss)e|str\\.?)';
    var num = tok.match(/^(\d+[a-zа-я]?)(\/.+)$/i);
    if (num) return esc(num[1]) + '(?:\\s*\\/\\s*' + esc(num[2].slice(1)).replace(/\\\//g, '\\s*\\/\\s*') + ')?';
    return esc(tok);
  }

  function addressPartPattern(part) {
    return part.trim().split(/\s+/).map(addressTokenPattern).join('\\s*,?\\s*');
  }

  function addressPatterns(addr) {
    var out = [];
    var parts = addr.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    out.push(parts.map(addressPartPattern).join('\\s*,?\\s*'));
    parts.forEach(function (p) {
      if (/\d/.test(p) && p.replace(/\s/g, '').length >= 4) out.push(addressPartPattern(p));
      // Улица без номера дома: «живу на Mariahilfer Straße».
      var noNum = p.replace(/\s+\d+\S*$/, '').trim();
      if (noNum !== p && noNum.replace(/[^\p{L}]/gu, '').length >= 6) out.push(addressPartPattern(noNum));
    });
    return out;
  }

  // ---------- Замена ----------

  function patternsFor(kind, value) {
    if (kind === 'names') return namePatterns(value).map(function (p) { return B + p + A; });
    if (kind === 'phones') { var p = phonePattern(value); return p ? [p] : []; }
    if (kind === 'emails') return [esc(value)];
    if (kind === 'birthdates') return birthdatePatterns(value);
    if (kind === 'addresses') return addressPatterns(value).map(function (p) { return B + p + A; });
    return [];
  }

  // Порядок важен: почта раньше имени (в адресе почты бывает имя), адрес раньше имени.
  var ORDER = ['emails', 'phones', 'birthdates', 'addresses', 'names'];

  /** Возвращает {text, replaced: ['[ИМЯ]', ...]} */
  function redact(text, personal) {
    var p = normalizePersonal(personal);
    var out = String(text || '');
    var replaced = [];
    ORDER.forEach(function (kind) {
      // Длинные значения первыми, чтобы «Иван Петров» заменился целиком раньше, чем «Иван».
      var pats = [];
      p[kind].forEach(function (v) { pats = pats.concat(patternsFor(kind, v)); });
      pats.sort(function (a, b) { return b.length - a.length; });
      pats.forEach(function (src) {
        var re = new RegExp(src, 'giu');
        if (re.test(out)) {
          out = out.replace(new RegExp(src, 'giu'), LABELS[kind]);
          if (replaced.indexOf(LABELS[kind]) < 0) replaced.push(LABELS[kind]);
        }
      });
    });
    return { text: out, replaced: replaced };
  }

  /** Обратная замена только для показа на этом устройстве. */
  function restore(text, personal) {
    var p = normalizePersonal(personal);
    var out = String(text || '');
    Object.keys(LABELS).forEach(function (kind) {
      if (p[kind].length) out = out.split(LABELS[kind]).join(p[kind][0]);
    });
    return out;
  }

  // ---------- Запрещённое: карта, IBAN, номер страховки, пароль ----------

  function luhnOk(d) {
    var sum = 0;
    for (var i = 0; i < d.length; i++) {
      var x = Number(d.charAt(d.length - 1 - i));
      if (i % 2 === 1) { x *= 2; if (x > 9) x -= 9; }
      sum += x;
    }
    return sum % 10 === 0;
  }

  function ibanOk(raw) {
    var s = raw.replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
    var r = s.slice(4) + s.slice(0, 4);
    var rem = 0;
    for (var i = 0; i < r.length; i++) {
      var c = r.charAt(i);
      var v = c >= 'A' && c <= 'Z' ? String(c.charCodeAt(0) - 55) : c;
      for (var j = 0; j < v.length; j++) rem = (rem * 10 + Number(v.charAt(j))) % 97;
    }
    return rem === 1;
  }

  /** Австрийский номер социального страхования: 4 цифры (3 + контрольная) + ДДММГГ. */
  function svnrOk(d) {
    if (!/^\d{10}$/.test(d) || d.charAt(0) === '0') return false;
    var w = [3, 7, 9, 0, 5, 8, 4, 2, 1, 6];
    var sum = 0;
    for (var i = 0; i < 10; i++) sum += Number(d.charAt(i)) * w[i];
    if (sum % 11 !== Number(d.charAt(3))) return false;
    var dd = Number(d.slice(4, 6));
    var mm = Number(d.slice(6, 8));
    return dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12;
  }

  var INSURANCE_WORDS = new RegExp(B + '(?:страхов\\p{L}*|snils|снилс|versicherungs\\p{L}*|sozialversicherung\\p{L}*|sv-?nummer|svnr|e-card|social\\s+security|ssn)' + A, 'iu');
  var PASSWORD_WORDS = new RegExp(B + '(?:парол\\p{L}*|пин-?код\\p{L}*|pin|pin-?code|password|passwort|kennwort|passwd|pwd|passcode|код\\s+доступа)' + A, 'giu');
  var PASSWORD_SEP = /^\s*(?:[:=]|[—–-](?=\s)|это(?![\p{L}])|is(?![\p{L}])|ist(?![\p{L}])|lautet(?![\p{L}]))\s*\S{3,}/iu;

  var MESSAGES = {
    card: 'Похоже на номер карты. Не отправляю: с картами и оплатой я не работаю.',
    iban: 'Похоже на IBAN. Не отправляю: с банковскими данными я не работаю.',
    insurance: 'Похоже на номер страховки. Не отправляю: такие данные мне не нужны.',
    password: 'Похоже на пароль или PIN. Не отправляю: пароли мне давать нельзя.'
  };

  /** null или {kind, message}. */
  function findBlocked(text) {
    var t = String(text || '');

    // IBAN раньше карты: в IBAN тоже есть группы по 4 цифры.
    // Проверка контрольной суммы; или слово IBAN рядом с длинным номером.
    var ibans = t.match(/(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}(?: ?[A-Za-z0-9]){11,30}/g) || [];
    for (var k = 0; k < ibans.length; k++) if (ibanOk(ibans[k])) return hit('iban');
    if (/iban\W{0,5}[A-Za-z]{2}\s?\d{2}(?:\s?[A-Za-z0-9]){8,}/i.test(t)) return hit('iban');

    // Карта: 13–19 цифр, проходит проверку Луна; или вид «4 группы по 4 цифры».
    if (/(?<![\d+])\d{4}([ -])\d{4}\1\d{4}\1\d{4}(?!\d)/.test(t)) return hit('card');
    var cards = t.match(/(?<![\d+])(?:\d[ -]?){12,18}\d(?!\d)/g) || [];
    for (var i = 0; i < cards.length; i++) {
      var d = cards[i].replace(/\D/g, '');
      if (d.length >= 13 && d.length <= 19 && !/^00/.test(d) && luhnOk(d)) return hit('card');
    }

    // Номер страховки: австрийский SVNR по контрольной цифре; или слово «страховка» рядом с 6+ цифрами.
    var svs = t.match(/(?<!\d)\d{4}\s?\d{6}(?!\d)/g) || [];
    for (var s = 0; s < svs.length; s++) if (svnrOk(svs[s].replace(/\s/g, ''))) return hit('insurance');
    var ins = t.match(INSURANCE_WORDS);
    if (ins) {
      var near = t.slice(Math.max(0, ins.index - 40), ins.index + ins[0].length + 60);
      if (/(?:\d[\s\-/]?){6,}/.test(near)) return hit('insurance');
    }

    // Пароль: слово «пароль» и сразу после него «: что-то», «= что-то», «это что-то»;
    // или «: что-то» чуть дальше («пароль от почты: …»); или следом слово с цифрами.
    var m;
    PASSWORD_WORDS.lastIndex = 0;
    while ((m = PASSWORD_WORDS.exec(t))) {
      var after = t.slice(m.index + m[0].length, m.index + m[0].length + 60);
      if (PASSWORD_SEP.test(after)) return hit('password');
      if (/^[^.!?\n]{0,40}?(?<!\d)[:=]\s*\S{3,}/.test(after)) return hit('password'); // «10:30» не в счёт
      var first = (after.trim().split(/\s+/)[0] || '').replace(/[.,!?;)]+$/, '');
      if (first.length >= 4 && /\d/.test(first)) return hit('password');
    }
    return null;
  }

  function hit(kind) {
    return { kind: kind, message: MESSAGES[kind] };
  }

  /**
   * Единственный путь, которым текст владельца попадает в запрос к серверу.
   * Возвращает {ok:false, blocked:{kind,message}} или {ok:true, body, replaced}.
   */
/**
   * Любой текст владельца перед отправкой на сервер: чат, название события, текст задачи.
   * Запрещённое не отправляется; личные данные заменяются метками.
   */
  function prepareText(text, personal) {
    var raw = String(text || '');
    var blocked = findBlocked(raw);
    if (blocked) return { ok: false, blocked: blocked };
    var r = redact(raw, personal);
    // После замены проверяем ещё раз: метки не должны создавать ничего запрещённого.
    var again = findBlocked(r.text);
    if (again) return { ok: false, blocked: again };
    return { ok: true, text: r.text, replaced: r.replaced };
  }

  function buildChatBody(text, personal, requestId) {
    var r = prepareText(text, personal);
    if (!r.ok) return r;
    return { ok: true, body: { action: 'chat', text: r.text, requestId: requestId }, replaced: r.replaced };
  }

  return {
    LABELS: LABELS,
    redact: redact,
    restore: restore,
    findBlocked: findBlocked,
    buildChatBody: buildChatBody,
    prepareText: prepareText,
    normalizePersonal: normalizePersonal,
    luhnOk: luhnOk,
    ibanOk: ibanOk,
    svnrOk: svnrOk
  };
});
