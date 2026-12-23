import { Alert, Button, Card, Space, Table, Tag, Typography } from "antd";
import type { TableColumnsType } from "antd";
import { ReloadOutlined } from "@ant-design/icons";
import {
  describePageVersionChange,
  type PageVersionItem,
  type PageVersionReport,
  type PageVersionStatus,
} from "../../shared/page-versions";

const statusMeta: Record<
  PageVersionStatus,
  { label: string; color: string }
> = {
  aligned: { label: "已对齐", color: "success" },
  changed: { label: "检测到改版", color: "error" },
  unavailable: { label: "本次检测失败", color: "warning" },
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
    width: 210,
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
    title: "官方页面版号基线",
    width: 230,
    render: (_: unknown, item: PageVersionItem) => (
      <div className="page-version-cell">
        {item.spec.markers.map((marker) => (
          <div key={marker.label}>
            <Typography.Text type="secondary">{marker.label}</Typography.Text>
            <div>
              <Typography.Text code>{marker.expected}</Typography.Text>
            </div>
          </div>
        ))}
        <Typography.Text type="secondary" className="page-version-note">
          对齐日期 {item.spec.alignedAt} · 程序 v{item.spec.alignedAppVersion}
        </Typography.Text>
      </div>
    ),
  },
  {
    title: "适配版本",
    width: 88,
    render: (_: unknown, item: PageVersionItem) => (
      <Typography.Text code>v{item.spec.adapterVersion}</Typography.Text>
    ),
  },
  {
    title: "最近检测",
    render: (_: unknown, item: PageVersionItem) => {
      const status = statusOf(item);
      const observation = item.observation;
      const meta = statusMeta[status];
      return (
        <div className="page-version-cell">
          <Space size={6} wrap>
            <Tag color={meta.color}>{meta.label}</Tag>
            {observation && (
              <Typography.Text type="secondary" className="page-version-time">
                {formatTime(observation.checkedAt)}
              </Typography.Text>
            )}
          </Space>
          {status === "changed" && (
            <Typography.Text type="danger" className="page-version-detail">
              {describePageVersionChange(item)}
            </Typography.Text>
          )}
          {status === "aligned" &&
            observation?.markers.map((marker) => (
              <Typography.Text
                key={marker.label}
                type="secondary"
                className="page-version-detail"
              >
                {marker.label}：<Typography.Text code>{marker.observed}</Typography.Text>
              </Typography.Text>
            ))}
          {observation?.pageTitle && (
            <Typography.Text type="secondary" className="page-version-detail">
              页面标题：{observation.pageTitle}
            </Typography.Text>
          )}
          {observation?.error && (
            <Typography.Text type="warning" className="page-version-detail">
              检测失败原因：{observation.error}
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
  const counts = items.reduce<Record<PageVersionStatus, number>>(
    (acc, item) => {
      acc[statusOf(item)] += 1;
      return acc;
    },
    { aligned: 0, changed: 0, unavailable: 0, unknown: 0 },
  );
  return (
    <div className="page-versions">
      <div className="page-versions-head">
        <div>
          <Typography.Title level={4} className="page-versions-title">
            页面版本对照
          </Typography.Title>
          <Typography.Text type="secondary">
            记录各平台官方发布页/管理页的改版版号基线（适配版本
            + 对齐时程序版本），程序启动后会自动抓取官方页面版号比对；
            一旦官方版号变化或找不到版号标记，会在这里和系统通知中提示改版。
          </Typography.Text>
          <div className="page-versions-meta">
            <Typography.Text type="secondary">
              最近检查：{formatTime(report?.checkedAt)} · 共 {items.length}{" "}
              个页面：已对齐 {counts.aligned}，检测到改版 {counts.changed}，
              本次检测失败 {counts.unavailable}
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
          立即检查
        </Button>
      </div>
      {changed.length > 0 && (
        <Alert
          className="page-versions-alert"
          type="warning"
          showIcon
          message={`检测到 ${changed.length} 个平台官方页面可能已改版，自动发布适配可能需要更新`}
          description={
            <ul>
              {changed.map((item) => (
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
