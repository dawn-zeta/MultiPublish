import { Alert, Button, Space, Table, Tag, Typography } from "antd";
import type { TableColumnsType } from "antd";
import {
  ReloadOutlined,
} from "@ant-design/icons";
import {
  describePageVersionBuild,
  describePageVersionChange,
  type PageVersionItem,
  type PageVersionReport,
  type PageVersionStatus,
} from "../../shared/page-versions";

const statusMeta: Record<
  PageVersionStatus,
  { label: string; color: string }
> = {
  aligned: { label: "元素一致", color: "success" },
  suspect: { label: "疑似改版（待确认）", color: "warning" },
  changed: { label: "检测到改版", color: "error" },
  unavailable: { label: "未做元素验真", color: "default" },
  unknown: { label: "尚未检测", color: "default" },
};

const formatTime = (iso?: string) => {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("zh-CN");
};

const statusOf = (item: PageVersionItem): PageVersionStatus =>
  item.observation?.status ?? "unknown";

const columns: TableColumnsType<PageVersionItem> = [
  {
    title: "平台",
    width: 96,
    render: (_: unknown, item: PageVersionItem) => (
      <Typography.Text strong>{item.spec.platformName}</Typography.Text>
    ),
  },
  {
    title: "页面",
    width: 200,
    render: (_: unknown, item: PageVersionItem) => (
      <div className="page-version-cell">
        <b>{item.spec.pageName}</b>
        <Typography.Text type="secondary" className="page-version-url">
          {item.spec.url}
        </Typography.Text>
        <Typography.Text type="secondary" className="page-version-note">
          {item.spec.notes}
        </Typography.Text>
      </div>
    ),
  },
  {
    title: "关键元素基线",
    width: 230,
    render: (_: unknown, item: PageVersionItem) => (
      <div className="page-version-cell">
        {item.spec.controls.map((control) => (
          <div key={control.label}>
            <Typography.Text code>{control.label}</Typography.Text>
            {control.required === false ? (
              <Typography.Text type="secondary">（可选）</Typography.Text>
            ) : (
              <Typography.Text type="danger">（必查）</Typography.Text>
            )}
          </div>
        ))}
        <Typography.Text type="secondary" className="page-version-note">
          对齐日期 {item.spec.alignedAt} · 适配 v{item.spec.adapterVersion} ·
          程序 v{item.spec.alignedAppVersion}
        </Typography.Text>
      </div>
    ),
  },
  {
    title: "验真结果",
    render: (_: unknown, item: PageVersionItem) => {
      const status = statusOf(item);
      const observation = item.observation;
      const meta = statusMeta[status];
      return (
        <div className="page-version-cell">
          <Space size={6} wrap>
            <Tag color={meta.color}>{meta.label}</Tag>
            {observation?.buildChanged && (
              <Tag color="blue">官方发了新版号</Tag>
            )}
            {observation && (
              <Typography.Text type="secondary" className="page-version-time">
                {formatTime(observation.checkedAt)}
              </Typography.Text>
            )}
          </Space>
          {(status === "changed" || status === "suspect") && (
            <Typography.Text
              type={status === "changed" ? "danger" : "warning"}
              className="page-version-detail"
            >
              {describePageVersionChange(item)}
            </Typography.Text>
          )}
          {observation?.controls.map((control) => (
            <div key={control.label}>
              <Typography.Text
                type={control.found ? "secondary" : control.required ? "danger" : "warning"}
                className="page-version-detail"
              >
                {control.found ? "✓" : "✗"} {control.label}
                {control.found && control.evidence
                  ? "（" + control.evidence + "）"
                  : ""}
              </Typography.Text>
            </div>
          ))}
          {observation && (
            <Typography.Text type="secondary" className="page-version-detail">
              版号参考：{describePageVersionBuild(item)}
            </Typography.Text>
          )}
          {observation?.pageTitle && (
            <Typography.Text type="secondary" className="page-version-detail">
              页面标题：{observation.pageTitle}
            </Typography.Text>
          )}
          {observation?.error && (
            <Typography.Text type="warning" className="page-version-detail">
              未验真原因：{observation.error}
            </Typography.Text>
          )}
        </div>
      );
    },
  },
];

export default function PageVersionsView({
  report,
  checking,
  onCheck,
}: {
  report: PageVersionReport | null;
  checking: boolean;
  onCheck: () => void;
}) {
  const items = report?.items ?? [];
  const changed = report?.changed ?? [];
  const suspect = report?.suspect ?? [];
  const counts = items.reduce<Record<PageVersionStatus, number>>(
    (acc, item) => {
      acc[statusOf(item)] += 1;
      return acc;
    },
    { aligned: 0, suspect: 0, changed: 0, unavailable: 0, unknown: 0 },
  );
  return (
    <div className="page-versions">
      <div className="page-versions-head">
        <div>
          <Typography.Title level={4} className="page-versions-title">
            页面版本对照
          </Typography.Title>
          <Typography.Text type="secondary">
            用各平台已登录账号的会话打开官方页面，逐个核对自动发布真正依赖的页面元素；
            必查元素都能定位到就算一致。标注（可选）的是选中文件、列表有数据之后才渲染的参考项，
            未命中不参与改版判定。官方只更新构建号或灰度换脚本不会提示改版，
            只有连续两次定位不到必查元素才提示改版。未登录的平台只更新版号信息。
          </Typography.Text>
          <div className="page-versions-meta">
            <Typography.Text type="secondary">
              最近检查：{formatTime(report?.checkedAt)} · 共 {items.length}{" "}
              个页面：元素一致 {counts.aligned}，检测到改版 {counts.changed}
              {counts.suspect > 0 ? `，待确认 ${counts.suspect}` : ""}
              {counts.unavailable > 0
                ? `，未做元素验真 ${counts.unavailable}`
                : ""}
              {counts.unknown > 0 ? `，尚未检测 ${counts.unknown}` : ""}
            </Typography.Text>
          </div>
        </div>
        <Button
          type="primary"
          icon={<ReloadOutlined />}
          loading={checking}
          onClick={onCheck}
        >
          立即验真
        </Button>
      </div>
      {changed.length > 0 && (
        <Alert
          className="page-versions-alert"
          type="error"
          showIcon
          message={`检测到 ${changed.length} 个平台页面元素变化，自动发布适配可能需要更新`}
          description={
            <ul>
              {changed.map((item) => (
                <li key={item.key}>{describePageVersionChange(item)}</li>
              ))}
            </ul>
          }
        />
      )}
      {suspect.length > 0 && (
        <Alert
          className="page-versions-alert"
          type="warning"
          showIcon
          message={`${suspect.length} 个页面首次未命中关键元素，再检测一次确认后才会判定改版`}
          description={
            <ul>
              {suspect.map((item) => (
                <li key={item.key}>{describePageVersionChange(item)}</li>
              ))}
            </ul>
          }
        />
      )}
      <Table<PageVersionItem>
        className="page-versions-table"
        rowKey="key"
        size="small"
        dataSource={items}
        columns={columns}
        pagination={false}
        locale={{ emptyText: "正在读取页面版本信息" }}
      />
    </div>
  );
}
