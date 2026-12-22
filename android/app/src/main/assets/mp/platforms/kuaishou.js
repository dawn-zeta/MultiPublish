(function () {
  var mp = window.__mp;
  if (!mp || !mp.registerPlatform) return;
  mp.registerPlatform('kuaishou', {
    accountName: function () {
      if (location.hostname !== 'cp.kuaishou.com') return '';
      var invalid = /^(首页|内容管理|互动管理|数据中心|发布作品|创作服务|其他服务|快手|登录|注册|设置|消息|数据|作品|管理)$/;
      var sels = ['header [class*=name]', 'header [class*=nickname]', 'header [class*=user]', 'aside [class*=name]', '[class*=user-info] [class*=name]', '[class*=userInfo] [class*=name]', '[data-testid*=user]', '[data-testid*=nickname]'];
      for (var s = 0; s < sels.length; s++) {
        var kn = document.querySelectorAll(sels[s]);
        for (var q = 0; q < kn.length; q++) {
          var ke = kn[q];
          if (!mp.visible(ke)) continue;
          var kv = mp.norm(ke.textContent || '');
          if (kv.length > 1 && kv.length < 30 && !invalid.test(kv) && !/[|｜]/.test(kv) && !/(发布|内容|数据|作品|管理|设置|登录|平台)/.test(kv)) {
            return kv;
          }
        }
      }
      return '';
    },
    editorReady: function (ctx) {
      return /描述|封面设置|发布设置/.test(ctx.text) && ctx.fields.length > 0;
    },
    isSuccessUrl: function (url) {
      return /cp\.kuaishou\.com\/article\/manage\//.test(url);
    },
    toggleSchedule: function () {
      var ls = mp.all().filter(function (e) { return e.tagName === 'LABEL' && /ant-radio-wrapper/.test(String(e.className || '')) && mp.visible(e) && /^定时发布/.test(mp.norm(e.textContent || '')); });
      var kl = ls.length ? ls[ls.length - 1] : null;
      if (!kl) return { found: false, on: false };
      var input = kl.querySelector('input');
      if (!(input && input.checked)) kl.click();
      input = kl.querySelector('input');
      return { found: true, on: !!(input && input.checked) };
    },
    scheduleInput: function () {
      var vis = mp.all().filter(function (e) { return e.tagName === 'INPUT' && mp.visible(e); });
      return vis.filter(function (e) { return (e.getAttribute('placeholder') || '') === '选择日期时间'; })[0] || null;
    },
    scheduleState: function () {
      var ks = mp.all().filter(function (e) { return e.tagName === 'LABEL' && /ant-radio-wrapper/.test(String(e.className || '')) && mp.visible(e) && /^定时发布/.test(mp.norm(e.textContent || '')); });
      var kl = ks.length ? ks[ks.length - 1] : null;
      var ki = kl ? kl.querySelector('input') : null;
      return kl ? { found: true, on: !!(ki && ki.checked) } : { found: false, on: false };
    }
  });
})();
