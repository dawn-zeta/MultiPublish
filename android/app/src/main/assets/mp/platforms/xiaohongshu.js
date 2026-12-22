(function () {
  var mp = window.__mp;
  if (!mp || !mp.registerPlatform) return;
  mp.registerPlatform('xiaohongshu', {
    editorReady: function (ctx) {
      return /publish/.test(ctx.url) && ctx.fields.length > 0 && (!!document.querySelector('input[placeholder*=标题],input[placeholder*=填写标题],input.upload-input') || ctx.title);
    },
    isSuccessUrl: function (url) {
      return /note-manager/.test(url) && !/publish\/publish/.test(url);
    },
    toggleSchedule: function () {
      var sw = document.querySelector('.post-time-wrapper .d-switch-simulator') || document.querySelector('.custom-switch-switch .d-switch-simulator');
      if (!sw) return { found: false, on: false };
      var on = !sw.classList.contains('unchecked');
      if (!on) sw.click();
      return { found: true, on: !sw.classList.contains('unchecked') };
    },
    scheduleInput: function () {
      var vis = mp.all().filter(function (e) { return e.tagName === 'INPUT' && mp.visible(e); });
      return vis.filter(function (e) { return e.closest && e.closest('.post-time-wrapper'); })[0] || null;
    },
    scheduleState: function () {
      var sw = document.querySelector('.post-time-wrapper .d-switch-simulator') || document.querySelector('.custom-switch-switch .d-switch-simulator');
      return sw ? { found: true, on: !sw.classList.contains('unchecked') } : { found: false, on: false };
    },
    // 小红书无稳定可点的原创开关，改为在发布请求体 business_binds 里注入 ORIGINAL_STATEMENT
    prepareOriginal: function () {
      try {
        if (window.__mpOriginalPatched) return true;
        var patchBody = function (body) {
          if (typeof body !== 'string') return body;
          try {
            var data = JSON.parse(body);
            var binds = data && data.common && data.common.business_binds;
            if (typeof binds !== 'string') return body;
            var parsed = JSON.parse(binds);
            if (!Array.isArray(parsed.optionRelationList)) parsed.optionRelationList = [];
            var exists = parsed.optionRelationList.some(function (o) { return o && o.type === 'ORIGINAL_STATEMENT'; });
            if (!exists) parsed.optionRelationList.push({ type: 'ORIGINAL_STATEMENT', relationList: [{ bizType: 'ORIGINAL_STATEMENT', bizId: '62b2da320000000019022923', extraInfo: '{}' }] });
            data.common.business_binds = JSON.stringify(parsed);
            return JSON.stringify(data);
          } catch (err) { return body; }
        };
        var fetch0 = window.fetch;
        if (typeof fetch0 === 'function') {
          window.fetch = function (input, init) {
            var url = typeof input === 'string' ? input : (input && input.url) || '';
            if (/web_api\/sns\/v2\/note(\?|$)/.test(url) && init && typeof init.body === 'string') {
              init = Object.assign({}, init, { body: patchBody(init.body) });
            }
            return fetch0.call(window, input, init);
          };
        }
        var open0 = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (method, url) {
          this.__mpUrl = String(url || '');
          return open0.apply(this, arguments);
        };
        var send0 = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.send = function (body) {
          if (/web_api\/sns\/v2\/note(\?|$)/.test(this.__mpUrl || '')) body = patchBody(body);
          return send0.call(this, body);
        };
        window.__mpOriginalPatched = true;
        return true;
      } catch (err) {
        return false;
      }
    }
  });
})();
