import {
  COMMON_KEYWORDS,
  PLATFORM_KEYWORDS,
  keywordExactRegexSource,
  keywordRegexSource,
} from "../shared/keywords.ts";

const overrides = new Map<string, Record<string, string[]>>();

/** 设置某个平台的关键词覆盖（空对象/未写分组回退默认） */
export function setKeywordOverrides(
  platform: string,
  map: Record<string, string[]> | undefined,
): void {
  if (!map || !Object.keys(map).length) {
    overrides.delete(platform);
    return;
  }
  const next: Record<string, string[]> = {};
  for (const [key, words] of Object.entries(map)) {
    if (Array.isArray(words) && words.length) next[key] = [...words];
  }
  if (Object.keys(next).length) overrides.set(platform, next);
  else overrides.delete(platform);
}

/** 清空全部运行时覆盖（重新读取插件目录前调用） */
export function clearKeywordOverrides(): void {
  overrides.clear();
}

/** 读取平台某分组的生效词表：覆盖值 → 平台默认 → 通用默认 */
export function getKeywords(platform: string, key: string): string[] {
  const override = overrides.get(platform)?.[key];
  if (override?.length) return [...override];
  const platformDefault = PLATFORM_KEYWORDS[platform]?.[key];
  if (platformDefault?.length) return [...platformDefault];
  return [...(COMMON_KEYWORDS[key] ?? [])];
}

/** 生效词表的正则选择源码（转义后以 | 连接，供 new RegExp 使用） */
export function getKeywordSource(platform: string, key: string): string {
  return keywordRegexSource(getKeywords(platform, key));
}

/** 生效词表的精确匹配正则源码（^(?:...)$） */
export function getKeywordExactSource(platform: string, key: string): string {
  return keywordExactRegexSource(getKeywords(platform, key));
}

/** 生效词表构造的普通正则 */
export function getKeywordRegex(
  platform: string,
  key: string,
  flags = "",
): RegExp {
  return new RegExp(getKeywordSource(platform, key), flags);
}

/** 生效词表构造的精确匹配正则 */
export function getKeywordExactRegex(
  platform: string,
  key: string,
  flags = "",
): RegExp {
  return new RegExp(getKeywordExactSource(platform, key), flags);
}

/** 文本是否包含平台某分组的任一词（区分大小写的字面包含） */
export function hasKeyword(
  platform: string,
  key: string,
  text: string,
): boolean {
  return getKeywords(platform, key).some((word) => text.includes(word));
}

/** 文本是否包含平台某分组的任一词（忽略大小写） */
export function hasKeywordIgnoreCase(
  platform: string,
  key: string,
  text: string,
): boolean {
  const lower = text.toLowerCase();
  return getKeywords(platform, key).some((word) =>
    lower.includes(word.toLowerCase()),
  );
}
