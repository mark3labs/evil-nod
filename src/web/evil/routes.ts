export const sections = [
  { path: '/evil-settings', label: 'General' },
  { path: '/evil-settings/permissions', label: 'Permissions' },
  { path: '/evil-settings/apps', label: 'Apps' },
  { path: '/evil-settings/history', label: 'History' },
] as const;

export function evilSection(path: string) {
  return sections.find((section) => section.path === path);
}
