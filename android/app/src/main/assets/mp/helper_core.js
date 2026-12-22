(function () {
  if (window.__mp) return true;
  var mp = {};

  // ---------------- 平台插件注册 ----------------
  // 每个平台脚本通过 registerPlatform 注册自己的选择器与判定，核心只保留通用兜底。
  mp.platforms = {};
  mp.registerPlatform = function (id, impl) {
    mp.platformId = id;
    mp.platformImpl = impl || {};
    mp.platforms[id] = mp.platformImpl;
  };
  mp.platform = function () {
    return mp.platformImpl || {};
  };

  mp.visible = function (e) {
    if (!e || !e.getClientRects) return false;
    var rects = e.getClientRects();
    if (!rects.length) return false;
    var style = getComputedStyle(e);
    return style.visibility !== 'hidden' && style.display !== 'none' && parseFloat(style.opacity || '1') > 0.01;
  };

  mp.all = function (root) {
    var out = [];
    var walk = function (r) {
      if (!r || !r.querySelectorAll) return;
      var list = r.querySelectorAll('*');
      for (var i = 0; i < list.length; i++) {
        var e = list[i];
        out.push(e);
        if (e.shadowRoot) walk(e.shadowRoot);
      }
    };
    walk(root || document);
    return out;
  };

  mp.norm = function (s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  };

  mp.area = function (e) {
    try {
      var r = e.getBoundingClientRect();
      return Math.max(0, r.width * r.height);
    } catch (err) {
      return 0;
    }
  };

  mp.point = function (e) {
    try {
      var r = e.getBoundingClientRect();
      return { x: r.left + r.width / 2 + (window.scrollX || 0), y: r.top + r.height / 2 + (window.scrollY || 0), vx: r.left + r.width / 2, vy: r.top + r.height / 2, w: r.width, h: r.height };
    } catch (err) {
      return { x: 0, y: 0, vx: 0, vy: 0, w: 0, h: 0 };
    }
  };

  mp.hint = function (e) {
    if (!e || !e.getAttribute) return '';
    return String(e.getAttribute('placeholder') || e.getAttribute('data-placeholder') || e.getAttribute('aria-label') || '');
  };

  mp.fileInputs = function () {
    return mp.all().filter(function (e) {
      return e.tagName === 'INPUT' && String(e.type || e.getAttribute('type') || '').toLowerCase() === 'file';
    }).map(function (e, idx) {
      return { index: idx, accept: String(e.getAttribute('accept') || ''), visible: mp.visible(e), disabled: !!e.disabled };
    });
  };

  mp.clickFileInput = function (kind) {
    var inputs = mp.all().filter(function (e) {
      return e.tagName === 'INPUT' && String(e.type || e.getAttribute('type') || '').toLowerCase() === 'file';
    });
    var candidates = [];
    for (var i = 0; i < inputs.length; i++) {
      var e = inputs[i];
      var accept = String(e.getAttribute('accept') || '');
      var isVideo = /video/i.test(accept);
      var isImage = /image/i.test(accept);
      var score = 0;
      if (kind === 'image') {
        if (isVideo) continue;
        if (isImage) score -= 50;
      } else {
        if (isImage && !isVideo) continue;
        if (isVideo) score -= 50;
      }
      var stale = false;
      var p = e;
      for (var d = 0; d < 8 && p; d++, p = p.parentElement) {
        var marker = String(p.className || '') + ' ' + String(p.id || '') + ' ' + (p.getAttribute ? String(p.getAttribute('data-testid') || '') : '');
        if (/draft|history|old|stale|草稿|历史|旧稿|已上传/i.test(marker)) { stale = true; break; }
      }
      if (stale) score += 1000;
      if (mp.visible(e)) score -= 10; else score += 20;
      if (/upload|video|image|cover|封面|上传/i.test(String(e.className || ''))) score -= 5;
      candidates.push({ el: e, score: score, idx: i, accept: accept });
    }
    candidates.sort(function (a, b) { return a.score - b.score || b.idx - a.idx; });
    for (var j = 0; j < candidates.length; j++) {
      var target = candidates[j].el;
      try {
        if (target.scrollIntoView) target.scrollIntoView({ block: 'center' });
        target.click();
        return { clicked: true, accept: candidates[j].accept, total: inputs.length };
      } catch (err) {}
    }
    return { clicked: false, total: inputs.length };
  };

  mp.findByText = function (texts, opts) {
    opts = opts || {};
    var exact = !!opts.exact;
    var preferBottom = opts.preferBottom !== false;
    var excludeChrome = !!opts.excludeChrome;
    var scope = opts.within ? document.querySelector(opts.within) : null;
    var list = opts.selector ? document.querySelectorAll(opts.selector) : mp.all(scope || document);
    var targets = [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (!mp.visible(e)) continue;
      if (!e.matches || !e.matches('button,[role=button],a,span,div,label,li,p,strong,em,b')) continue;
      var t = mp.norm(e.innerText || e.textContent || '');
      if (!t || t.length > 60) continue;
      var matchOrder = -1;
      for (var k = 0; k < texts.length; k++) {
        var want = mp.norm(texts[k]);
        if (exact ? (t === want) : (t === want || t.indexOf(want) >= 0)) { matchOrder = k; break; }
      }
      if (matchOrder < 0) continue;
      if (excludeChrome) {
        var bad = false;
        var p = e;
        for (var d = 0; d < 5 && p; d++, p = p.parentElement) {
          var cls = String(p.className || '');
          if (/custom-switch|d-switch|ant-radio-wrapper|(^|[-_\s])(switch|radio|checkbox)([-_\s]|$)/i.test(cls)) { bad = true; break; }
          if (p.getAttribute && /^(switch|radio|checkbox)$/i.test(String(p.getAttribute('role') || ''))) { bad = true; break; }
          if (p.tagName === 'LABEL' && e.tagName !== 'BUTTON') { bad = true; break; }
        }
        if (bad) continue;
      }
      var pt = mp.point(e);
      targets.push({ el: e, t: t, order: matchOrder, area: mp.area(e), y: pt.vy, x: pt.vx, tag: e.tagName });
    }
    if (!targets.length) return null;
    targets.sort(function (a, b) {
      if (!exact && a.order !== b.order) return a.order - b.order;
      if (exact && a.t.length !== b.t.length) return a.t.length - b.t.length;
      if (preferBottom) return (b.y - a.y) || (a.area - b.area);
      return (a.y - b.y) || (a.area - b.area);
    });
    return targets[0];
  };

  mp.clickText = function (texts, opts) {
    var found = mp.findByText(texts, opts || {});
    if (!found) return { clicked: false };
    var el = found.el;
    try { if (el.scrollIntoView) el.scrollIntoView({ block: 'center' }); } catch (err) {}
    var pt = mp.point(el);
    try { el.click(); } catch (err) { return { clicked: false, error: String(err) }; }
    return { clicked: true, text: found.t, x: Math.round(pt.vx), y: Math.round(pt.vy), tag: found.tag };
  };

  mp.clickInDialog = function (texts, exact) {
    var dialogSel = '[role=dialog],[aria-modal=true],[class*=modal],[class*=Modal],[class*=dialog],[class*=Dialog],[class*=drawer],[class*=Drawer]';
    var dialogs = mp.all().filter(function (e) {
      return mp.visible(e) && e.matches && e.matches(dialogSel) && mp.area(e) > 2000;
    });
    if (!dialogs.length) return { clicked: false, noDialog: true };
    for (var d = dialogs.length - 1; d >= 0; d--) {
      var root = dialogs[d];
      var nodes = mp.all(root).filter(function (e) {
        if (!mp.visible(e) || !e.matches) return false;
        if (!e.matches('button,[role=button],a,span,div')) return false;
        if (e.disabled || e.getAttribute('aria-disabled') === 'true') return false;
        return true;
      });
      var best = null;
      for (var i = 0; i < nodes.length; i++) {
        var e = nodes[i];
        var t = mp.norm(e.innerText || e.textContent || '');
        if (!t || t.length > 20) continue;
        var order = -1;
        for (var k = 0; k < texts.length; k++) {
          var want = mp.norm(texts[k]);
          if (exact ? (t === want) : (t === want || t.indexOf(want) >= 0)) { order = k; break; }
        }
        if (order < 0) continue;
        var area = mp.area(e);
        if (!best || order < best.order || (order === best.order && area < best.area)) {
          best = { el: e, t: t, order: order, area: area };
        }
      }
      if (best) {
        try { best.el.scrollIntoView({ block: 'center' }); } catch (err) {}
        try { best.el.click(); } catch (err) { return { clicked: false, error: String(err) }; }
        return { clicked: true, text: best.t, dialogCount: dialogs.length };
      }
    }
    return { clicked: false, dialogCount: dialogs.length };
  };

  mp.setNative = function (el, value) {
    if (!el) return false;
    try { if (el.scrollIntoView) el.scrollIntoView({ block: 'center' }); } catch (err) {}
    try { el.focus(); } catch (err) {}
    var isEditable = !!(el.isContentEditable || (el.getAttribute && el.getAttribute('contenteditable') !== null));
    if (isEditable) {
      try {
        var range = document.createRange();
        range.selectNodeContents(el);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (err) {}
      try { document.execCommand('insertText', false, String(value)); } catch (err) {}
      if (mp.norm(el.textContent || '') !== mp.norm(value)) {
        try { el.textContent = String(value); } catch (err) {}
      }
      try {
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: String(value) }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      } catch (err) {}
      try { el.blur(); } catch (err) {}
      return true;
    }
    var setter = null;
    var proto = el;
    while (proto && !setter) {
      try {
        var desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) setter = desc.set;
      } catch (err) {}
      proto = Object.getPrototypeOf(proto);
    }
    try { if (setter) setter.call(el, String(value)); else el.value = String(value); }
    catch (err) { try { el.value = String(value); } catch (err2) {} }
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: String(value) }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (err) {}
    try {
      el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Tab', code: 'Tab' }));
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Tab', code: 'Tab' }));
    } catch (err) {}
    try { el.blur(); el.dispatchEvent(new Event('blur', { bubbles: true })); } catch (err) {}
    return true;
  };

  mp.fillContent = function (data) {
    var fields = mp.all().filter(function (e) {
      if (!mp.visible(e) || !e.matches) return false;
      if (!e.matches('input,textarea,[contenteditable]')) return false;
      var type = String(e.type || '').toLowerCase();
      return !/file|hidden|checkbox|radio|submit|button|password/.test(type);
    });
    var hint = mp.hint;
    var searchLike = function (e) { return /搜索|search|查找/i.test(hint(e)); };

    var titleCandidates = fields.filter(function (e) {
      return !searchLike(e) && e.tagName === 'INPUT';
    }).map(function (e, idx) {
      var h = hint(e);
      var score = 0;
      if (/标题|作品名称|视频名称|稿件标题|0[～~\-－]30|0-30/.test(h)) score -= 100;
      if (/短标题/.test(h)) score += 20;
      if (/搜索|search|标签|话题|验证码|手机|邮箱|密码|链接|合集|活动|位置/.test(h)) score += 200;
      if (e.readOnly || e.disabled) score += 300;
      if (mp.area(e) < 400) score += 30;
      return { el: e, score: score, idx: idx, area: mp.area(e) };
    }).filter(function (c) { return c.score < 250; }).sort(function (a, b) {
      return a.score - b.score || b.area - a.area || a.idx - b.idx;
    });
    var titleEl = titleCandidates.length ? titleCandidates[0].el : null;

    var descCandidates = fields.filter(function (e) {
      return e !== titleEl && !searchLike(e);
    }).map(function (e, idx) {
      var h = hint(e);
      var score = 0;
      var isCE = !!(e.isContentEditable || (e.getAttribute && e.getAttribute('contenteditable') !== null));
      if (e.tagName === 'TEXTAREA') score -= 40;
      if (isCE) score -= 20;
      if (/简介|描述|正文|内容|说点什么|添加描述|更全面|相关信息|视频简介|作品描述|视频描述|添加正文/.test(h)) score -= 100;
      if (/标题|名称/.test(h) && !/描述|简介|内容/.test(h)) score += 150;
      if (/评论|搜索|search|链接|标签|话题|位置|合集|活动/.test(h)) score += 150;
      if (e.readOnly || e.disabled) score += 300;
      if (mp.area(e) < 300) score += 60;
      score -= Math.min(mp.area(e) / 50000, 10);
      return { el: e, score: score, idx: idx, area: mp.area(e) };
    }).filter(function (c) { return c.score < 250; }).sort(function (a, b) {
      return a.score - b.score || b.area - a.area || a.idx - b.idx;
    });
    var descEl = descCandidates.length ? descCandidates[0].el : null;

    var tagField = null;
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f === titleEl || f === descEl) continue;
      if (/话题|标签/.test(hint(f))) { tagField = f; break; }
    }

    var descText = String(data.description || '');
    var tagsText = (data.tags || []).map(function (t) { return '#' + t; }).join(' ');
    if (!tagField && tagsText) descText = descText ? (descText + '\n' + tagsText) : tagsText;

    var titleSet = titleEl ? mp.setNative(titleEl, String(data.title || '')) : false;
    var descSet = descEl ? mp.setNative(descEl, descText) : false;
    var tagSet = false;
    if (tagField && tagsText) tagSet = mp.setNative(tagField, tagsText);

    return {
      titleSet: titleSet,
      descriptionSet: descSet,
      tagSet: tagSet,
      titleValue: titleEl ? String(titleEl.value || titleEl.textContent || '') : '',
      descValue: descEl ? String(descEl.value || descEl.textContent || '').slice(0, 160) : '',
      titleHint: titleEl ? hint(titleEl) : '',
      descHint: descEl ? hint(descEl) : '',
      fieldCount: fields.length,
      url: location.href
    };
  };

  mp.pageInfo = function () {
    var bodyText = '';
    try { bodyText = document.body ? (document.body.innerText || '') : ''; } catch (err) {}
    var selectors = ['[class*=user-name]', '[class*=username]', '[class*=nickname]', '[class*=account-name]', '[class*=userName]', '[class*=nickName]'];
    var name = '';
    for (var i = 0; i < selectors.length && !name; i++) {
      var nodes = document.querySelectorAll(selectors[i]);
      for (var j = 0; j < nodes.length; j++) {
        if (mp.visible(nodes[j])) {
          var v = mp.norm(nodes[j].textContent || '');
          if (v.length > 1 && v.length < 40) { name = v; break; }
        }
      }
    }
    var pl = mp.platform();
    if (pl && pl.accountName) {
      try {
        var hookedName = pl.accountName();
        if (typeof hookedName === 'string' && hookedName) name = hookedName;
      } catch (err) {}
    }
    var loginRoots = document.querySelectorAll('main#login-form,.login-box-container,[class*=login-box],[class*=login-container],[class*=qrcode],[class*=qr-code]');
    var visibleLogin = false;
    for (var a = 0; a < loginRoots.length; a++) {
      if (mp.visible(loginRoots[a])) { visibleLogin = true; break; }
    }
    if (!visibleLogin) {
      var imgs = document.querySelectorAll('img[alt*=qrcode i],img[src*=qrcode i]');
      for (var b = 0; b < imgs.length; b++) {
        if (mp.visible(imgs[b])) { visibleLogin = true; break; }
      }
    }
    var loginText = /扫码登录|手机号登录|验证码登录|密码登录|短信登录|QQ登录|微信登录|APP扫一扫登录|立即登录|请先登录|重新登录|登录视频号助手/.test(bodyText);
    return {
      url: location.href,
      host: location.hostname,
      path: location.pathname,
      title: document.title,
      name: name,
      visibleLogin: visibleLogin,
      loginText: loginText,
      text: bodyText.length > 12000 ? bodyText.slice(0, 6000) + '\n' + bodyText.slice(-6000) : bodyText,
      readyState: document.readyState
    };
  };

  mp.editorReady = function () {
    var fields = mp.all().filter(function (e) {
      return mp.visible(e) && e.matches && e.matches('input,textarea,[contenteditable=true]');
    });
    var text = (document.body && document.body.innerText) || '';
    var url = location.href;
    var title = false;
    for (var i = 0; i < fields.length; i++) {
      if (/标题|作品名称|视频名称|稿件标题/.test(mp.hint(fields[i]))) { title = true; break; }
    }
    var hasEditable = fields.some(function (e) { return e.isContentEditable || e.tagName === 'TEXTAREA'; });
    var pl = mp.platform();
    if (pl && pl.editorReady) {
      try {
        return !!pl.editorReady({ fields: fields, text: text, url: url, title: title, hasEditable: hasEditable });
      } catch (err) {}
    }
    return fields.length > 0 && title && /发布|描述|内容/.test(text);
  };

  mp.uploadStatus = function () {
    var text = (document.body && document.body.innerText) || '';
    var uploading = /上传中|正在上传|转码中|剩余时间|当前速度|上传进度|文件上传中|上传过程中|文件解析中|正在解析|解析中/.test(text);
    var failed = /上传失败|上传出错|视频格式不支持|文件损坏|转码失败|无视频流信息/.test(text);
    var uploadDone = /上传完成|上传成功|视频已上传|转码完成|视频预览|更换视频|重新上传|移除视频|秒传/.test(text);
    return {
      uploading: uploading,
      failed: failed,
      uploadDone: uploadDone,
      errorMatch: failed ? (text.match(/[^\n]{0,40}(上传失败|上传出错|视频格式不支持|文件损坏|转码失败|无视频流信息)[^\n]{0,60}/) || ['上传失败'])[0] : '',
      tail: text.slice(-2000)
    };
  };

  mp.findPublish = function (scheduled) {
    var texts = scheduled
      ? ['定时发布', '预约发布', '立即发布', '发布', '确认发布', '提交发布', '立即投稿', '投稿', '发表']
      : ['立即发布', '发布', '确认发布', '提交发布', '立即投稿', '投稿', '发表'];
    var nodes = mp.all().filter(function (e) {
      if (!mp.visible(e) || !e.matches) return false;
      if (!e.matches('button,[role=button],a,span,div')) return false;
      var t = mp.norm(e.innerText || e.textContent || '');
      if (texts.indexOf(t) < 0) return false;
      if (e.disabled || e.getAttribute('aria-disabled') === 'true') return false;
      var p = e;
      for (var d = 0; d < 5 && p; d++, p = p.parentElement) {
        var cls = String(p.className || '');
        if (/custom-switch|d-switch|ant-radio-wrapper|(^|[-_\s])(switch|radio)([-_\s]|$)|post-time-wrapper|time-container|schedule-row|publish-time/i.test(cls)) return false;
        if (p.getAttribute && /^(switch|radio)$/i.test(String(p.getAttribute('role') || ''))) return false;
        if (p.tagName === 'LABEL') return false;
      }
      return true;
    }).map(function (e) {
      var t = mp.norm(e.innerText || e.textContent || '');
      var pt = mp.point(e);
      return { el: e, text: t, order: texts.indexOf(t), y: pt.vy, x: pt.vx, area: mp.area(e), tag: e.tagName };
    });
    if (!nodes.length) return null;
    nodes.sort(function (a, b) {
      return a.order - b.order || (b.y - a.y) || (a.area - b.area);
    });
    return nodes[0];
  };

  mp.publishButtonInfo = function (scheduled) {
    var found = mp.findPublish(scheduled);
    if (!found) return { found: false };
    return { found: true, text: found.text, x: Math.round(found.x), y: Math.round(found.y), tag: found.tag };
  };

  mp.clickPublish = function (scheduled) {
    var found = mp.findPublish(scheduled);
    if (!found) return { clicked: false };
    try { found.el.scrollIntoView({ block: 'center' }); } catch (err) {}
    var pt = mp.point(found.el);
    try { found.el.click(); } catch (err) { return { clicked: false, error: String(err) }; }
    return { clicked: true, text: found.text, x: Math.round(pt.vx), y: Math.round(pt.vy), tag: found.tag };
  };

  mp.submitState = function () {
    var text = (document.body && document.body.innerText) || '';
    var url = location.href;
    var successText = /发布成功|发表成功|投稿成功|提交成功|定时发布成功|预约发布成功|作品已提交|稿件已提交|已设定定时|发布完成|已提交审核|发布任务已提交/.test(text);
    var busy = /提交中|发布中|请稍候/.test(text);
    var successUrl = false;
    var pl = mp.platform();
    if (pl && pl.isSuccessUrl) {
      try { successUrl = !!pl.isSuccessUrl(url); } catch (err) { successUrl = false; }
    }
    var login = /扫码登录|手机号登录|验证码登录|APP扫一扫登录/.test(text) || /\/(login|passport|signin|auth)(\/|$)/i.test(location.pathname);
    return { url: url, successText: successText, successUrl: successUrl, busy: busy, login: login, errors: mp.visibleErrors() };
  };

  mp.visibleErrors = function () {
    var out = [];
    var nodes = document.querySelectorAll('[role=alert],[class*=error],[class*=Error],[class*=toast],[class*=message],[class*=notice],[class*=warning],[class*=tip]');
    for (var i = 0; i < nodes.length && out.length < 8; i++) {
      var e = nodes[i];
      if (!mp.visible(e)) continue;
      var t = mp.norm(e.innerText || e.textContent || '');
      if (t.length >= 2 && t.length <= 100 && out.indexOf(t) < 0) out.push(t);
    }
    return out;
  };

  mp.clickOriginal = function () {
    var pattern = /声明原创|原创声明/;
    var candidates = [];
    var list = mp.all();
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (!mp.visible(e) || !e.matches) continue;
      if (!e.matches('label,button,[role=switch],[role=checkbox],input[type=checkbox],span,div')) continue;
      var t = mp.norm(e.innerText || e.textContent || '');
      if (!pattern.test(t) || t.length > 16) continue;
      var nested = false;
      if (e.querySelectorAll) {
        var inner = e.querySelectorAll('label,button,[role=switch],input');
        for (var j = 0; j < inner.length; j++) {
          if (pattern.test(mp.norm(inner[j].innerText || inner[j].textContent || ''))) { nested = true; break; }
        }
      }
      if (nested) continue;
      candidates.push(e);
    }
    if (!candidates.length) return { found: false, checked: false };
    candidates.sort(function (a, b) { return mp.area(a) - mp.area(b); });
    var el = candidates[0];
    var label = el.closest ? (el.closest('label') || el) : el;
    var cb = (el.querySelector && el.querySelector('input[type=checkbox],[role=switch]')) ||
      (label.querySelector && label.querySelector('input[type=checkbox]')) ||
      (el.parentElement && el.parentElement.querySelector('input[type=checkbox]'));
    var isChecked = function () {
      if (cb) return !!(cb.checked || cb.getAttribute('aria-checked') === 'true');
      var scope = el.parentElement || label;
      var sw = scope && scope.querySelector ? scope.querySelector('[class*=checked],[class*=active],[aria-checked=true]') : null;
      return !!(sw && /checked|active|on/i.test(String(sw.className || '')) || (sw && sw.getAttribute && sw.getAttribute('aria-checked') === 'true'));
    };
    var before = isChecked();
    if (!before) {
      try { (el.querySelector && el.querySelector('input[type=checkbox]')) ? cb.click() : label.click(); } catch (err) {}
    }
    return { found: true, checked: isChecked(), wasChecked: before, text: mp.norm(el.textContent || '') };
  };

  // 声明原创统一入口：平台可通过 prepareOriginal 钩子做请求补丁（如小红书），再执行通用勾选
  mp.applyOriginal = function () {
    var pl = mp.platform();
    var hasPatch = !!(pl && pl.prepareOriginal);
    var patched = false;
    if (hasPatch) {
      try { patched = !!pl.prepareOriginal(); } catch (err) { patched = false; }
    }
    var r = mp.clickOriginal();
    return {
      hasPatch: hasPatch,
      patched: patched,
      found: !!(r && r.found),
      checked: !!(r && r.checked),
      wasChecked: !!(r && r.wasChecked),
      text: (r && r.text) || ''
    };
  };

  // 设置定时前的平台前置检查（如头条提示视频不支持定时）
  mp.preSchedule = function () {
    var pl = mp.platform();
    if (pl && pl.preSchedule) {
      try { return pl.preSchedule() || { block: '' }; } catch (err) {}
    }
    return { block: '' };
  };

  mp.toggleSchedule = function () {
    var pl = mp.platform();
    if (pl && pl.toggleSchedule) {
      try { return pl.toggleSchedule() || { found: false, on: false }; } catch (err) {}
    }
    return { found: false, on: false };
  };

  mp.scheduleInput = function () {
    var pl = mp.platform();
    if (pl && pl.scheduleInput) {
      try { return pl.scheduleInput() || null; } catch (err) { return null; }
    }
    return null;
  };

  mp.readSchedule = function () {
    var el = mp.scheduleInput();
    var st = { found: false, on: false };
    var pl = mp.platform();
    if (pl && pl.scheduleState) {
      try {
        var r = pl.scheduleState();
        if (r) st = { found: !!r.found, on: !!r.on };
      } catch (err) {}
    }
    return { found: st.found, on: st.on, value: el ? String(el.value || '') : '', hasInput: !!el };
  };

  mp.writeScheduleInput = function (text) {
    var el = mp.scheduleInput();
    if (!el) return { ok: false, value: '', reason: 'input_missing' };
    var wasReadonly = el.hasAttribute('readonly');
    try { el.click(); } catch (err) {}
    try { el.focus(); } catch (err) {}
    if (wasReadonly) { try { el.removeAttribute('readonly'); } catch (err) {} }
    mp.setNative(el, text);
    try {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
    } catch (err) {}
    return { ok: String(el.value || '') === text, value: String(el.value || ''), wasReadonly: wasReadonly };
  };

  mp.bodyContainsText = function (needle) {
    var body = '';
    try { body = document.body ? (document.body.innerText || document.body.textContent || '') : ''; } catch (err) {}
    body = body.replace(/\s+/g, '');
    return body.indexOf(String(needle || '').replace(/\s+/g, '')) >= 0;
  };

  mp.trySearchTitle = function (title) {
    var inputs = mp.all().filter(function (e) {
      return e.tagName === 'INPUT' && mp.visible(e) && /搜索|search|查找/i.test((e.getAttribute('placeholder') || '') + ' ' + (e.getAttribute('type') || ''));
    });
    if (!inputs.length) return false;
    mp.setNative(inputs[0], title);
    var btn = mp.findByText(['搜索', '查询'], { exact: true, preferBottom: false });
    if (btn) { try { btn.el.click(); } catch (err) {} }
    return true;
  };

  mp.hasAnyText = function (words) {
    var body = '';
    try { body = document.body ? (document.body.innerText || '') : ''; } catch (err) {}
    for (var i = 0; i < words.length; i++) {
      if (body.indexOf(words[i]) >= 0) return words[i];
    }
    return '';
  };

  mp.scrollBottom = function () {
    try { window.scrollTo(0, document.documentElement.scrollHeight); } catch (err) {}
    return true;
  };

  // ---------------- JSON 配置插件通用能力 ----------------
  mp.queryAll = function (root, selector) {
    var out = [];
    var walk = function (r) {
      if (!r || !r.querySelectorAll) return;
      try {
        var matched = r.querySelectorAll(selector);
        for (var i = 0; i < matched.length; i++) out.push(matched[i]);
      } catch (err) {}
      var list;
      try { list = r.querySelectorAll('*'); } catch (err2) { return; }
      for (var j = 0; j < list.length; j++) {
        var el = list[j];
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(root || document);
    return out;
  };

  mp.recipeEnabled = function (e) {
    if (!e) return false;
    if (e.disabled) return false;
    if (e.getAttribute && e.getAttribute('aria-disabled') === 'true') return false;
    try { if (getComputedStyle(e).pointerEvents === 'none') return false; } catch (err) {}
    return true;
  };

  mp.loginProbe = function (cfg) {
    cfg = cfg || {};
    try {
      var bodyText = '';
      try { bodyText = document.body ? (document.body.innerText || '') : ''; } catch (err) {}
      var slice = bodyText.slice(0, 12000);
      var anyVisible = function (selectors) {
        if (!selectors || !selectors.length) return false;
        for (var i = 0; i < selectors.length; i++) {
          var nodes = mp.queryAll(document, selectors[i]);
          for (var j = 0; j < nodes.length; j++) {
            if (mp.visible(nodes[j])) return true;
          }
        }
        return false;
      };
      var loginEl = anyVisible(cfg.loginSelectors || []);
      var loggedInEl = anyVisible(cfg.loggedInSelectors || []);
      var patterns = cfg.loginTextPatterns || [];
      var loginText = false;
      for (var p = 0; p < patterns.length; p++) {
        var pattern = String(patterns[p] || '');
        if (!pattern) continue;
        try {
          if (new RegExp(pattern, 'i').test(slice)) { loginText = true; break; }
        } catch (err) {
          if (slice.indexOf(pattern) >= 0) { loginText = true; break; }
        }
      }
      var name = '';
      var nameSelectors = cfg.nameSelectors || [];
      for (var s = 0; s < nameSelectors.length && !name; s++) {
        var nodes = mp.queryAll(document, nameSelectors[s]);
        for (var k = 0; k < nodes.length; k++) {
          if (!mp.visible(nodes[k])) continue;
          var value = String(nodes[k].textContent || '').trim();
          if (value.length >= 2 && value.length < 40) { name = value; break; }
        }
      }
      return {
        loginEl: loginEl,
        loggedInEl: loggedInEl,
        loginText: loginText,
        name: name,
        text: slice,
        url: location.href,
        host: location.hostname,
        path: location.pathname,
        title: document.title
      };
    } catch (err) {
      return { loginEl: false, loggedInEl: false, loginText: false, name: '', text: '', url: '', host: '', path: '', title: '' };
    }
  };

  mp.recipeFindState = function (cfg) {
    cfg = cfg || {};
    if (cfg.selector) {
      var matched = mp.queryAll(document, cfg.selector);
      for (var i = 0; i < matched.length; i++) {
        if (mp.visible(matched[i])) return { found: true, by: 'selector' };
      }
    }
    if (cfg.text) {
      var target = mp.norm(cfg.text);
      if (target) {
        var nodes = mp.all();
        for (var j = 0; j < nodes.length; j++) {
          var e = nodes[j];
          if (e === document.body || e === document.documentElement || !mp.visible(e)) continue;
          var value = mp.norm(e.innerText || e.textContent || '');
          if (cfg.exact ? value === target : value.indexOf(target) >= 0) return { found: true, by: 'text' };
        }
      }
    }
    return { found: false };
  };

  mp.recipeFill = function (cfg) {
    cfg = cfg || {};
    var isField = function (e) {
      if (!e || !e.tagName) return false;
      if (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') return true;
      return !!(e.isContentEditable || (e.getAttribute && e.getAttribute('contenteditable') !== null));
    };
    var matchTarget = function (e, target) {
      if (!target) return true;
      if (target === 'input') return e.tagName === 'INPUT';
      if (target === 'textarea') return e.tagName === 'TEXTAREA';
      if (target === 'contenteditable') {
        return !!(e.isContentEditable || (e.getAttribute && (e.getAttribute('contenteditable') === 'true' || e.getAttribute('contenteditable') === '')));
      }
      return true;
    };
    var visibleField = function (e) {
      if (!isField(e) || !mp.visible(e) || !matchTarget(e, cfg.target || '')) return false;
      if (e.tagName === 'INPUT' && /file|hidden|checkbox|radio|submit|button/i.test(String(e.type || ''))) return false;
      return true;
    };
    var el = null;
    if (cfg.selector) {
      var bySelector = mp.queryAll(document, cfg.selector);
      for (var i = 0; i < bySelector.length; i++) {
        if (visibleField(bySelector[i])) { el = bySelector[i]; break; }
      }
    } else if (cfg.placeholder) {
      var re = null;
      try { re = new RegExp(cfg.placeholder, 'i'); } catch (err) { re = null; }
      var fields = mp.all();
      for (var j = 0; j < fields.length; j++) {
        if (!visibleField(fields[j])) continue;
        var hint = mp.hint(fields[j]);
        if (re ? re.test(hint) : hint.indexOf(cfg.placeholder) >= 0) { el = fields[j]; break; }
      }
    } else if (cfg.label) {
      var label = mp.norm(cfg.label);
      var candidates = mp.all().filter(function (e) {
        return e.tagName !== 'BODY' && e.tagName !== 'HTML' && mp.visible(e) &&
          mp.norm(e.innerText || e.textContent || '').indexOf(label) >= 0;
      });
      candidates.sort(function (a, b) { return mp.area(a) - mp.area(b); });
      var anchor = candidates.length ? candidates[0] : null;
      if (anchor) {
        var scope = anchor;
        for (var depth = 0; depth < 5 && scope && !el; depth++, scope = scope.parentElement) {
          var inner = mp.all(scope);
          for (var k = 0; k < inner.length; k++) {
            if (visibleField(inner[k])) { el = inner[k]; break; }
          }
        }
        if (!el) {
          var prev = anchor.previousElementSibling;
          while (prev && !el) {
            var prevNodes = mp.all(prev);
            for (var q = 0; q < prevNodes.length; q++) {
              if (visibleField(prevNodes[q])) { el = prevNodes[q]; break; }
            }
            prev = prev.previousElementSibling;
          }
        }
      }
    }
    if (!el) return { found: false };
    var value = String(cfg.value === undefined || cfg.value === null ? '' : cfg.value);
    mp.setNative(el, value);
    try { el.blur(); } catch (err) {}
    var isTextControl = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    var actual = isTextControl ? String(el.value || '') : String(el.innerText || el.textContent || '');
    return { found: true, actual: actual, tag: el.tagName || '' };
  };

  mp.recipeClick = function (cfg) {
    cfg = cfg || {};
    var root = document;
    if (cfg.within) {
      var scopes = mp.queryAll(document, cfg.within);
      var scope = null;
      for (var s = 0; s < scopes.length; s++) {
        if (mp.visible(scopes[s])) { scope = scopes[s]; break; }
      }
      if (!scope) return { clicked: false };
      root = scope;
    }
    var labelOf = function (el) {
      return String(el.innerText || el.textContent || '').trim().slice(0, 40);
    };
    var clickEl = function (el) {
      try { if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (err) {}
      try {
        el.click();
        return { clicked: true, label: labelOf(el) };
      } catch (err) {
        return { clicked: false, error: String(err && err.message || err) };
      }
    };
    if (cfg.selector) {
      var els = mp.queryAll(root, cfg.selector).filter(function (e) {
        return mp.visible(e) && mp.recipeEnabled(e);
      });
      if (!els.length) return { clicked: false };
      els.sort(function (a, b) { return mp.area(a) - mp.area(b); });
      return clickEl(els[0]);
    }
    if (cfg.text) {
      var target = mp.norm(cfg.text);
      if (!target) return { clicked: false };
      var textOf = function (e) { return mp.norm(e.innerText || e.textContent || ''); };
      var nodes = mp.all(root).filter(function (e) {
        if (e === document.body || e === document.documentElement) return false;
        var tag = String(e.tagName || '').toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'HTML' || tag === 'BODY') return false;
        if (!mp.visible(e) || !mp.recipeEnabled(e)) return false;
        if (e.children && e.children.length > 6 && textOf(e).length > target.length * 4) return false;
        return true;
      });
      var exactList = nodes.filter(function (e) { return textOf(e) === target; });
      var containsList = nodes.filter(function (e) { return textOf(e).indexOf(target) >= 0; });
      var score = function (e) {
        var tag = String(e.tagName || '').toLowerCase();
        var role = String((e.getAttribute && e.getAttribute('role')) || '').toLowerCase();
        var value = 0;
        if (tag === 'button' || tag === 'a' || tag === 'label' || role === 'button') value -= 1000;
        if (!e.children || e.children.length === 0) value -= 100;
        value += mp.area(e);
        return value;
      };
      var prefer = function (list) {
        if (!list.length) return null;
        var sorted = list.slice().sort(function (a, b) { return score(a) - score(b); });
        return sorted[0];
      };
      var chosen = prefer(exactList) || (cfg.exact ? null : prefer(containsList));
      if (!chosen) return { clicked: false };
      return clickEl(chosen);
    }
    return { clicked: false };
  };

  mp.recipeCheck = function (cfg) {
    cfg = cfg || {};
    var clickEl = function (e) {
      try { if (e.scrollIntoView) e.scrollIntoView({ block: 'center' }); } catch (err) {}
      try { e.click(); return true; } catch (err) { return false; }
    };
    if (cfg.selector) {
      var nodes = mp.queryAll(document, cfg.selector);
      var el = null;
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (n.tagName === 'INPUT' || mp.visible(n)) { el = n; break; }
      }
      if (!el) return { checked: false };
      if (el.tagName === 'INPUT' && String(el.type || '').toLowerCase() === 'checkbox') {
        if (el.checked) return { checked: true };
        return { checked: clickEl(el) };
      }
      return { checked: clickEl(el) };
    }
    if (cfg.text) {
      var target = mp.norm(cfg.text);
      if (!target) return { checked: false };
      var boxes = mp.all().filter(function (e) {
        return e.tagName === 'INPUT' && String(e.type || '').toLowerCase() === 'checkbox';
      });
      for (var j = 0; j < boxes.length; j++) {
        var box = boxes[j];
        var label = box.closest ? box.closest('label') : null;
        var wrap = label || box.parentElement;
        var text = wrap ? mp.norm(wrap.innerText || wrap.textContent || '') : '';
        if (text.indexOf(target) >= 0) {
          if (box.checked) return { checked: true };
          return { checked: clickEl(box) };
        }
      }
      var cands = mp.all().filter(function (e) {
        if (e.tagName === 'SCRIPT' || e.tagName === 'STYLE') return false;
        return mp.visible(e) && mp.norm(e.innerText || e.textContent || '').indexOf(target) >= 0 &&
          (!e.children || e.children.length <= 2);
      });
      cands.sort(function (a, b) { return mp.area(a) - mp.area(b); });
      for (var k = 0; k < cands.length; k++) {
        var targetNode = (cands[k].closest && cands[k].closest('label')) || cands[k];
        if (clickEl(targetNode)) return { checked: true };
      }
    }
    return { checked: false };
  };

  mp.recipeUploadClick = function (cfg) {
    cfg = cfg || {};
    var isFileInput = function (e) {
      return !!(e && e.tagName === 'INPUT' && String(e.type || (e.getAttribute && e.getAttribute('type')) || '').toLowerCase() === 'file');
    };
    var pool = mp.all().filter(isFileInput);
    if (cfg.selector) {
      var matched = [];
      try { matched = mp.queryAll(document, cfg.selector); } catch (err) { matched = []; }
      var hit = pool.filter(function (input) {
        return matched.some(function (node) {
          return node === input ||
            (node.contains && node.contains(input)) ||
            (node.parentElement && node.parentElement.contains(input) && String(input.type || '').toLowerCase() === 'file');
        });
      });
      if (hit.length) pool = hit;
      else if (matched.some(isFileInput)) pool = matched.filter(isFileInput);
    }
    if (cfg.nearText) {
      var target = mp.norm(cfg.nearText);
      var anchors = mp.all().filter(function (e) {
        return e.tagName !== 'BODY' && e.tagName !== 'HTML' && mp.visible(e) &&
          mp.norm(e.innerText || e.textContent || '').indexOf(target) >= 0;
      });
      anchors.sort(function (a, b) { return mp.area(a) - mp.area(b); });
      var near = [];
      var top = anchors.slice(0, 6);
      for (var a = 0; a < top.length && !near.length; a++) {
        var scope = top[a];
        for (var depth = 0; depth < 5 && scope && !near.length; depth++, scope = scope.parentElement) {
          near = mp.all(scope).filter(isFileInput);
        }
      }
      if (!near.length) return { clicked: false };
      pool = near;
    }
    if (cfg.accept === 'image') {
      var imagePool = pool.filter(function (e) {
        var accept = String(e.getAttribute('accept') || '');
        return /image/i.test(accept) || /jpg|jpeg|png|webp/i.test(accept);
      });
      if (imagePool.length) pool = imagePool;
    } else if (cfg.accept === 'video') {
      var videoPool = pool.filter(function (e) {
        var accept = String(e.getAttribute('accept') || '');
        return /video/i.test(accept) || !/image/i.test(accept);
      });
      if (videoPool.length) pool = videoPool;
    }
    if (!pool.length) return { clicked: false };
    var targetEl = pool[0];
    try { if (targetEl.scrollIntoView) targetEl.scrollIntoView({ block: 'center' }); } catch (err) {}
    try {
      targetEl.click();
      return { clicked: true, accept: String(targetEl.getAttribute('accept') || '') };
    } catch (err) {
      return { clicked: false, error: String(err && err.message || err) };
    }
  };

  mp.recipeHasText = function (text) {
    var body = '';
    try { body = document.body ? (document.body.innerText || '') : ''; } catch (err) {}
    return { found: body.indexOf(String(text === undefined || text === null ? '' : text)) >= 0 };
  };

  mp.recipeReadBody = function () {
    var body = '';
    try { body = document.body ? (document.body.innerText || '') : ''; } catch (err) {}
    return { text: body, url: location.href };
  };

  window.__mp = mp;
  return true;
})();
