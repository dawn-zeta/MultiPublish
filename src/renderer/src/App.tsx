import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  App as AntApp,
  Badge,
  Button,
  Card,
  Checkbox,
  DatePicker,
  Empty,
  Form,
  Input,
  Layout,
  Menu,
  Modal,
  Progress,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import {
  AccountBookOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckCircleOutlined,
  CloseOutlined,
  DeleteOutlined,
  FileImageOutlined,
  FileSearchOutlined,
  HomeOutlined,
  PlusOutlined,
  ReloadOutlined,
  SendOutlined,
  UploadOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import dayjs from "dayjs";
import type {
  Account,
  AppData,
  AppUpdateProgress,
  ContentType,
  Platform,
  PublishDraft,
  PublishTask,
  PluginSourceInfo,
  PluginSourceInput,
  PluginSourceType,
  PluginUpdateCheckResult,
  PluginUpdateRunResult,
  UpdateCheckSuccess,
} from "../../shared/types";
import { builtinPlatforms } from "../../shared/platforms";
import type { PlatformDefinition } from "../../shared/platforms";
import PageVersionsView from "./PageVersions";
import {
  describePageVersionChange,
  type PageVersionReport,
} from "../../shared/page-versions";
const { Header, Sider, Content } = Layout;
type Page = "accounts" | "image" | "video" | "pageVersions";
const fallbackPlatform = (id: string): PlatformDefinition => ({
  id,
  name: id,
  color: "#94a3b8",
  homeUrl: "",
  publishUrl: "",
});
const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
const isEditablePluginFile = (file: string): boolean =>
  !/[\\/:*?"<>|]/.test(file) && file.toLowerCase().endsWith(".json");
const empty: AppData = {
  accounts: [],
  drafts: [],
  tasks: [],
  accountSelections: {},
};
const statusText = {
  checking: "检测中",
  logged_in: "已登录",
  logged_out: "未登录",
};
const statusColor = {
  checking: "#faad14",
  logged_in: "#20b26b",
  logged_out: "#ff4d4f",
};
const pluginSourceTypeLabel = (type: PluginSourceType): string =>
  type === "github" ? "GitHub 仓库" : type === "git" ? "Git 仓库" : "本地目录";
function Main() {
  const { notification } = AntApp.useApp();
  const [data, setData] = useState(empty),
    [page, setPage] = useState<Page>("accounts"),
    [active, setActive] = useState<string>(),
    [tabs, setTabs] = useState<string[]>([]),
    [addOpen, setAddOpen] = useState(false),
    [version, setVersion] = useState(""),
    [platformList, setPlatformList] =
      useState<PlatformDefinition[]>(builtinPlatforms),
    [pluginDir, setPluginDir] = useState(""),
    [pluginErrors, setPluginErrors] = useState<PluginErrorInfo[]>([]),
    [pluginList, setPluginList] = useState<PluginInfo[]>([]),
    [builtinList, setBuiltinList] = useState<BuiltinPluginInfo[]>([]),
    [pluginReloading, setPluginReloading] = useState(false),
    [pluginBusy, setPluginBusy] = useState(false),
    [pluginUpdateCheck, setPluginUpdateCheck] =
      useState<PluginUpdateCheckResult | null>(null),
    [pluginUpdateRun, setPluginUpdateRun] =
      useState<PluginUpdateRunResult | null>(null),
    [pluginUpdateChecking, setPluginUpdateChecking] = useState(false),
    [pluginUpdateRunning, setPluginUpdateRunning] = useState(false),
    [pluginUpdatingIds, setPluginUpdatingIds] = useState<string[]>([]),
    [pluginImporting, setPluginImporting] = useState(false),
    [pluginImportingIds, setPluginImportingIds] = useState<string[]>([]),
    [pluginSources, setPluginSources] = useState<PluginSourceInfo[]>([]),
    [activeSourceId, setActiveSourceId] = useState("official"),
    [pluginSourceAdding, setPluginSourceAdding] = useState(false),
    [pluginSourceType, setPluginSourceType] =
      useState<PluginSourceType>("github"),
    [pluginSourceName, setPluginSourceName] = useState(""),
    [pluginSourceLocation, setPluginSourceLocation] = useState(""),
    [pluginSourceMessage, setPluginSourceMessage] = useState(""),
    [removeSourceId, setRemoveSourceId] = useState<string | null>(null),
    [editFile, setEditFile] = useState<string | null>(null),
    [editBuiltinId, setEditBuiltinId] = useState<string | null>(null),
    [editText, setEditText] = useState(""),
    [editMessage, setEditMessage] = useState(""),
    [pasteOpen, setPasteOpen] = useState(false),
    [pasteText, setPasteText] = useState(""),
    [pasteMessage, setPasteMessage] = useState(""),
    [removeFile, setRemoveFile] = useState<string | null>(null),
    [resetBuiltinId, setResetBuiltinId] = useState<string | null>(null),
    [checkingUpdate, setCheckingUpdate] = useState(false),
    [updateInfo, setUpdateInfo] = useState<UpdateCheckSuccess | null>(null),
    [updateInstalling, setUpdateInstalling] = useState(false),
    [updateProgress, setUpdateProgress] = useState<AppUpdateProgress | null>(
      null,
    ),
    [pageVersionReport, setPageVersionReport] =
      useState<PageVersionReport | null>(null),
    [pageVersionChecking, setPageVersionChecking] = useState(false),
    notifiedPageVersionRef = useRef(""),
    editorRef = useRef<HTMLDivElement>(null),
    host = useRef<HTMLDivElement>(null);
  const platformMap = useMemo(
    () =>
      Object.fromEntries(
        platformList.map((item) => [item.id, item]),
      ) as Record<string, PlatformDefinition>,
    [platformList],
  );
  const getPlatform = (id: string): PlatformDefinition =>
    platformMap[id] ?? fallbackPlatform(id);
  const activePluginSource =
    pluginSources.find((source) => source.id === activeSourceId) ??
    pluginSources[0];
  const availablePluginCount = (pluginUpdateCheck?.items ?? []).filter(
    (item) => item.status === "available",
  ).length;
  const syncPlugins = (snapshot: PluginSnapshot) => {
    setPlatformList(snapshot.platforms);
    setPluginDir(snapshot.dir);
    setPluginList(snapshot.plugins ?? []);
    setBuiltinList(snapshot.builtins ?? []);
    setPluginErrors(snapshot.errors);
  };
  const resetPluginPanels = () => {
    setEditFile(null);
    setEditBuiltinId(null);
    setEditText("");
    setEditMessage("");
    setPasteOpen(false);
    setPasteText("");
    setPasteMessage("");
    setRemoveFile(null);
    setResetBuiltinId(null);
    setPluginSourceAdding(false);
    setPluginSourceMessage("");
    setPluginSourceName("");
    setPluginSourceLocation("");
    setRemoveSourceId(null);
  };
  const refreshPlugins = async () => {
    syncPlugins(await window.multiPublish.getPlugins());
  };
  const refreshPluginSources = async (preferredId?: string) => {
    const sources = await window.multiPublish.listPluginSources();
    setPluginSources(sources);
    setActiveSourceId((current) => {
      const target = preferredId ?? current;
      return sources.some((source) => source.id === target)
        ? target
        : sources[0]?.id ?? "official";
    });
    return sources;
  };
  const selectPluginSource = (id: string) => {
    if (
      pluginUpdateChecking ||
      pluginUpdateRunning ||
      pluginImporting ||
      pluginBusy
    )
      return;
    setActiveSourceId(id);
    setPluginUpdateCheck(null);
    setPluginUpdateRun(null);
    setPluginSourceAdding(false);
    setPluginSourceMessage("");
  };
  const openAddPluginSource = () => {
    setPluginSourceAdding(true);
    setPluginSourceType("github");
    setPluginSourceName("");
    setPluginSourceLocation("");
    setPluginSourceMessage("");
  };
  const pickPluginSourceDir = async () => {
    try {
      const dir = await window.multiPublish.pickPluginSourceDir();
      if (!dir) return;
      setPluginSourceType("local");
      setPluginSourceLocation(dir);
      setPluginSourceMessage("");
    } catch (error) {
      message.error("选择本地插件库目录失败：" + errorText(error));
    }
  };
  const addPluginSource = async () => {
    if (pluginBusy) return;
    const location = pluginSourceLocation.trim();
    if (!location) {
      setPluginSourceMessage("请填写插件库地址或目录");
      return;
    }
    setPluginBusy(true);
    try {
      const input: PluginSourceInput = {
        type: pluginSourceType,
        location,
        name: pluginSourceName.trim() || undefined,
      };
      const source = await window.multiPublish.addPluginSource(input);
      await refreshPluginSources(source.id);
      setPluginUpdateCheck(null);
      setPluginUpdateRun(null);
      setPluginSourceAdding(false);
      setPluginSourceName("");
      setPluginSourceLocation("");
      setPluginSourceMessage("");
      message.success(`已添加插件库：${source.name}`);
    } catch (error) {
      const text = errorText(error);
      setPluginSourceMessage(text);
      message.error(text);
    } finally {
      setPluginBusy(false);
    }
  };
  const confirmRemovePluginSource = async () => {
    const id = removeSourceId;
    if (!id || pluginBusy) return;
    setPluginBusy(true);
    try {
      await window.multiPublish.removePluginSource(id);
      setRemoveSourceId(null);
      const sources = await refreshPluginSources();
      if (activeSourceId === id || !sources.some((s) => s.id === activeSourceId)) {
        setActiveSourceId(sources[0]?.id ?? "official");
        setPluginUpdateCheck(null);
        setPluginUpdateRun(null);
      }
      message.success("已移除插件库配置，已安装的插件不受影响");
    } catch (error) {
      setRemoveSourceId(null);
      message.error("移除插件库失败：" + errorText(error));
    } finally {
      setPluginBusy(false);
    }
  };
  const checkPluginUpdates = async () => {
    if (
      pluginUpdateChecking ||
      pluginUpdateRunning ||
      pluginImporting ||
      pluginBusy
    )
      return;
    setPluginUpdateChecking(true);
    try {
      const result = await window.multiPublish.checkPluginUpdates(activeSourceId);
      setPluginUpdateCheck(result);
      if (result.ok) {
        if (result.updates > 0) message.success(result.message);
        else message.info(result.message);
      } else if (result.unavailable) {
        message.warning(result.message);
      } else {
        message.error(result.message);
      }
    } catch (error) {
      message.error("检查插件更新失败：" + errorText(error));
    } finally {
      setPluginUpdateChecking(false);
    }
  };
  const runPluginUpdate = async (ids?: string[]) => {
    if (pluginUpdateRunning || pluginUpdateChecking || pluginImporting) return;
    const sourceId = pluginUpdateCheck?.sourceId ?? activeSourceId;
    const targets =
      ids && ids.length
        ? ids
        : (pluginUpdateCheck?.items ?? [])
            .filter((item) => item.status === "update")
            .map((item) => item.id);
    if (!targets.length) {
      message.info("没有可更新的插件");
      return;
    }
    setPluginUpdateRunning(true);
    setPluginUpdatingIds(targets);
    try {
      const result = await window.multiPublish.updateRemotePlugins(
        ids,
        sourceId,
      );
      setPluginUpdateRun(result);
      if (result.ok) message.success(result.message);
      else message.warning(result.message);
      await refreshPlugins();
      try {
        const checked = await window.multiPublish.checkPluginUpdates(sourceId);
        setPluginUpdateCheck(checked);
      } catch {
        // 更新完成后刷新检查结果失败时保留现有状态
      }
    } catch (error) {
      message.error("更新插件失败：" + errorText(error));
    } finally {
      setPluginUpdateRunning(false);
      setPluginUpdatingIds([]);
    }
  };
  const runPluginImport = async (ids?: string[]) => {
    if (pluginImporting || pluginUpdateRunning || pluginUpdateChecking) return;
    const sourceId = pluginUpdateCheck?.sourceId ?? activeSourceId;
    const targets =
      ids && ids.length
        ? ids
        : (pluginUpdateCheck?.items ?? [])
            .filter((item) => item.status === "available")
            .map((item) => item.id);
    if (!targets.length) {
      message.info("没有可导入的插件");
      return;
    }
    setPluginImporting(true);
    setPluginImportingIds(targets);
    try {
      const result = await window.multiPublish.importPluginsFromSource(
        sourceId,
        ids,
      );
      setPluginUpdateRun(result);
      if (result.ok) message.success(result.message);
      else message.warning(result.message);
      await refreshPlugins();
      try {
        const checked = await window.multiPublish.checkPluginUpdates(sourceId);
        setPluginUpdateCheck(checked);
      } catch {
        // 导入完成后刷新检查结果失败时保留现有状态
      }
    } catch (error) {
      message.error("导入插件失败：" + errorText(error));
    } finally {
      setPluginImporting(false);
      setPluginImportingIds([]);
    }
  };
  const startEditPlugin = async (file: string) => {
    try {
      const text = await window.multiPublish.readPluginText(file);
      if (text === null) {
        message.error("读取插件文件失败：" + file);
        return;
      }
      setPasteOpen(false);
      setPasteText("");
      setPasteMessage("");
      setEditBuiltinId(null);
      setEditFile(file);
      setEditText(text);
      setEditMessage("");
    } catch (error) {
      message.error("读取插件文件失败：" + errorText(error));
    }
  };
  const startEditBuiltin = async (id: string) => {
    try {
      const text = await window.multiPublish.readBuiltinPluginText(id);
      if (text === null) {
        message.error("读取内置平台配置失败：" + id);
        return;
      }
      setPasteOpen(false);
      setPasteText("");
      setPasteMessage("");
      setEditFile(null);
      setEditBuiltinId(id);
      setEditText(text);
      setEditMessage("");
    } catch (error) {
      message.error("读取内置平台配置失败：" + errorText(error));
    }
  };
  const saveBuiltinEdit = async () => {
    const id = editBuiltinId;
    if (!id || pluginBusy || !editText.trim()) return;
    setPluginBusy(true);
    try {
      const result = await window.multiPublish.saveBuiltinPlugin(id, editText);
      if (result.ok) {
        message.success(result.message);
        setEditBuiltinId(null);
        setEditText("");
        setEditMessage("");
      } else {
        setEditMessage(result.message);
        message.error(result.message);
      }
      await refreshPlugins();
    } catch (error) {
      const text = "保存失败：" + errorText(error);
      setEditMessage(text);
      message.error(text);
    } finally {
      setPluginBusy(false);
    }
  };
  const savePluginEdit = async () => {
    if (editBuiltinId !== null) {
      await saveBuiltinEdit();
      return;
    }
    const file = editFile;
    if (!file || pluginBusy || !editText.trim()) return;
    setPluginBusy(true);
    try {
      const result = await window.multiPublish.updatePlugin(file, editText);
      if (result.ok) {
        message.success(result.message);
        setEditFile(null);
        setEditText("");
        setEditMessage("");
      } else {
        setEditMessage(result.message);
        message.error(result.message);
      }
      await refreshPlugins();
    } catch (error) {
      const text = "修改失败：" + errorText(error);
      setEditMessage(text);
      message.error(text);
    } finally {
      setPluginBusy(false);
    }
  };
  const importPluginFromFile = async () => {
    if (pluginBusy) return;
    setPluginBusy(true);
    try {
      const result = await window.multiPublish.importPluginFile();
      if (result.cancelled) return;
      if (result.ok) message.success(result.message);
      else message.error(result.message);
      await refreshPlugins();
    } catch (error) {
      message.error("导入失败：" + errorText(error));
    } finally {
      setPluginBusy(false);
    }
  };
  const importPluginFromPaste = async () => {
    if (pluginBusy || !pasteText.trim()) return;
    setPluginBusy(true);
    try {
      const result = await window.multiPublish.importPluginText(
        pasteText,
        "plugin.json",
      );
      if (result.ok) {
        message.success(result.message);
        setPasteOpen(false);
        setPasteText("");
        setPasteMessage("");
        await refreshPlugins();
      } else {
        setPasteMessage(result.message);
        message.error(result.message);
      }
    } catch (error) {
      const text = "导入失败：" + errorText(error);
      setPasteMessage(text);
      message.error(text);
    } finally {
      setPluginBusy(false);
    }
  };
  const exportPluginFile = async (file: string) => {
    if (pluginBusy) return;
    setPluginBusy(true);
    try {
      const result = await window.multiPublish.exportPlugin(file);
      if (result.cancelled) return;
      if (result.ok) message.success(result.message);
      else message.error(result.message);
    } catch (error) {
      message.error("导出失败：" + errorText(error));
    } finally {
      setPluginBusy(false);
    }
  };
  const exportBuiltin = async (id: string) => {
    if (pluginBusy) return;
    setPluginBusy(true);
    try {
      const result = await window.multiPublish.exportBuiltinPlugin(id);
      if (result.cancelled) return;
      if (result.ok) message.success(result.message);
      else message.error(result.message);
    } catch (error) {
      message.error("导出失败：" + errorText(error));
    } finally {
      setPluginBusy(false);
    }
  };
  const confirmResetBuiltin = async () => {
    const id = resetBuiltinId;
    if (!id || pluginBusy) return;
    setPluginBusy(true);
    try {
      const result = await window.multiPublish.resetBuiltinPlugin(id);
      setResetBuiltinId(null);
      if (editBuiltinId === id) {
        setEditBuiltinId(null);
        setEditText("");
        setEditMessage("");
      }
      if (result.ok) message.success(result.message);
      else message.error(result.message);
      await refreshPlugins();
    } catch (error) {
      setResetBuiltinId(null);
      message.error("恢复默认失败：" + errorText(error));
    } finally {
      setPluginBusy(false);
    }
  };
  const confirmRemovePlugin = async () => {
    const file = removeFile;
    if (!file || pluginBusy) return;
    setPluginBusy(true);
    try {
      const result = await window.multiPublish.removePlugin(file);
      setRemoveFile(null);
      if (editFile === file) {
        setEditFile(null);
        setEditText("");
        setEditMessage("");
      }
      if (result.ok) message.success(result.message);
      else message.error(result.message);
      await refreshPlugins();
    } catch (error) {
      setRemoveFile(null);
      message.error("移除失败：" + errorText(error));
    } finally {
      setPluginBusy(false);
    }
  };
  const refresh = () => window.multiPublish.getData().then(setData);
  const applyPageVersionReport = (report: PageVersionReport) => {
    setPageVersionReport(report);
    if (!report.changed.length) {
      notifiedPageVersionRef.current = "";
      return;
    }
    const signature = report.changed
      .map((item) => {
        const observation = item.observation;
        const missing = (observation?.missingControls ?? []).join(",");
        return `${item.key}@${observation?.checkedAt ?? ""}:${missing}`;
      })
      .join("|");
    if (signature === notifiedPageVersionRef.current) return;
    notifiedPageVersionRef.current = signature;
    notification.warning({
      key: "page-version-changed",
      message: `检测到 ${report.changed.length} 个平台页面元素变化`,
      description: (
        <div className="page-version-notice">
          {report.changed.slice(0, 4).map((item) => (
            <div key={item.key}>{describePageVersionChange(item)}</div>
          ))}
          {report.changed.length > 4 && (
            <div>
              ……其余 {report.changed.length - 4} 项请在“页面版本”页查看
            </div>
          )}
        </div>
      ),
      duration: 15,
      onClick: () => setPage("pageVersions"),
    });
  };
  const checkPageVersions = async () => {
    if (pageVersionChecking) return;
    setPageVersionChecking(true);
    try {
      const report = await window.multiPublish.checkPageVersions();
      applyPageVersionReport(report);
      if (!report.changed.length) {
        const unavailable = report.items.filter(
          (item) => item.observation?.status === "unavailable",
        ).length;
        const skipped = `未做元素验真 ${unavailable}`;
        if (report.suspect.length)
          message.warning(
            `验真完成：${report.suspect.length} 个页面首次未命中关键元素，已记为待确认（${skipped}）`,
          );
        else if (unavailable > 0)
          message.warning(
            `验真完成：${report.items.length - unavailable} 个页面元素一致，${skipped}`,
          );
        else
          message.success(
            `验真完成：全部 ${report.items.length} 个页面关键元素与基线一致`,
          );
      }
    } catch (error) {
      message.error("检查页面版本失败：" + errorText(error));
    } finally {
      setPageVersionChecking(false);
    }
  };
  useEffect(() => {
    return window.multiPublish.onUpdateProgress((progress) => {
      setUpdateProgress(progress);
    });
  }, []);
  useEffect(() => {
    let cancelled = false;
    window.multiPublish
      .getPageVersions()
      .then((report) => {
        if (!cancelled) applyPageVersionReport(report);
      })
      .catch(() => undefined);
    const off = window.multiPublish.onPageVersionsUpdated((report) => {
      applyPageVersionReport(report);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, []);
  useEffect(() => {
    refresh();
    window.multiPublish
      .getVersion()
      .then(setVersion)
      .catch(() => undefined);
    window.multiPublish
      .getPlugins()
      .then(syncPlugins)
      .catch(() => undefined);
    window.multiPublish
      .listPluginSources()
      .then((sources) => {
        setPluginSources(sources);
        setActiveSourceId((current) =>
          sources.some((source) => source.id === current)
            ? current
            : sources[0]?.id ?? "official",
        );
      })
      .catch(() => undefined);
    return window.multiPublish.onDataChanged(refresh);
  }, []);
  useEffect(() => {
    window.multiPublish
      .getRecovery()
      .then((status) => {
        if (status.warning) message.warning(status.warning, 8);
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (editFile === null && editBuiltinId === null && !pasteOpen) return;
    const timer = setTimeout(
      () =>
        editorRef.current?.scrollIntoView({
          block: "nearest",
          behavior: "smooth",
        }),
      80,
    );
    return () => clearTimeout(timer);
  }, [editFile, editBuiltinId, pasteOpen]);
  useEffect(() => {
    if (page !== "accounts") {
      window.multiPublish.hideBrowser();
      setActive(undefined);
    }
  }, [page]);
  useLayoutEffect(() => {
    if (page !== "accounts" || !active) return;
    const update = () => {
      const r = host.current?.getBoundingClientRect();
      if (r)
        window.multiPublish.setBrowserBounds({
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
        });
    };
    update();
    const ro = new ResizeObserver(update);
    if (host.current) ro.observe(host.current);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [page, active]);
  async function choose(a: Account) {
    if (!tabs.includes(a.id)) setTabs([...tabs, a.id]);
    setActive(a.id);
    await window.multiPublish.showBrowser(a.id);
  }
  async function closeTab(id: string) {
    await window.multiPublish.closeBrowser(id);
    const next = tabs.filter((x) => x !== id);
    setTabs(next);
    if (active === id) {
      const id2 = next.at(-1);
      setActive(id2);
      if (id2) await window.multiPublish.showBrowser(id2);
      else await window.multiPublish.hideBrowser();
    }
  }
  async function add(platform: Platform) {
    const result = await window.multiPublish.addAccount({ platform });
    const account = result.accounts.at(-1)!;
    setData(result);
    resetPluginPanels();
    setAddOpen(false);
    await choose(account);
    message.info("请在平台官方页面扫码登录，登录后将自动读取账号名称");
  }
  async function checkUpdate() {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const result = await window.multiPublish.checkUpdate();
      if (!result.ok) {
        message.error("检查更新失败：" + result.error);
        return;
      }
      if (result.hasUpdate) setUpdateInfo(result);
      else
        message.success(
          "当前已是最新版本 v" + (result.latestVersion || result.currentVersion),
        );
    } catch (error) {
      message.error(
        "检查更新失败：" +
          (error instanceof Error ? error.message : String(error)),
      );
    } finally {
      setCheckingUpdate(false);
    }
  }
  async function installUpdate() {
    const url = updateInfo?.downloadUrl;
    if (!url || updateInstalling) return;
    setUpdateInstalling(true);
    setUpdateProgress({ phase: "downloading", received: 0 });
    try {
      const result = await window.multiPublish.installUpdate(url);
      if (!result.ok) {
        setUpdateInstalling(false);
        setUpdateProgress(null);
        if (result.cancelled) message.info(result.message);
        else message.error("更新失败：" + result.message);
        return;
      }
      if (result.started) {
        setUpdateProgress({ phase: "installing", message: result.message });
        return;
      }
      setUpdateInstalling(false);
      setUpdateProgress(null);
      setUpdateInfo(null);
      message.success(result.message, 6);
    } catch (error) {
      setUpdateInstalling(false);
      setUpdateProgress(null);
      message.error("更新失败：" + errorText(error));
    }
  }
  function cancelUpdate() {
    window.multiPublish.cancelUpdate().catch(() => undefined);
  }
  return (
    <Layout className="app">
      <Header className="top">
        <div className="brand">
          <b>
            <em></em>
            <em></em>
          </b>
          <span>多平台发布助手</span>
          {version && <em className="app-version">v{version}</em>}
        </div>
        <Menu
          mode="horizontal"
          selectedKeys={[page]}
          onClick={(e) => setPage(e.key as Page)}
          items={[
            {
              key: "accounts",
              icon: <AccountBookOutlined />,
              label: "账号管理",
            },
            { key: "image", icon: <FileImageOutlined />, label: "图文发布" },
            { key: "video", icon: <VideoCameraOutlined />, label: "视频发布" },
            {
              key: "pageVersions",
              icon: <FileSearchOutlined />,
              label:
                (pageVersionReport?.changed.length ?? 0) > 0 ? (
                  <Space size={6}>
                    页面版本
                    <Badge
                      count={pageVersionReport?.changed.length}
                      size="small"
                    />
                  </Space>
                ) : (
                  "页面版本"
                ),
            },
          ]}
        />
        <div className="header-actions">
          <Button
            size="small"
            type="text"
            icon={<ReloadOutlined />}
            loading={checkingUpdate}
            onClick={checkUpdate}
          >
            检查更新
          </Button>
        </div>
      </Header>
      <Content className="main">
        {page === "accounts" ? (
          <Layout className="accounts">
            <Sider width={250} theme="light" className="account-side">
              <Button
                type="primary"
                icon={<PlusOutlined />}
                block
                onClick={async () => {
                  await window.multiPublish.hideBrowser();
                  setAddOpen(true);
                }}
              >
                添加账号
              </Button>
              <div className="account-list">
                {data.accounts.map((a) => {
                  const p = getPlatform(a.platform);
                  return (
                    <div
                      className={"account " + (active === a.id ? "active" : "")}
                      key={a.id}
                      onClick={() => choose(a)}
                    >
                      <span
                        className="status-dot"
                        style={{ background: statusColor[a.loginStatus] }}
                        title={statusText[a.loginStatus]}
                      />
                      <i style={{ background: p.color }}>
                        {p.name.slice(0, 1)}
                      </i>
                      <span>
                        <b>{a.name}</b>
                        <small>
                          {p.name} · {statusText[a.loginStatus]}
                        </small>
                      </span>
                      <Button
                        danger
                        type="text"
                        size="small"
                        icon={<DeleteOutlined />}
                        onClick={async (e) => {
                          e.stopPropagation();
                          await closeTab(a.id);
                          setData(await window.multiPublish.removeAccount(a.id));
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            </Sider>
            <Content className="browser-shell">
              {tabs.length > 0 && (
                <div className="browser-tabs">
                  {tabs.map((id) => {
                    const a = data.accounts.find((x) => x.id === id);
                    if (!a) return null;
                    const p = getPlatform(a.platform);
                    return (
                      <div
                        key={id}
                        className={
                          "browser-tab " + (active === id ? "active" : "")
                        }
                        onClick={() => choose(a)}
                      >
                        <i style={{ background: p.color }}>
                          {p.name.slice(0, 1)}
                        </i>
                        <span>{a.name}</span>
                        <CloseOutlined
                          onClick={(e) => {
                            e.stopPropagation();
                            closeTab(id);
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
              {active ? (
                <>
                  <div className="browser-bar">
                    <Space>
                      <Button
                        icon={<ArrowLeftOutlined />}
                        onClick={() =>
                          window.multiPublish.browserNavigate("back", active)
                        }
                      />
                      <Button
                        icon={<ArrowRightOutlined />}
                        onClick={() =>
                          window.multiPublish.browserNavigate("forward", active)
                        }
                      />
                      <Button
                        icon={<ReloadOutlined />}
                        onClick={() =>
                          window.multiPublish.browserNavigate("reload", active)
                        }
                      />
                      <Button
                        icon={<HomeOutlined />}
                        onClick={() =>
                          window.multiPublish.browserNavigate("home", active)
                        }
                      />
                    </Space>
                    <span>
                      {
                        getPlatform(
                          data.accounts.find((a) => a.id === active)!.platform,
                        ).homeUrl
                      }
                    </span>
                    <Button
                      type="primary"
                      icon={<UploadOutlined />}
                      onClick={() =>
                        window.multiPublish.showBrowser(active, "publish")
                      }
                    >
                      进入发布页
                    </Button>
                  </div>
                  <div ref={host} className="browser-host" />
                </>
              ) : (
                <Empty
                  className="center-empty"
                  description="点击添加账号，选择平台后直接扫码登录"
                />
              )}
            </Content>
          </Layout>
        ) : page === "pageVersions" ? (
          <PageVersionsView
            report={pageVersionReport}
            checking={pageVersionChecking}
            onCheck={() => void checkPageVersions()}
          />
        ) : (
          <Publish
            type={page === "video" ? "video" : "image_text"}
            data={data}
            setData={setData}
            platformMap={platformMap}
            openTask={async (task) => {
              setData(await window.multiPublish.openTask(task.id));
              if (!tabs.includes(task.accountId))
                setTabs([...tabs, task.accountId]);
              setPage("accounts");
              setActive(task.accountId);
              setTimeout(
                () =>
                  window.multiPublish.showBrowser(task.accountId, "publish"),
                80,
              );
            }}
          />
        )}
      </Content>
      <Modal
        title="添加账号"
        width={820}
        styles={{ body: { maxHeight: "64vh", overflowY: "auto" } }}
        open={addOpen}
        onCancel={async () => {
          resetPluginPanels();
          setAddOpen(false);
          if (active) await window.multiPublish.showBrowser(active);
        }}
        footer={
          <div className="plugin-footer">
            <div className="plugin-footer-info">
              <Typography.Text
                type="secondary"
                ellipsis={{ tooltip: pluginDir }}
                className="plugin-dir"
              >
                插件目录：{pluginDir || "加载中…"}
              </Typography.Text>
            </div>
            <Space>
              <Button
                onClick={() =>
                  window.multiPublish
                    .openPluginDir()
                    .catch((error) =>
                      message.error("打开插件目录失败：" + errorText(error)),
                    )
                }
              >
                打开插件目录
              </Button>
              <Button
                loading={pluginReloading}
                onClick={async () => {
                  setPluginReloading(true);
                  try {
                    const snapshot = await window.multiPublish.reloadPlugins();
                    syncPlugins(snapshot);
                    if (snapshot.errors.length)
                      message.warning(
                        `已刷新，共 ${snapshot.platforms.length} 个平台，${snapshot.errors.length} 个插件文件有错误`,
                      );
                    else
                      message.success(
                        `已刷新，共 ${snapshot.platforms.length} 个平台`,
                      );
                  } catch (error) {
                    message.error("刷新插件失败：" + errorText(error));
                  } finally {
                    setPluginReloading(false);
                  }
                }}
              >
                刷新插件列表
              </Button>
            </Space>
          </div>
        }
      >
        <Typography.Text type="secondary">
          点击平台后将直接进入官方扫码登录页面；也可以导入、编辑或导出
          JSON 插件配置来新增平台或调整内置平台，保存后立即生效
        </Typography.Text>
        <div className="platform-picker">
          {platformList.map((p) => (
            <button key={p.id} onClick={() => add(p.id)}>
              <i style={{ background: p.color }}>{p.name.slice(0, 1)}</i>
              <span>{p.name}</span>
              {p.custom && <em className="plugin-badge">插件</em>}
            </button>
          ))}
        </div>
        <div className="plugin-manager">
          <div className="plugin-manager-head">
            <Typography.Text strong>
              插件扩展（JSON 配置）
            </Typography.Text>
            <Space size={8}>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={pluginUpdateChecking}
                disabled={pluginBusy || pluginUpdateRunning || pluginImporting}
                onClick={() => checkPluginUpdates()}
              >
                检查插件更新
              </Button>
              {pluginUpdateCheck && pluginUpdateCheck.updates > 0 && (
                <Button
                  size="small"
                  type="primary"
                  loading={pluginUpdateRunning}
                  disabled={pluginBusy || pluginUpdateChecking || pluginImporting}
                  onClick={() => runPluginUpdate()}
                >
                  更新全部（{pluginUpdateCheck.updates}）
                </Button>
              )}
              {availablePluginCount > 0 && (
                <Button
                  size="small"
                  type="primary"
                  loading={pluginImporting}
                  disabled={pluginBusy || pluginUpdateChecking || pluginUpdateRunning}
                  onClick={() => runPluginImport()}
                >
                  导入全部（{availablePluginCount}）
                </Button>
              )}
              <Button
                size="small"
                disabled={pluginBusy || pluginImporting}
                onClick={importPluginFromFile}
              >
                导入插件文件
              </Button>
              <Button
                size="small"
                disabled={pluginBusy || pluginImporting}
                onClick={() => {
                  const open = !pasteOpen;
                  setPasteOpen(open);
                  if (open) {
                    setEditFile(null);
                    setEditBuiltinId(null);
                    setEditText("");
                    setEditMessage("");
                    setPasteMessage("");
                  }
                }}
              >
                粘贴 JSON 导入
              </Button>
            </Space>
          </div>
          <Typography.Text type="secondary" className="plugin-manager-desc">
            已加载 {pluginList.length} 个自定义插件，内置平台 {builtinList.length} 个
            {pluginErrors.length > 0
              ? `，${pluginErrors.length} 个文件未加载`
              : ""}
            ；内置平台使用 v2 基础清单，均可编辑与导出，保存后立即生效；可从官方插件库或自建 GitHub / Git / 本地插件库检查更新并导入未安装插件
          </Typography.Text>
          <div className="plugin-source-bar">
            <div className="plugin-source-row">
              <Space size={8} wrap>
                <Typography.Text strong>插件库</Typography.Text>
                {pluginSources.length > 0 ? (
                  <Select
                    size="small"
                    className="plugin-source-select"
                    value={activePluginSource?.id ?? activeSourceId}
                    disabled={
                      pluginBusy ||
                      pluginUpdateChecking ||
                      pluginUpdateRunning ||
                      pluginImporting
                    }
                    options={pluginSources.map((source) => ({
                      value: source.id,
                      label: `${source.name}（${pluginSourceTypeLabel(source.type)}）`,
                    }))}
                    onChange={selectPluginSource}
                  />
                ) : (
                  <Typography.Text type="secondary" className="plugin-row-sub">
                    正在加载插件库…
                  </Typography.Text>
                )}
                <Button
                  size="small"
                  disabled={
                    pluginBusy ||
                    pluginUpdateChecking ||
                    pluginUpdateRunning ||
                    pluginImporting
                  }
                  onClick={openAddPluginSource}
                >
                  添加插件库
                </Button>
                {activePluginSource && !activePluginSource.builtin && (
                  <Button
                    size="small"
                    danger
                    disabled={
                      pluginBusy ||
                      pluginUpdateChecking ||
                      pluginUpdateRunning ||
                      pluginImporting
                    }
                    onClick={() => setRemoveSourceId(activePluginSource.id)}
                  >
                    移除插件库
                  </Button>
                )}
              </Space>
              {activePluginSource && (
                <Typography.Text
                  type="secondary"
                  className="plugin-row-sub plugin-source-location"
                >
                  {pluginSourceTypeLabel(activePluginSource.type)}：
                  {activePluginSource.location}
                  {activePluginSource.builtin ? "（官方内置）" : ""}
                </Typography.Text>
              )}
            </div>
            {pluginSourceAdding && (
              <div className="plugin-source-editor">
                <div className="plugin-source-fields">
                  <Space size={8} wrap>
                    <Select
                      size="small"
                      className="plugin-source-type"
                      value={pluginSourceType}
                      disabled={pluginBusy}
                      onChange={(value) => {
                        setPluginSourceType(value);
                        setPluginSourceMessage("");
                      }}
                      options={[
                        { value: "github", label: "GitHub 仓库" },
                        { value: "git", label: "Git 仓库" },
                        { value: "local", label: "本地目录" },
                      ]}
                    />
                    <Input
                      size="small"
                      className="plugin-source-name"
                      placeholder="名称（可选）"
                      value={pluginSourceName}
                      disabled={pluginBusy}
                      onChange={(e) => setPluginSourceName(e.target.value)}
                    />
                    <Input
                      size="small"
                      className="plugin-source-input"
                      placeholder={
                        pluginSourceType === "github"
                          ? "owner/repo 或 https://github.com/owner/repo"
                          : pluginSourceType === "git"
                            ? "https://…、ssh://… 或 git@host:owner/repo.git"
                            : "本地插件库目录的绝对路径"
                      }
                      value={pluginSourceLocation}
                      disabled={pluginBusy}
                      onChange={(e) => {
                        setPluginSourceLocation(e.target.value);
                        setPluginSourceMessage("");
                      }}
                    />
                    {pluginSourceType === "local" && (
                      <Button
                        size="small"
                        disabled={pluginBusy}
                        onClick={pickPluginSourceDir}
                      >
                        选择目录
                      </Button>
                    )}
                  </Space>
                </div>
                <Typography.Text type="secondary" className="plugin-row-sub">
                  {pluginSourceType === "github"
                    ? "GitHub 仓库按官方约定读取 tag 以 plugins- 开头的正式 Release（需上传 index.json 与插件 JSON）。"
                    : pluginSourceType === "git"
                      ? "Git 仓库会浅克隆到本地缓存并读取仓库根目录 index.json，凭据请使用系统 Git 凭据管理器，不要写进地址。"
                      : "本地目录包含 index.json 时严格按索引读取；没有索引时会扫描目录内声明了 version 的合法插件 JSON。"}
                </Typography.Text>
                {pluginSourceMessage && (
                  <Typography.Text
                    type="danger"
                    className="plugin-inline-message"
                  >
                    {pluginSourceMessage}
                  </Typography.Text>
                )}
                <div className="plugin-editor-actions">
                  <Button
                    size="small"
                    disabled={pluginBusy}
                    onClick={() => {
                      setPluginSourceAdding(false);
                      setPluginSourceMessage("");
                    }}
                  >
                    取消
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    loading={pluginBusy}
                    disabled={!pluginSourceLocation.trim()}
                    onClick={addPluginSource}
                  >
                    添加
                  </Button>
                </div>
              </div>
            )}
          </div>
          {pluginUpdateCheck && (
            <div className="plugin-update-panel">
              <div className="plugin-update-head">
                <Space size={8} wrap>
                  <Typography.Text strong>插件库检查结果</Typography.Text>
                  {pluginUpdateCheck.sourceName && (
                    <Tag color="geekblue">{pluginUpdateCheck.sourceName}</Tag>
                  )}
                  <Typography.Text
                    type={
                      pluginUpdateCheck.ok
                        ? "secondary"
                        : pluginUpdateCheck.unavailable
                          ? "warning"
                          : "danger"
                    }
                    className="plugin-update-message"
                  >
                    {pluginUpdateCheck.message}
                  </Typography.Text>
                  {pluginUpdateCheck.tag && (
                    <Tag color="blue">{pluginUpdateCheck.tag}</Tag>
                  )}
                  {pluginUpdateCheck.releaseUrl && (
                    <Button
                      size="small"
                      type="link"
                      className="plugin-update-link"
                      onClick={() =>
                        window.multiPublish
                          .openUpdateUrl(pluginUpdateCheck.releaseUrl!)
                          .catch((error) =>
                            message.error(
                              "打开 Release 页面失败：" + errorText(error),
                            ),
                          )
                      }
                    >
                      查看 Release
                    </Button>
                  )}
                </Space>
                <Space size={8} wrap>
                  <Typography.Text type="secondary" className="plugin-update-meta">
                    当前内核 {pluginUpdateCheck.currentEngineVersion}
                  </Typography.Text>
                  <Button
                    size="small"
                    type="link"
                    onClick={() => setPluginUpdateCheck(null)}
                  >
                    收起
                  </Button>
                </Space>
              </div>
              {pluginUpdateCheck.items.length > 0 && (
                <div className="plugin-update-list">
                  {pluginUpdateCheck.items.map((item) => {
                    const updating = pluginUpdatingIds.includes(item.id);
                    return (
                      <div className="plugin-update-item" key={item.id}>
                        <div className="plugin-row-info">
                          <Space size={8} wrap>
                            <Typography.Text strong>
                              {item.name}（{item.id}）
                            </Typography.Text>
                            {item.status === "update" && (
                              <Tag color="orange">可更新</Tag>
                            )}
                            {item.status === "available" && (
                              <Tag color="blue">可导入</Tag>
                            )}
                            {item.status === "up-to-date" && (
                              <Tag color="green">已是最新</Tag>
                            )}
                            {item.status === "skipped" && (
                              <Tag>已跳过</Tag>
                            )}
                          </Space>
                          <Typography.Text
                            type="secondary"
                            className="plugin-row-sub"
                          >
                            {item.installedVersion
                              ? `已安装 v${item.installedVersion} → 最新 v${item.latestVersion}`
                              : item.status === "available"
                                ? `未安装 · 插件库版本 v${item.latestVersion}`
                                : `最新 v${item.latestVersion}`}
                            {` · 需要内核 ${item.engine}`}
                            {item.installedFile ? ` · 文件 ${item.installedFile}` : ""}
                          </Typography.Text>
                          {item.skipMessage && (
                            <Typography.Text
                              type="secondary"
                              className="plugin-row-sub"
                            >
                              跳过原因：{item.skipMessage}
                            </Typography.Text>
                          )}
                          {item.notes && (
                            <Typography.Text
                              type="secondary"
                              className="plugin-update-notes"
                            >
                              更新说明：{item.notes}
                            </Typography.Text>
                          )}
                        </div>
                        {item.status === "update" && (
                          <Button
                            size="small"
                            type="primary"
                            loading={updating}
                            disabled={
                              pluginBusy ||
                              pluginUpdateChecking ||
                              pluginImporting ||
                              (pluginUpdateRunning && !updating)
                            }
                            onClick={() => runPluginUpdate([item.id])}
                          >
                            {updating ? "更新中" : "更新"}
                          </Button>
                        )}
                        {item.status === "available" && (
                          <Button
                            size="small"
                            type="primary"
                            loading={pluginImportingIds.includes(item.id)}
                            disabled={
                              pluginBusy ||
                              pluginUpdateChecking ||
                              pluginUpdateRunning ||
                              (pluginImporting &&
                                !pluginImportingIds.includes(item.id))
                            }
                            onClick={() => runPluginImport([item.id])}
                          >
                            {pluginImportingIds.includes(item.id)
                              ? "导入中"
                              : "导入"}
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {pluginUpdateRun && pluginUpdateRun.items.length > 0 && (
                <div className="plugin-update-run">
                  <Typography.Text
                    type={pluginUpdateRun.ok ? "success" : "warning"}
                    className="plugin-update-run-title"
                  >
                    上次结果：{pluginUpdateRun.message}
                  </Typography.Text>
                  {pluginUpdateRun.items.map((item, index) => (
                    <Typography.Text
                      key={item.id + "-" + index}
                      type={
                        item.status === "updated" ||
                        item.status === "imported"
                          ? "success"
                          : item.status === "failed"
                            ? "danger"
                            : "secondary"
                      }
                      className="plugin-update-run-item"
                    >
                      {item.id}：
                      {item.status === "updated"
                        ? "已更新"
                        : item.status === "imported"
                          ? "已导入"
                          : item.status === "failed"
                            ? "失败"
                            : "已跳过"}
                      {item.fromVersion || item.toVersion
                        ? `（${item.fromVersion ? "v" + item.fromVersion : "?"} → ${item.toVersion ? "v" + item.toVersion : "?"}）`
                        : ""}
                      {item.message ? ` · ${item.message}` : ""}
                    </Typography.Text>
                  ))}
                </div>
              )}
            </div>
          )}
          {editFile !== null || editBuiltinId !== null ? (
            <div className="plugin-editor" ref={editorRef}>
              <Typography.Text className="plugin-editor-title">
                {editBuiltinId !== null
                  ? `编辑内置平台配置：${builtinList.find((item) => item.id === editBuiltinId)?.name ?? editBuiltinId}（${editBuiltinId}）`
                  : `编辑插件文件：${editFile}`}
              </Typography.Text>
              {editBuiltinId !== null && (
                <Typography.Text type="secondary" className="plugin-manager-desc">
                  {`保存后立即生效并写入 plugins 目录：publish.steps 为空时沿用内置发布引擎（仅应用名称、颜色、地址、能力与验真参数）；填写 steps 则改用 v2 配方接管发布`}
                </Typography.Text>
              )}
              <Input.TextArea
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
                autoSize={{ minRows: 8, maxRows: 12 }}
                spellCheck={false}
                className="plugin-editor-text"
                placeholder="插件 JSON"
              />
              {editMessage && (
                <Typography.Text
                  type="danger"
                  className="plugin-inline-message"
                >
                  {editMessage}
                </Typography.Text>
              )}
              <div className="plugin-editor-actions">
                <Button
                  onClick={() => {
                    setEditFile(null);
                    setEditBuiltinId(null);
                    setEditText("");
                    setEditMessage("");
                  }}
                >
                  取消编辑
                </Button>
                <Button
                  type="primary"
                  disabled={!editText.trim()}
                  loading={pluginBusy}
                  onClick={savePluginEdit}
                >
                  保存修改
                </Button>
              </div>
            </div>
          ) : pasteOpen ? (
            <div className="plugin-editor" ref={editorRef}>
              <Typography.Text className="plugin-editor-title">
                粘贴 JSON 导入新插件
              </Typography.Text>
              <Input.TextArea
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                autoSize={{ minRows: 8, maxRows: 12 }}
                spellCheck={false}
                className="plugin-editor-text"
                placeholder="在此粘贴与桌面端相同格式的插件 JSON…"
              />
              {pasteMessage && (
                <Typography.Text
                  type="danger"
                  className="plugin-inline-message"
                >
                  {pasteMessage}
                </Typography.Text>
              )}
              <div className="plugin-editor-actions">
                <Button
                  onClick={() => {
                    setPasteOpen(false);
                    setPasteText("");
                    setPasteMessage("");
                  }}
                >
                  取消
                </Button>
                <Button
                  type="primary"
                  disabled={!pasteText.trim()}
                  loading={pluginBusy}
                  onClick={importPluginFromPaste}
                >
                  导入
                </Button>
              </div>
            </div>
          ) : null}
          {builtinList.length > 0 && (
            <div className="plugin-section">
              <Typography.Text
                type="secondary"
                className="plugin-section-title"
              >
                内置平台（{builtinList.length}）· 可编辑与导出，保存后立即生效
              </Typography.Text>
              {builtinList.map((b) => (
                <div className="plugin-row" key={b.id}>
                  <div className="plugin-row-info">
                    <Typography.Text strong>
                      {b.name}（{b.id}）{b.version ? ` v${b.version}` : ""}
                    </Typography.Text>
                    <Typography.Text
                      type="secondary"
                      className="plugin-row-sub"
                    >
                      {b.file
                        ? `文件：${b.file}${
                            b.schemaVersion === 2
                              ? ` · v2 清单${b.engine ? `（内核 ${b.engine}）` : ""}`
                              : " · v1 配置"
                          }${b.author ? ` · 作者 ${b.author}` : ""}`
                        : "使用软件内置默认 v2 基础清单"}
                    </Typography.Text>
                  </div>
                  <Space size={0}>
                    <Button
                      size="small"
                      type="link"
                      disabled={pluginBusy}
                      onClick={() => startEditBuiltin(b.id)}
                    >
                      编辑
                    </Button>
                    <Button
                      size="small"
                      type="link"
                      disabled={pluginBusy}
                      onClick={() => exportBuiltin(b.id)}
                    >
                      导出
                    </Button>
                    <Button
                      size="small"
                      type="link"
                      danger
                      disabled={pluginBusy}
                      onClick={() => setResetBuiltinId(b.id)}
                    >
                      恢复默认
                    </Button>
                  </Space>
                </div>
              ))}
            </div>
          )}
          {pluginList.length > 0 && (
            <div className="plugin-section">
              <Typography.Text
                type="secondary"
                className="plugin-section-title"
              >
                已加载的自定义插件（{pluginList.length}）
              </Typography.Text>
              {pluginList.map((p) => (
                <div className="plugin-row" key={p.file}>
                  <div className="plugin-row-info">
                    <Typography.Text strong>
                      {p.name}（{p.id}）{p.version ? ` v${p.version}` : ""}
                    </Typography.Text>
                    <Typography.Text
                      type="secondary"
                      className="plugin-row-sub"
                    >
                      文件：{p.file}
                      {p.schemaVersion === 2
                        ? ` · v2 配方${p.engine ? `（内核 ${p.engine}）` : ""}`
                        : " · v1 配方"}
                      {p.author ? ` · 作者 ${p.author}` : ""}
                    </Typography.Text>
                  </div>
                  <Space size={0}>
                    <Button
                      size="small"
                      type="link"
                      disabled={pluginBusy}
                      onClick={() => startEditPlugin(p.file)}
                    >
                      编辑
                    </Button>
                    <Button
                      size="small"
                      type="link"
                      disabled={pluginBusy}
                      onClick={() => exportPluginFile(p.file)}
                    >
                      导出
                    </Button>
                    <Button
                      size="small"
                      type="link"
                      danger
                      disabled={pluginBusy}
                      onClick={() => setRemoveFile(p.file)}
                    >
                      移除
                    </Button>
                  </Space>
                </div>
              ))}
            </div>
          )}
          {pluginErrors.length > 0 && (
            <div className="plugin-section">
              <Typography.Text
                type="warning"
                className="plugin-section-title"
              >
                {pluginErrors.length} 个插件未加载：
              </Typography.Text>
              {pluginErrors.map((item, index) => (
                <div className="plugin-row" key={item.file + "-" + index}>
                  <Typography.Text
                    type="danger"
                    className="plugin-row-info plugin-row-error"
                  >
                    {item.file}（{item.error}）
                  </Typography.Text>
                  {isEditablePluginFile(item.file) && (
                    <Space size={0}>
                      <Button
                        size="small"
                        type="link"
                        disabled={pluginBusy}
                        onClick={() => startEditPlugin(item.file)}
                      >
                        编辑
                      </Button>
                      <Button
                        size="small"
                        type="link"
                        danger
                        disabled={pluginBusy}
                        onClick={() => setRemoveFile(item.file)}
                      >
                        移除
                      </Button>
                    </Space>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>
      <Modal
        title="移除插件？"
        open={removeFile !== null}
        okText="移除"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: pluginBusy }}
        onCancel={() => setRemoveFile(null)}
        onOk={confirmRemovePlugin}
      >
        <Typography.Text>
          {`将删除插件文件「${removeFile ?? ""}」并重新加载插件列表。已创建的账号和任务会保留，但该平台在重新导入插件前无法登录或自动发布。`}
        </Typography.Text>
      </Modal>
      <Modal
        title="恢复内置平台默认配置？"
        open={resetBuiltinId !== null}
        okText="恢复默认"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: pluginBusy }}
        onCancel={() => setResetBuiltinId(null)}
        onOk={confirmResetBuiltin}
      >
        <Typography.Text>
          {(() => {
            const info = builtinList.find(
              (item) => item.id === resetBuiltinId,
            );
            const label = info
              ? `${info.name}（${info.id}）`
              : resetBuiltinId ?? "";
            const file = info?.file
              ? `配置文件「${info.file}」`
              : "配置文件";
            return `将把内置平台「${label}」的${file}恢复为软件内置的默认 v2 基础清单（publish.steps 为空，沿用内置发布引擎）；已创建的账号和任务不受影响。`;
          })()}
        </Typography.Text>
      </Modal>
      <Modal
        title="移除插件库？"
        open={removeSourceId !== null}
        okText="移除"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: pluginBusy }}
        onCancel={() => setRemoveSourceId(null)}
        onOk={confirmRemovePluginSource}
      >
        <Typography.Text>
          {(() => {
            const source = pluginSources.find(
              (item) => item.id === removeSourceId,
            );
            return `将移除插件库「${source?.name ?? removeSourceId ?? ""}」的配置，不会删除已安装到本地的插件文件；从该插件库导入的插件之后将无法再检查更新。`;
          })()}
        </Typography.Text>
      </Modal>
      <Modal
        title={`发现新版本 v${updateInfo?.latestVersion ?? ""}`}
        open={!!updateInfo}
        closable={!updateInstalling}
        maskClosable={!updateInstalling}
        keyboard={!updateInstalling}
        onCancel={() => {
          if (!updateInstalling) setUpdateInfo(null);
        }}
        footer={
          updateInstalling
            ? [
                <Button
                  key="cancel"
                  disabled={updateProgress?.phase !== "downloading"}
                  onClick={cancelUpdate}
                >
                  取消下载
                </Button>,
              ]
            : [
                <Button key="later" onClick={() => setUpdateInfo(null)}>
                  暂不更新
                </Button>,
                <Button
                  key="install"
                  type="primary"
                  disabled={!updateInfo?.downloadUrl}
                  onClick={installUpdate}
                >
                  立即更新
                </Button>,
                <Button
                  key="release"
                  type="link"
                  onClick={() => {
                    const url = updateInfo?.releaseUrl;
                    if (!url) return;
                    window.multiPublish.openUpdateUrl(url).catch((error) =>
                      message.error("打开发布页失败：" + errorText(error)),
                    );
                  }}
                >
                  打开发布页
                </Button>,
              ]
        }
      >
        {updateInfo && (
          <div className="update-dialog">
            <p>
              当前版本 v{updateInfo.currentVersion}，最新版本 v
              {updateInfo.latestVersion}
            </p>
            {updateInfo.downloadUrl && (
              <p className="update-asset">
                安装包：{updateInfo.downloadUrl.split("/").pop()}
                {updateInfo.downloadSize
                  ? `（${(updateInfo.downloadSize / 1024 / 1024).toFixed(1)} MB）`
                  : ""}
              </p>
            )}
            {updateInstalling && updateProgress && (
              <div className="update-progress">
                <Progress
                  percent={updateProgress.percent ?? 0}
                  status={
                    updateProgress.phase === "installing" ? "success" : "active"
                  }
                  showInfo={updateProgress.percent !== undefined}
                />
                <Typography.Text
                  type="secondary"
                  className="update-progress-text"
                >
                  {updateProgress.phase === "installing"
                    ? updateProgress.message ||
                      "正在启动安装程序并重启应用…"
                    : updateProgress.phase === "verifying"
                      ? "下载完成，正在校验安装包…"
                      : updateProgress.total
                        ? `正在下载安装包… ${((updateProgress.received ?? 0) / 1048576).toFixed(1)} / ${(updateProgress.total / 1048576).toFixed(1)} MB`
                        : `正在下载安装包… ${((updateProgress.received ?? 0) / 1048576).toFixed(1)} MB`}
                </Typography.Text>
              </div>
            )}
            {updateInfo.notes && (
              <pre className="update-notes">{updateInfo.notes}</pre>
            )}
            <Typography.Text type="secondary">
              {updateInstalling
                ? updateProgress?.phase === "installing"
                  ? "应用即将退出，由安装程序完成覆盖安装后自动重新启动。"
                  : "安装包正在后台下载，请保持应用运行；下载完成后会自动校验并启动安装。"
                : "点击「立即更新」会在应用内下载并自动安装，安装完成后应用自动重启；更新前请确认没有正在进行的发布任务。"}
            </Typography.Text>
          </div>
        )}
      </Modal>
    </Layout>
  );
}
function Publish({
  type,
  data,
  setData,
  platformMap,
  openTask,
}: {
  type: ContentType;
  data: AppData;
  setData: (d: AppData) => void;
  platformMap: Record<string, PlatformDefinition>;
  openTask: (task: PublishTask) => Promise<void>;
}) {
  const [section, setSection] = useState<"compose" | "records">("compose"),
    [submitting, setSubmitting] = useState(false),
    [media, setMedia] = useState<string[]>([]),
    [cover, setCover] = useState<string[]>([]),
    [coverPreview, setCoverPreview] = useState(""),
    [tags, setTags] = useState<string[]>([]),
    [tagInput, setTagInput] = useState(""),
    [declareOriginal, setDeclareOriginal] = useState(false),
    [scheduledAt, setScheduledAt] = useState<dayjs.Dayjs | null>(null),
    [form] = Form.useForm();
  const extractCoverWithTimeout = (videoPath: string) =>
    Promise.race([
      window.multiPublish.extractCover(videoPath),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("封面提取超过20秒，请重试")), 20000),
      ),
    ]);
  useEffect(() => {
    form.resetFields();
    setMedia([]);
    setCover([]);
    setCoverPreview("");
    setTags([]);
    setScheduledAt(null);
    const saved = data.accountSelections[type];
    if (data.accounts.length) {
      form.setFieldsValue({
        accountIds:
          saved === undefined
            ? data.accounts.map((account) => account.id)
            : saved.filter((id) =>
                data.accounts.some((account) => account.id === id),
              ),
      });
    }
  }, [type, data.accounts.length]);
  const saveAccountSelection = async (accountIds: string[]) => {
    form.setFieldsValue({ accountIds });
    try {
      setData(await window.multiPublish.setAccountSelection(type, accountIds));
    } catch (error) {
      message.error(
        "保存账号选择失败：" +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  };
  async function submit() {
    if (submitting) return;
    try {
      setSubmitting(true);
      const value = await form.validateFields();
      if (!media.length) {
        message.error(type === "video" ? "请选择视频文件" : "请选择图片素材");
        return;
      }
      if (scheduledAt) {
        // 抖音平台要求至少 2 小时后；并发任务排队会消耗时间（2026-11-24
        // 事故：设 11:15、抖音任务 09:18 才执行，只剩 1h57m 被平台拒绝），
        // 因此提交时要求至少 2.5 小时缓冲。
        const remain = scheduledAt.diff(dayjs(), "minute");
        if (remain < 150) {
          message.error("定时发布请选至少 2.5 小时后的时间（平台要求 2 小时，需预留任务排队时间）");
          return;
        }
        if (remain > 14 * 24 * 60) {
          message.error("定时发布时间不能超过 14 天后");
          return;
        }
      }
      const hide = message.loading("正在准备发布任务并提取封面…", 0);
      const created = await window.multiPublish.createPublish({
        type,
        title: value.title,
        description: value.description || "",
        topics: tags,
        mediaPaths: media,
        coverPath: cover[0],
        accountIds: value.accountIds,
        declareOriginal: declareOriginal || undefined,
        scheduledAt: scheduledAt ? scheduledAt.toISOString() : undefined,
      });
      hide();
      setData(created);
      message.success(
        scheduledAt
          ? "定时发布已提交，由平台在设定时间自动发布"
          : "一键发布已开始，可在发布记录查看进度",
      );
      window.multiPublish
        .autoPublish(created.drafts[0].id)
        .then(setData)
        .catch((error) => message.error(String(error)));
    } catch (error) {
      message.error(
        "创建发布任务失败：" +
          (error instanceof Error ? error.message : String(error)),
      );
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <Layout className="publish-workspace">
      <Sider width={190} theme="light" className="publish-nav">
        <button
          className={section === "compose" ? "active" : ""}
          onClick={() => setSection("compose")}
        >
          <PlusOutlined /> {type === "video" ? "新建视频发布" : "新建图文发布"}
        </button>
        <button
          className={section === "records" ? "active" : ""}
          onClick={() => setSection("records")}
        >
          <SendOutlined /> 发布记录
        </button>
      </Sider>
      <Content className="publish-content">
        {section === "compose" ? (
          <Card
            title={type === "video" ? "新建视频发布" : "新建图文发布"}
            className="publish-card"
          >
            <Form form={form} layout="vertical">
              <Form.Item
                label={type === "video" ? "视频文件" : "图片素材"}
                required
              >
                <Button
                  icon={<UploadOutlined />}
                  onClick={async () => {
                    const files = await window.multiPublish.pickFiles(
                      type === "video" ? "video" : "images",
                    );
                    setMedia(files);
                    setCover([]);
                    setCoverPreview("");
                    if (type === "video" && files[0]) {
                      const filename = files[0]
                        .split(/[\\/]/)
                        .pop()!
                        .replace(/\.[^.]+$/, "");
                      form.setFieldsValue({
                        title: filename,
                        description: filename,
                      });
                      try {
                        const generated = await extractCoverWithTimeout(
                          files[0],
                        );
                        if (generated) {
                          setCover([generated.path]);
                          setCoverPreview(generated.dataUrl);
                          message.success("已自动提取视频首帧封面");
                        }
                      } catch (error) {
                        message.error(
                          "封面提取失败：" +
                            (error instanceof Error
                              ? error.message
                              : String(error)),
                        );
                      }
                    }
                  }}
                >
                  选择本地{type === "video" ? "视频" : "图片"}
                </Button>
                {media.map((x) => (
                  <Tag
                    key={x}
                    closable
                    onClose={() => setMedia(media.filter((y) => y !== x))}
                  >
                    {x.split(/[\\/]/).pop()}
                  </Tag>
                ))}
              </Form.Item>
              <Form.Item
                name="title"
                label="标题"
                rules={[{ required: true, message: "请输入标题" }]}
              >
                <Input maxLength={80} showCount />
              </Form.Item>
              <Form.Item
                name="description"
                label={type === "video" ? "视频简介" : "正文内容"}
              >
                <Input.TextArea rows={4} />
              </Form.Item>
              <Form.Item label="话题标签">
                <Space.Compact style={{ width: "100%" }}>
                  <Input
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onPressEnter={() => {
                      const value = tagInput.trim();
                      if (value && !tags.includes(value))
                        setTags([...tags, value]);
                      setTagInput("");
                    }}
                    placeholder="输入标签后点击添加"
                  />
                  <Button
                    onClick={() => {
                      const value = tagInput.trim();
                      if (value && !tags.includes(value))
                        setTags([...tags, value]);
                      setTagInput("");
                    }}
                  >
                    添加
                  </Button>
                </Space.Compact>
                <div className="selected-tags">
                  {tags.map((tag) => (
                    <Tag
                      closable
                      key={tag}
                      onClose={() => setTags(tags.filter((x) => x !== tag))}
                    >
                      {tag}
                    </Tag>
                  ))}
                </div>
                <div className="history-tags">
                  <span>常用标签：</span>
                  {Array.from(new Set(data.drafts.flatMap((d) => d.topics)))
                    .slice(0, 20)
                    .map((tag) => (
                      <Tag
                        key={tag}
                        onClick={() => {
                          if (!tags.includes(tag)) setTags([...tags, tag]);
                        }}
                      >
                        {tag}
                      </Tag>
                    ))}
                </div>
              </Form.Item>
              {type === "video" && (
                <Form.Item label="视频封面">
                  <Space>
                    <Button
                      disabled={!media[0]}
                      onClick={async () => {
                        if (!media[0]) return;
                        const hide = message.loading("正在提取视频首帧…", 0);
                        try {
                          const generated = await extractCoverWithTimeout(
                            media[0],
                          );
                          if (generated) {
                            setCover([generated.path]);
                            setCoverPreview(generated.dataUrl);
                            message.success("首帧封面提取成功");
                          }
                        } catch (error) {
                          message.error(
                            "封面提取失败：" +
                              (error instanceof Error
                                ? error.message
                                : String(error)),
                          );
                        } finally {
                          hide();
                        }
                      }}
                    >
                      重新提取首帧
                    </Button>
                    <Button
                      onClick={async () =>
                        setCover(await window.multiPublish.pickFiles("cover"))
                      }
                    >
                      选择封面
                    </Button>
                  </Space>
                  {coverPreview && (
                    <img
                      className="cover-preview"
                      src={coverPreview}
                      alt="自动提取的视频封面"
                    />
                  )}
                  {cover[0] && <Tag>{cover[0].split(/[\\/]/).pop()}</Tag>}
                </Form.Item>
              )}
              <Form.Item label="发布账号">
                <Form.Item noStyle shouldUpdate>
                  {() => {
                    const selected = form.getFieldValue("accountIds") || [];
                    return (
                      <Checkbox
                        checked={
                          data.accounts.length > 0 &&
                          selected.length === data.accounts.length
                        }
                        indeterminate={
                          selected.length > 0 &&
                          selected.length < data.accounts.length
                        }
                        onChange={(e) =>
                          void saveAccountSelection(
                            e.target.checked
                              ? data.accounts.map((a) => a.id)
                              : [],
                          )
                        }
                      >
                        全选（记住上次选择）
                      </Checkbox>
                    );
                  }}
                </Form.Item>
                <Form.Item
                  name="accountIds"
                  noStyle
                  rules={[{ required: true, message: "请选择账号" }]}
                >
                  <Checkbox.Group
                    className="account-grid"
                    onChange={(values) =>
                      void saveAccountSelection(values as string[])
                    }
                  >
                    {data.accounts.map((a) => {
                      const p = platformMap[a.platform] ?? fallbackPlatform(a.platform);
                      return (
                        <Checkbox value={a.id} key={a.id}>
                          <i style={{ background: p.color }}>
                            {p.name.slice(0, 1)}
                          </i>
                          {a.name}
                        </Checkbox>
                      );
                    })}
                  </Checkbox.Group>
                </Form.Item>
              </Form.Item>
              <Form.Item
                noStyle
                shouldUpdate={(prev, next) => prev.accountIds !== next.accountIds}
              >
                {() => {
                  const selected: string[] =
                    form.getFieldValue("accountIds") || [];
                  const showOriginal = data.accounts
                    .filter((a) => selected.includes(a.id))
                    .some((a) => platformMap[a.platform]?.declareOriginal);
                  if (!showOriginal) return null;
                  return (
                    <Form.Item label="发布选项">
                      {showOriginal && (
                        <div>
                          <Checkbox
                            checked={declareOriginal}
                            onChange={(e) =>
                              setDeclareOriginal(e.target.checked)
                            }
                          >
                            声明原创
                          </Checkbox>
                          <Typography.Text
                            type="secondary"
                            style={{ marginLeft: 8 }}
                          >
                            勾选后在支持原创声明的平台（如抖音、小红书、视频号）发布时自动声明原创
                          </Typography.Text>
                        </div>
                      )}
                    </Form.Item>
                  );
                }}
              </Form.Item>
              <Form.Item label="定时发布">
                <Space direction="vertical" style={{ width: "100%" }}>
                  <DatePicker
                    showTime
                    format="YYYY-MM-DD HH:mm"
                    placeholder="不填则立即发布"
                    value={scheduledAt}
                    disabledDate={(d) =>
                      d && d.isBefore(dayjs(), "day")
                    }
                    disabledTime={(now) => {
                      // 抖音要求 2 小时后，任务排队会吃时间 → 禁 2.5 小时内
                      const earliest = dayjs().add(150, "minute");
                      if (!now || !now.isSame(dayjs(), "day"))
                        return { disabledHours: () => [], disabledMinutes: () => [] };
                      return {
                        disabledHours: () =>
                          Array.from({ length: 24 }, (_, h) => h).filter(
                            (h) =>
                              dayjs()
                                .hour(h)
                                .minute(0)
                                .isBefore(earliest),
                          ),
                        disabledMinutes: (hour: number) => {
                          if (hour !== earliest.hour()) return [];
                          return Array.from({ length: 60 }, (_, m) => m).filter(
                            (m) =>
                              dayjs()
                                .hour(hour)
                                .minute(m)
                                .isBefore(earliest),
                          );
                        },
                      };
                    }}
                    onChange={(v) => setScheduledAt(v)}
                    style={{ width: "100%" }}
                    allowClear
                  />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    抖音/小红书/快手/B站/头条走平台原生定时发布，由平台到点自动发布；不填则立即发布。
                    抖音要求 2 小时后/14 天内、B站 5 分钟后/15 天内；头条竖版视频不支持定时。
                    定时设置失败会明确报错，不会用错误时间或按立即发布偷偷发出。
                  </Typography.Text>
                </Space>
              </Form.Item>
              <Button
                type="primary"
                size="large"
                icon={<SendOutlined />}
                onClick={submit}
                disabled={!data.accounts.length || submitting}
                loading={submitting}
              >
                {scheduledAt ? "定时发布" : "一键发布"}
              </Button>
            </Form>
          </Card>
        ) : (
          <PublishRecords
            type={type}
            data={data}
            setData={setData}
            platformMap={platformMap}
            openTask={openTask}
          />
        )}
      </Content>
    </Layout>
  );
}
function PublishRecords({
  type,
  data,
  setData,
  platformMap,
  openTask,
}: {
  type: ContentType;
  data: AppData;
  setData: (d: AppData) => void;
  platformMap: Record<string, PlatformDefinition>;
  openTask: (task: PublishTask) => Promise<void>;
}) {
  const [detail, setDetail] = useState<PublishDraft>(),
    [failTask, setFailTask] = useState<PublishTask>(),
    [reason, setReason] = useState("");
  const drafts = useMemo(
    () => data.drafts.filter((d) => d.type === type),
    [data, type],
  );
  const tasksFor = (id: string) => data.tasks.filter((t) => t.draftId === id);
  const cols = [
    { title: type === "video" ? "视频标题" : "图文标题", dataIndex: "title" },
    {
      title: "发布记录",
      render: (_: unknown, d: PublishDraft) => {
        const ts = tasksFor(d.id),
          ok = ts.filter((t) => t.status === "success").length,
          bad = ts.filter((t) => t.status === "failed").length;
        return (
          <Space>
            <Button
              type="link"
              className="result-ok"
              onClick={() => setDetail(d)}
            >
              ✓ {ok}
            </Button>
            <Button type="link" danger onClick={() => setDetail(d)}>
              × {bad}
            </Button>
            <span className="pending-count">待处理 {ts.length - ok - bad}</span>
          </Space>
        );
      },
    },
    {
      title: "创建时间",
      dataIndex: "createdAt",
      render: (x: string) => new Date(x).toLocaleString("zh-CN"),
    },
    {
      title: "操作",
      render: (_: unknown, d: PublishDraft) => (
        <Button onClick={() => setDetail(d)}>查看详情</Button>
      ),
    },
  ];
  const detailTasks = detail ? tasksFor(detail.id) : [];
  const detailCols = [
    {
      title: "平台账号",
      width: 180,
      render: (_: unknown, t: PublishTask) => {
        const a = data.accounts.find((x) => x.id === t.accountId);
        return a
          ? (platformMap[a.platform] ?? fallbackPlatform(a.platform)).name +
              " · " +
              a.name
          : "账号已删除";
      },
    },
    {
      title: "结果",
      width: 120,
      render: (_: unknown, t: PublishTask) =>
        t.status === "success" ? (
          <Tag color="success">✓ 发布成功</Tag>
        ) : t.status === "failed" ? (
          <Tag color="error">× 发布失败</Tag>
        ) : t.status === "uploading" ? (
          <Tag color="processing">正在上传</Tag>
        ) : t.status === "publishing" ? (
          <Tag color="processing">正在发布</Tag>
        ) : t.status === "manual_required" ? (
          <Tag color="warning">需人工验证</Tag>
        ) : (
          <Tag color="warning">待处理</Tag>
        ),
    },
    {
      title: "说明/失败原因",
      dataIndex: "message",
      width: 330,
      render: (value: string) => (
        <span className="failure-message">{value}</span>
      ),
    },
    {
      title: "操作",
      width: 380,
      render: (_: unknown, t: PublishTask) => (
        <Space>
          {["success", "failed"].includes(t.status) && (
            <Button
              type="primary"
              onClick={async () =>
                setData(await window.multiPublish.retryTask(t.id))
              }
            >
              重新发布
            </Button>
          )}
          {t.status === "pending" && (
            <Button
              type="primary"
              onClick={async () =>
                setData(await window.multiPublish.retryTask(t.id))
              }
            >
              重新发布
            </Button>
          )}
          {!["success", "failed"].includes(t.status) && (
            <Button type="primary" onClick={() => openTask(t)}>
              打开发布页
            </Button>
          )}
          {!["success", "failed"].includes(t.status) && (
            <Button
              onClick={async () =>
                setData(await window.multiPublish.completeTask(t.id))
              }
            >
              标记成功
            </Button>
          )}
          {!["success", "failed"].includes(t.status) && (
            <Button
              danger
              onClick={() => {
                setFailTask(t);
                setReason("");
              }}
            >
              标记失败
            </Button>
          )}
        </Space>
      ),
    },
  ];
  return (
    <>
      <Card title="发布记录">
        <Table
          rowKey="id"
          dataSource={drafts}
          columns={cols}
          pagination={{ pageSize: 8 }}
          locale={{ emptyText: "暂无发布记录" }}
        />
      </Card>
      <Modal
        title={"发布详情：" + (detail?.title || "")}
        width={1100}
        open={!!detail}
        footer={null}
        onCancel={() => setDetail(undefined)}
      >
        <Table
          rowKey="id"
          dataSource={detailTasks}
          columns={detailCols}
          pagination={false}
          tableLayout="fixed"
          scroll={{ x: 940 }}
        />
      </Modal>
      <Modal
        title="填写发布失败原因"
        open={!!failTask}
        okText="确认失败"
        cancelText="取消"
        onCancel={() => setFailTask(undefined)}
        onOk={async () => {
          if (!failTask) return;
          setData(await window.multiPublish.failTask(failTask.id, reason));
          setFailTask(undefined);
        }}
      >
        <Input.TextArea
          rows={4}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="例如：登录过期、平台审核拦截、上传超时"
        />
      </Modal>
    </>
  );
}
export default function App() {
  return (
    <AntApp>
      <Main />
    </AntApp>
  );
}
