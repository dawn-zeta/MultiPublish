(function () {
  var mp = window.__mp;
  if (!mp || !mp.registerPlatform) return;
  mp.registerPlatform('douyin', {
    editorReady: function (ctx) {
      return /creator-micro\/content\/(publish|post\/video)/.test(ctx.url) && ctx.title && ctx.hasEditable;
    },
    isSuccessUrl: function (url) {
      return /creator-micro\/content\/(manage|publish-success)/.test(url);
    },
    toggleSchedule: function () {
      var labels = mp.all().filter(function (e) { return e.tagName === 'LABEL' && mp.visible(e) && mp.norm(e.textContent || '') === '定时发布'; });
      var el = labels.length ? labels[labels.length - 1] : null;
      if (!el) return { found: false, on: false };
      var isOn = function () { return el.getAttribute('data-checked') === 'true' || !!el.querySelector('input:checked'); };
      if (!isOn()) el.click();
      return { found: true, on: isOn() };
    },
    scheduleInput: function () {
      var vis = mp.all().filter(function (e) { return e.tagName === 'INPUT' && mp.visible(e); });
      return vis.filter(function (e) {
        var ph = e.getAttribute('placeholder') || '';
        var fm = e.getAttribute('format') || '';
        return ph === '日期和时间' || fm === 'yyyy-MM-dd HH:mm';
      })[0] || null;
    },
    scheduleState: function () {
      var ls = mp.all().filter(function (e) { return e.tagName === 'LABEL' && mp.visible(e) && mp.norm(e.textContent || '') === '定时发布'; });
      var l = ls.length ? ls[ls.length - 1] : null;
      return l ? { found: true, on: l.getAttribute('data-checked') === 'true' || !!l.querySelector('input:checked') } : { found: false, on: false };
    }
  });
})();
