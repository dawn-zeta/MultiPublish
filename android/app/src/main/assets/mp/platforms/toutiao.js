(function () {
  var mp = window.__mp;
  if (!mp || !mp.registerPlatform) return;
  mp.registerPlatform('toutiao', {
    editorReady: function (ctx) {
      return ctx.fields.length > 0 && /封面|上传封面|发布设置|发布视频/.test(ctx.text);
    },
    isSuccessUrl: function (url) {
      return /mp\.toutiao\.com\/profile_v4\/manage\/content\//.test(url);
    },
    preSchedule: function () {
      var t = (document.body && document.body.innerText) || '';
      var m = t.match(/[^\n]{0,40}(不支持定时|竖版视频)[^\n]{0,60}/);
      var hint = m ? m[0] : '';
      return { hint: hint, block: hint.indexOf('不支持定时') >= 0 ? ('头条提示：' + hint) : '' };
    },
    toggleSchedule: function () {
      var all = mp.all().filter(function (e) { return mp.visible(e) && mp.norm(e.textContent || '') === '定时发布'; });
      all.sort(function (a, b) { return mp.area(a) - mp.area(b); });
      var te = all.filter(function (e) { return e.children && e.children.length < 3; })[0] || all[0];
      if (!te) return { found: false, on: false };
      var cb = (te.querySelector && te.querySelector('input[type=checkbox],[role=switch]')) ||
        (te.closest && te.closest('label') && te.closest('label').querySelector('input[type=checkbox]')) ||
        (te.parentElement && te.parentElement.querySelector('input[type=checkbox]'));
      if (cb) {
        if (!cb.checked) cb.click();
        return { found: true, on: !!cb.checked };
      }
      var sib = te.parentElement ? te.parentElement.querySelector('[class*=switch],[class*=checkbox]') : null;
      if (sib) { sib.click(); return { found: true, on: true }; }
      return { found: true, on: /定时发布/.test(document.body ? document.body.innerText : '') };
    },
    scheduleInput: function () {
      var vis = mp.all().filter(function (e) { return e.tagName === 'INPUT' && mp.visible(e); });
      var arr = vis.filter(function (e) {
        var ph = e.getAttribute('placeholder') || '';
        return e.type === 'text' && (/时间|日期/.test(ph) || !!e.getAttribute('format'));
      });
      return arr.length ? arr[arr.length - 1] : null;
    },
    scheduleState: function () {
      return { found: true, on: /定时发布/.test(document.body ? document.body.innerText : '') };
    }
  });
})();
