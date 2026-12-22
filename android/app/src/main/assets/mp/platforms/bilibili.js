(function () {
  var mp = window.__mp;
  if (!mp || !mp.registerPlatform) return;
  function scheduleSwitchOn() {
    var be = document.querySelector('.time-container .switch-container');
    if (!be) return false;
    return !!(be.querySelector('.switch-roll[class*=on]') || be.closest('.is-on') || /(^|[-_\s])(active|is-on)([-_\s]|$)/.test(String(be.className || '')) || /定时发布时间|预约发布时间/.test((document.querySelector('.time-container') || {}).innerText || ''));
  }
  mp.registerPlatform('bilibili', {
    editorReady: function (ctx) {
      return /member\.bilibili\.com\/platform\/upload\/video/.test(ctx.url) && ctx.fields.length > 0 && (ctx.title || /立即投稿|投稿类型|自制声明|视频封面|添加标签|上传完成|视频预览/.test(ctx.text));
    },
    isSuccessUrl: function (url) {
      return /member\.bilibili\.com\/platform\/upload-manager\//.test(url);
    },
    toggleSchedule: function () {
      var be = document.querySelector('.time-container .switch-container');
      if (!be) return { found: false, on: false };
      if (!scheduleSwitchOn()) be.click();
      return { found: true, on: scheduleSwitchOn() };
    },
    scheduleInput: function () {
      var t = document.querySelector('.time-container');
      if (!t) return null;
      var ins = mp.all(t).filter(function (e) { return e.tagName === 'INPUT' && mp.visible(e) && e.type !== 'checkbox'; });
      return ins[0] || null;
    },
    scheduleState: function () {
      var el2 = document.querySelector('.time-container .switch-container');
      return el2 ? { found: true, on: scheduleSwitchOn() } : { found: false, on: false };
    }
  });
})();
