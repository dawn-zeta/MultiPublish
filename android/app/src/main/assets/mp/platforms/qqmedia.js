(function () {
  var mp = window.__mp;
  if (!mp || !mp.registerPlatform) return;
  mp.registerPlatform('qqmedia', {
    editorReady: function (ctx) {
      return /om\.qq\.com/.test(ctx.url) && ctx.fields.length > 0 && /发布|标题|内容/.test(ctx.text);
    }
  });
})();
