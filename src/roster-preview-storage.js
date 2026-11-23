const prefix = 'rd-nexus:roster-preview';

export const rosterPreviewKey = username => `${prefix}:${username}`;

export function clearRosterPreviews(username) {
  const keep = username ? rosterPreviewKey(username) : null;
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key !== keep && (key === prefix || key?.startsWith(`${prefix}:`))) sessionStorage.removeItem(key);
    }
  } catch { /* 浏览器禁止暂存时仍可正常预览。 */ }
}
