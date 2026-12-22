(function () {
  var mp = window.__mp;
  if (!mp || !mp.registerPlatform) return;
  mp.registerPlatform('weixin', {
    editorReady: function (ctx) {
      return /channels\.weixin\.qq\.com\/platform/.test(ctx.url) && !/扫码登录|手机号登录|验证码登录|APP扫一扫登录/.test(ctx.text) && ctx.fields.length > 0 && /视频描述|作品描述|发表视频|声明原创|原创声明|封面|发布设置|添加话题/.test(ctx.text);
    },
    isSuccessUrl: function (url) {
      return /channels\.weixin\.qq\.com\/platform\/post\/list/.test(url);
    }
  });
})();
