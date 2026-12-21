export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 将 ISO 时间转成平台通用的本地 "YYYY-MM-DD HH:mm" 字符串 */
export const formatScheduleTime = (scheduledAt: string) => {
  const target = new Date(scheduledAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    target.getFullYear() +
    "-" +
    pad(target.getMonth() + 1) +
    "-" +
    pad(target.getDate()) +
    " " +
    pad(target.getHours()) +
    ":" +
    pad(target.getMinutes())
  );
};
