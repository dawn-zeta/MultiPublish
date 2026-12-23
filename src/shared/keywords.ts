/**
 * 平台页面关键词默认表。
 *
 * 键为固定分组（按自动化环节划分），值为页面文案词数组：
 * 只有参与页面文案匹配的词（按钮文字、占位符定位词、toast 成功/失败提示、
 * 登录判定词、作品管理入口词、原创声明词、短信验证词等）收录在这里；
 * 仅用于进度提示/诊断日志的中文文案不在此表。
 *
 * 内置平台可通过覆盖配置 JSON 的 keywords 字段替换任意分组；
 * 未写的分组回退到本表默认值。
 */
export type KeywordMap = Record<string, string[]>;

/** 所有内置平台共用的通用关键词（发布主链路通用 DOM 匹配） */
export const COMMON_KEYWORDS: KeywordMap = {
  /** 标题输入框占位符/提示词（通用填写） */
  titleHints: ["标题", "作品名称", "视频名称", "0～30", "0-30"],
  /** 简介/正文输入框占位符提示词 */
  descriptionHints: ["简介", "描述", "正文", "内容"],
  /** 话题/标签输入框提示词 */
  tagHints: ["话题", "标签"],
  /** 发布按钮文字（通用提交、等待可发布） */
  publishButtons: ["发布", "立即发布", "确认发布", "投稿", "立即投稿", "提交发布", "发表"],
  /** 定时发布场景专用提交按钮（clickScheduleSubmit 精确匹配） */
  scheduleSubmitButtons: [
    "定时发布",
    "预约发布",
    "发布",
    "立即发布",
    "确认发布",
    "提交发布",
    "投稿",
    "立即投稿",
    "发表",
  ],
  /** 定时设置 / 平台二次确认按钮 */
  confirmPublishButtons: ["确认发布", "确认", "继续发布"],
  /** 定时提交成功提示 */
  scheduleSuccessWords: ["定时发布成功", "预约发布成功", "作品已提交定时", "已设定定时发布"],
  /** 提交处理中提示 */
  submitPendingWords: ["提交中...", "正在提交", "投稿处理中"],
  /** 等待发布就绪时视为登录/验证拦阻的词 */
  readyChallengeWords: ["扫码登录", "验证码", "安全验证", "重新登录"],
  /** 发布结果等待时收集的验证挑战词 */
  challengeWords: ["验证码", "安全验证", "扫码验证", "手机验证", "短信验证", "完成验证"],
  /** 短信验证挑战词 */
  smsChallengeWords: ["请完成短信验证", "短信验证码", "获取验证码"],
  /** 短信验证提示标签 */
  smsChallengeLabel: ["请完成短信验证"],
  /** 获取验证码按钮 */
  getCodeButtons: ["获取验证码"],
  /** 判断是否短信验证流程的词 */
  smsMarks: ["短信验证", "短信验证码"],
  /** 发布成功提示（通用） */
  successWords: ["发布成功", "投稿成功", "稿件投递成功", "发表成功", "作品发布成功", "提交成功", "已发布"],
  /** 发布失败提示（通用） */
  failedWords: ["发布失败", "投稿失败", "上传失败", "提交失败"],
  /** 上传中提示（通用） */
  uploadingWords: ["上传中", "正在上传", "转码中", "上传进度", "文件上传中", "处理中"],
  /** 视频号上传中提示 */
  weixinUploadingWords: ["上传中", "正在上传", "转码中", "上传进度", "处理中"],
  /** 上传失败提示 */
  uploadFailedWords: ["上传失败", "重新上传并"],
  /** 上传成功提示 */
  uploadSuccessWords: ["上传成功"],
  /** 上传完成/可继续提示 */
  uploadDoneWords: [
    "上传成功",
    "上传完成",
    "视频文件",
    "重新上传",
    "更换视频",
    "移除视频",
    "视频上传信息",
    "封面预览",
  ],
  /** 抖音上传进行中/解析中提示 */
  douyinBusyWords: [
    "上传过程中",
    "文件解析中",
    "文件解析",
    "解析中",
    "上传中",
    "正在上传",
    "转码中",
    "上传进度",
    "文件上传中",
  ],
  /** 小红书上传完成/高清检测提示 */
  xhsReadyWords: ["视频文件", "重新上传", "检测为高清视频"],
  /** 登录页文案（快照登录判定） */
  loginTextWords: ["扫码登录", "手机号登录", "验证码登录", "QQ登录", "微信登录", "APP扫一扫登录"],
  /** 发布结果验真时的登录拦截文案 */
  verifyLoginWords: ["扫码登录", "手机号登录", "验证码登录", "短信登录", "密码登录", "立即登录"],
  /** 原创声明入口/标签词 */
  originalCheckboxWords: ["声明原创", "原创声明", "原创"],
  /** 展开更多设置以显示原创声明的入口词 */
  originalExpanderWords: ["更多设置", "更多选项", "高级设置", "作品声明", "同步发布", "同步到", "全部设置"],
  /** 页面正文出现即认为有原创声明区域 */
  originalBodyWords: ["声明原创", "原创声明", "标记为原创", "作品声明"],
  /** 原创标签文字判断词 */
  originalWord: ["原创"],
  /** 原创状态文本行过滤词 */
  originalSnippetWords: ["原创", "声明"],
  /** 作品验真时进入编辑页的入口按钮 */
  verifyEditEntries: ["编辑", "编辑笔记", "编辑作品"],
  /** 作品管理页“已发布”标签 */
  verifyPublishedTabs: ["已发布"],
  /** 作品管理页笔记管理入口 */
  verifyNotesEntries: ["笔记管理"],
  /** 删除测试作品的入口文字 */
  deleteEntryWords: ["删除作品"],
  /** 删除测试作品的确认按钮 */
  deleteConfirmButtons: ["确认删除", "确认", "确定", "删除"],
  /** 发布页 SPA 加载失败提示词（平台侧故障） */
  spaLoadFailedWords: ["应用加载失败，请刷新重试", "页面加载失败", "加载失败，请重试"],
  /** 封面上传入口词 */
  coverEntryWords: ["上传封面", "设置封面", "更换封面", "选择封面", "编辑封面", "视频封面"],
  /** 封面弹窗“本地上传”页签 */
  coverLocalTabWords: ["本地上传"],
  /** 封面弹窗本地上传动作按钮 */
  coverLocalActionWords: ["本地上传", "本地上传图片", "上传图片", "从本地选择", "选择本地图片"],
  /** 封面弹窗 chooser 兜底按钮 */
  coverLocalChooserButtons: ["点击上传", "上传图片", "上传封面", "选择图片", "本地上传"],
  /** 封面弹窗本地上传按钮（另一组候选） */
  coverLocalChooseWords: ["本地上传", "本地上传图片", "点击上传", "上传图片", "从本地选择"],
  /** 封面弹窗下一步按钮 */
  coverNextWords: ["下一步"],
  /** 封面弹窗裁剪完成/确认按钮 */
  coverConfirmWords: ["裁剪完成", "完成", "确定", "保存"],
  /** 封面弹窗二次确认按钮 */
  coverFinalConfirmWords: ["确定"],
  /** 关闭封面弹窗按钮 */
  coverCancelWords: ["取消", "关闭"],
  /** 封面已生效的页面提示词 */
  coverAppliedWords: ["裁剪完成", "完成后无法继续编辑", "更换封面", "重新上传封面"],
  /** 封面编辑中提示词 */
  coverEditingWords: ["封面编辑", "完成后无法继续编辑"],
  /** 封面待二次确认提示词 */
  coverPendingConfirmWords: ["完成后无法继续编辑"],
  /** 封面区域提示词 */
  coverPromptWords: ["清晰美观的封面", "上传封面"],
  /** 封面字段标签词 */
  coverFieldLabelWords: ["封面"],
  /** 封面截取弹窗提示词 */
  coverModalWords: ["封面截取", "完成后无法继续编辑"],
  /** 封面截取弹窗本地上传提示词 */
  coverModalLocalWords: ["封面截取", "本地上传"],
  /** 封面解析中提示词 */
  coverParseWords: ["解析中"],
  /** 封面本地上传语义按钮词 */
  coverLocalSemanticWords: ["本地", "图片", "上传", "选择"],
  /** 封面入口动作按钮（抖音等） */
  coverChooseActions: ["选择封面", "上传封面", "本地上传", "点击上传"],
  /** 抖音封面文件输入定位词 */
  coverPickTexts: ["选择封面"],
  /** 弹窗确认按钮（我知道了/知道了） */
  coverDialogConfirmWords: ["我知道了", "知道了"],
  /** 图片类文件控件判定词 */
  imageWords: ["封面", "图片"],
  /** 视频类文件控件判定词 */
  videoWords: ["视频"],
  /** 抖音视频上传按钮 */
  uploadButtonDouyin: ["上传视频", "点击上传", "选择视频", "上传"],
  /** 头条封面上传按钮 */
  uploadButtonToutiaoCover: ["本地上传", "上传图片", "点击上传", "上传封面"],
  /** 通用视频上传按钮 */
  uploadButtonDefault: ["上传视频", "点击上传", "选择文件"],
};

/** 各内置平台相对通用表的覆盖/新增关键词 */
export const PLATFORM_KEYWORDS: Record<string, KeywordMap> = {
  douyin: {
    /** 抖音编辑页标题占位符 */
    titleHints: ["标题", "作品名称"],
    /** 抖音作品管理/回读标题占位符 */
    douyinTitleHints: ["作品标题"],
    /** 抖音定时发布单选标签 */
    scheduleLabels: ["定时发布"],
    /** 抖音定时时间输入框占位符 */
    scheduleTimePlaceholders: ["日期和时间"],
    /** 抖音提交发布按钮精确文字 */
    publishButtons: ["发布"],
    /** 抖音发布成功提示 */
    douyinSuccessTips: ["发布成功", "作品已发布", "发布完成", "提交成功", "已发布作品"],
    /** 抖音上传失败提示 */
    douyinUploadFailedTips: ["上传失败"],
    /** 抖音作品验真编辑入口 */
    verifyEditEntries: ["编辑作品", "编辑"],
  },
  kuaishou: {
    /** 快手登录昵称过滤（整词匹配） */
    loginInvalidNames: [
      "首页",
      "内容管理",
      "互动管理",
      "数据中心",
      "发布作品",
      "创作服务",
      "其他服务",
      "快手",
      "登录",
      "注册",
      "设置",
      "消息",
      "数据",
      "作品",
      "管理",
    ],
    /** 快手登录昵称过滤（子串匹配） */
    loginNameExcludedWords: ["发布", "内容", "数据", "作品", "管理", "设置", "登录", "平台"],
    /** 快手上传编辑页就绪词 */
    editorReadyWords: ["描述", "封面设置", "发布设置"],
    /** 快手定时发布单选标签（前缀匹配） */
    scheduleLabels: ["定时发布"],
    /** 快手定时时间输入框占位符 */
    scheduleTimePlaceholders: ["选择日期时间"],
  },
  xiaohongshu: {
    /** 小红书编辑页标题占位符（含海外站英文） */
    xhsTitlePlaceholders: ["标题", "填写标题", "Title"],
    /** 小红书发布按钮（含海外站 rednote 英文） */
    publishButtons: ["发布", "Publish"],
    /** 小红书定时发布场景提交按钮 */
    xhsScheduleSubmitButtons: [
      "定时发布",
      "预约发布",
      "发布",
      "立即发布",
      "确认发布",
      "Publish",
      "Schedule",
    ],
    /** 小红书作品管理页笔记管理入口（含海外站） */
    verifyNotesEntries: ["笔记管理", "Note management", "Manage notes", "Notes"],
    /** 小红书作品验真编辑入口（含海外站） */
    verifyEditEntries: ["编辑", "编辑笔记", "编辑作品", "Edit"],
    /** 小红书原创标签文字（含海外站 Original） */
    originalWord: ["原创", "Original"],
  },
  toutiao: {
    /** 头条编辑页就绪封面词 */
    overviewCoverWords: ["封面", "上传封面"],
    /** 头条编辑页就绪发布设置词 */
    editorSettingsWords: ["发布设置", "发布视频"],
    /** 头条定时发布不支持的页面提示词（同一行同时出现） */
    scheduleUnsupportedWords: ["不支持", "定时"],
    /** 头条定时发布开关文字 */
    scheduleLabels: ["定时发布"],
    /** 头条定时时间输入框占位符 */
    scheduleTimePlaceholders: ["时间", "日期"],
    /** 头条标题输入框提示词 */
    titleHints: ["0～30", "0-30", "标题"],
    /** 头条封面生效提示词 */
    coverAppliedWords: ["重新上传封面", "更换封面", "裁剪完成", "完成后无法继续编辑"],
    /** 头条封面拖拽区域文字词 */
    coverDropWords: ["点击上传", "拖拽", "上传图片", "本地上传", "封面"],
    /** 头条封面拖拽区域 class 词 */
    coverDropClassWords: ["upload", "drop", "drag"],
    /** 头条上传失败后的重试按钮 */
    toutiaoUploadRetryButtons: ["继续上传", "重新上传"],
    /** 头条上传成功提示 */
    toutiaoUploadSuccessWords: ["上传成功"],
  },
  weixin: {
    /** 视频号登录页文案 */
    loginTextWords: ["扫码登录", "手机号登录", "验证码登录", "APP扫一扫登录"],
    /** 视频号工作台页面文案 */
    workspaceTextWords: [
      "发表视频",
      "内容管理",
      "数据概览",
      "动态管理",
      "视频号助手",
      "创作管理",
      "数据中心",
    ],
    /** 视频号编辑页就绪词 */
    editorReadyWords: [
      "视频描述",
      "作品描述",
      "发表视频",
      "声明原创",
      "原创声明",
      "封面",
      "发布设置",
      "添加话题",
    ],
    /** 视频号上传错误词 */
    uploadErrorWords: ["上传失败", "上传出错", "视频格式不支持", "文件损坏"],
    /** 视频号发布按钮（等待就绪时精确匹配） */
    weixinPublishButtons: ["发布", "发表"],
    /** 视频号标题占位符 */
    titleHints: ["标题", "作品名称", "视频名称"],
    /** 视频号短标题占位符 */
    shortTitleHints: ["短标题"],
    /** 视频号作品验真编辑入口 */
    verifyEditEntries: ["编辑", "编辑作品", "编辑动态"],
  },
  bilibili: {
    /** B站未提交草稿提示 */
    staleDraftPromptWords: ["本地浏览器存在"],
    /** B站未提交草稿提示补充词 */
    staleDraftConfirmWords: ["未提交"],
    /** B站未提交草稿放弃按钮 */
    staleDraftDismissButtons: ["不用了", "放弃草稿", "重新投稿"],
    /** B站新版投稿页标题占位符 */
    titleHints: ["标题", "稿件标题", "视频标题"],
    /** B站简介输入框占位符提示词 */
    descriptionHints: ["更全面", "相关信息", "视频"],
    /** B站创作声明输入占位符 */
    declarationPlaceholders: ["创建声明", "创作声明", "自制声明"],
    /** B站创作声明输入框定位词 */
    declarationFieldHints: ["创作声明"],
    /** B站创作声明选择框占位提示 */
    declarationInputPlaceholders: ["请选择符合您视频内容的创作声明"],
    /** B站创作声明缺失提示 */
    declarationWarningWords: ["请添加创作声明", "请选择创作声明", "创作声明不能为空"],
    /** B站创作声明选项 */
    declarationOptions: ["含AI生成内容", "内容无需标注"],
    /** B站编辑页就绪词 */
    editorReadyWords: ["立即投稿", "投稿类型", "自制声明", "添加标签", "视频封面", "添加封面", "封面制作"],
    /** B站上传已开始判定词 */
    uploadStartWords: ["上传中", "正在上传", "剩余时间", "上传速度", "上传进度", "正在转码", "转码中", "上传完成", "秒传", "上传成功", "视频预览"],
    /** B站上传轮询：编辑区判定词 */
    uploadPollEditorWords: ["立即投稿", "投稿类型", "自制声明", "视频封面", "添加标签"],
    /** B站上传轮询：锚点定位词 */
    uploadAnchorWords: ["立即投稿", "投稿类型"],
    /** B站上传轮询：完成判定词 */
    uploadPollDoneWords: ["上传完成", "已上传", "视频预览"],
    /** B站上传轮询：上传中判定词 */
    uploadPollingWords: ["上传中", "剩余时间", "当前速度", "上传进度"],
    /** B站编辑区判定词 */
    uploadEditorWords: ["稿件标题", "立即投稿", "投稿类型", "添加标签"],
    /** B站上传失败错误 */
    uploadFailedWords: ["上传失败", "转码失败", "无视频流信息"],
    /** B站编辑页上传完成词 */
    uploadDoneWords: ["上传完成", "视频已上传", "转码完成", "视频预览"],
    /** B站上传进行中词（就绪等待拦截） */
    uploadOngoingWords: ["上传中", "当前速度", "剩余时间"],
    /** B站残留/陈旧文件控件标记 */
    staleInputMarks: ["draft", "history", "old", "stale", "草稿", "历史", "旧稿", "已上传"],
    /** B站上传区域 class 提示词 */
    uploadInputHints: ["upload", "video", "drag", "上传", "视频", "拖拽"],
    /** B站上传控件出现提示词 */
    uploadAppearedWords: ["上传视频", "点击上传", "选择视频", "拖拽", "上传文件"],
    /** B站上传按钮文字 */
    uploadClickButtons: ["上传视频", "点击上传视频", "选择视频", "点击上传", "上传文件", "选择文件"],
    /** B站上传兜底动作词 */
    uploadFallbackActionWords: ["上传", "选择", "拖拽"],
    /** B站上传兜底文件词 */
    uploadFallbackFileWords: ["视频", "文件", "video", "upload"],
    /** B站上传缺失诊断按钮词 */
    uploadSnapshotWords: ["上传", "投稿", "拖拽", "选择", "视频"],
    /** B站上传诊断按钮词 */
    uploadDiagWords: ["上传", "选择", "拖拽"],
    /** B站上传落地页提示 */
    uploadLandingWords: ["点击上传或将视频拖拽到此区域"],
    /** B站已上传视频的更换入口 */
    replaceVideoWords: ["更换视频"],
    /** B站页面清理：判定僵尸上传条目 */
    cleanupUploadingWords: ["上传中"],
    /** B站页面清理：判定已恢复/已完成条目 */
    cleanupDoneWords: ["上传完成", "更换视频"],
    /** B站删除控件文字 */
    deleteButtonWords: ["删除"],
    /** B站删除控件 class 词 */
    deleteClassWords: ["delete", "close", "remove"],
    /** B站投稿按钮精确文字 */
    publishReadyButtons: ["立即投稿", "投稿", "发布"],
    /** B站提交按钮 */
    submitButtons: ["立即投稿"],
    /** B站投稿后二次确认按钮 */
    submitConfirmButtons: ["确定", "确认投稿", "继续投稿"],
    /** B站投稿成功提示 */
    submitSuccessWords: ["投稿成功", "稿件投递成功", "投递成功", "成功投稿"],
    /** B站封面同步确认按钮 */
    coverSyncConfirmButtons: ["确认同步"],
    /** B站新版投稿页封面入口按钮 */
    coverEntryButtons: ["添加封面", "添加主封面", "封面设置", "更换封面"],
    /** B站旧版封面兜底上传动作 */
    coverLegacyActions: ["添加主封面", "添加封面", "封面设置", "更换封面", "上传封面", "本地上传", "点击上传"],
    /** B站旧版封面确认按钮 */
    coverLegacyConfirmButtons: ["确定", "保存", "完成", "应用"],
    /** B站封面制作弹窗上传按钮 */
    coverUploadButtons: ["上传封面"],
    /** B站封面编辑器完成按钮 */
    coverEditorDoneButtons: ["完成"],
    /** B站封面编辑器标题 */
    coverEditorTitleWords: ["封面制作"],
    /** B站封面拦截提示 */
    coverBlockedToastWords: ["请先上传封面", "请上传首页推荐", "请上传个人空间", "请添加主封面", "请上传png或jpg", "最大只能上传", "图片解析失败", "图片加载失败", "封面体积过大"],
    /** B站定时发布被短信验证遮挡 */
    smsVerifyWords: ["请完成短信验证"],
    /** B站定时开关状态词 */
    scheduleOnWords: ["定时发布时间", "预约发布时间"],
  },
  qqmedia: {
    /** 企鹅号登录后页面文案 */
    qqLoginWords: ["内容管理", "发布", "数据"],
  },
};

const copyMap = (map: KeywordMap): KeywordMap =>
  Object.fromEntries(
    Object.entries(map).map(([key, words]) => [key, [...words]]),
  );

/** 获取内置平台默认关键词（通用表 + 平台覆盖），返回深拷贝 */
export function getDefaultKeywords(platform: string): KeywordMap {
  return {
    ...copyMap(COMMON_KEYWORDS),
    ...copyMap(PLATFORM_KEYWORDS[platform] ?? {}),
  };
}

/** 内置平台允许配置的关键词分组名集合 */
export function keywordKeysForPlatform(platform: string): Set<string> {
  return new Set(Object.keys(getDefaultKeywords(platform)));
}

/** 判断某平台是否允许配置该关键词分组 */
export function isKnownKeywordKey(platform: string, key: string): boolean {
  if (Object.prototype.hasOwnProperty.call(PLATFORM_KEYWORDS[platform] ?? {}, key))
    return true;
  return Object.prototype.hasOwnProperty.call(COMMON_KEYWORDS, key);
}

/** 转义字符串中的正则元字符 */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 把词数组转成正则选择源码（已转义，按 | 拼接） */
export function keywordRegexSource(words: string[]): string {
  return words.map(escapeRegExp).join("|");
}

/** 把词数组转成精确匹配正则源码（^(?:...)$，已转义） */
export function keywordExactRegexSource(words: string[]): string {
  return "^(?:" + keywordRegexSource(words) + ")$";
}

const MAX_KEYWORD_GROUPS = 200;
const MAX_KEYWORDS_PER_GROUP = 50;
const MAX_KEYWORD_LENGTH = 100;

/** 校验内置平台关键词覆盖配置；不合法时返回错误文案 */
export function parseKeywordOverride(
  value: unknown,
  isBuiltin: boolean,
  platformId: string,
): Record<string, string[]> | string | undefined {
  if (value === undefined) return undefined;
  if (!isBuiltin)
    return "keywords 仅支持内置平台覆盖配置；自定义插件请在 publish.steps 中直接填写页面文案";
  if (!value || typeof value !== "object" || Array.isArray(value))
    return "keywords 必须是对象";
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_KEYWORD_GROUPS)
    return `keywords 分组数量不能超过 ${MAX_KEYWORD_GROUPS}`;
  const result: Record<string, string[]> = {};
  for (const [key, rawWords] of entries) {
    if (!isKnownKeywordKey(platformId, key))
      return `keywords 含有 ${platformId} 不支持的匹配分组：${key}`;
    if (!Array.isArray(rawWords) || !rawWords.length)
      return `keywords.${key} 必须是非空字符串数组`;
    if (rawWords.length > MAX_KEYWORDS_PER_GROUP)
      return `keywords.${key} 最多允许 ${MAX_KEYWORDS_PER_GROUP} 个关键词`;
    const words: string[] = [];
    for (const word of rawWords) {
      if (typeof word !== "string" || !word.trim())
        return `keywords.${key} 的每一项必须是非空字符串`;
      const trimmed = word.trim();
      if (trimmed.length > MAX_KEYWORD_LENGTH)
        return `keywords.${key} 的关键词长度不能超过 ${MAX_KEYWORD_LENGTH}`;
      words.push(trimmed);
    }
    result[key] = words;
  }
  return Object.keys(result).length ? result : undefined;
}
