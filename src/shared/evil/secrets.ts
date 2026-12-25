export type ApiSecret = {
  id: string;
  version: string;
  name: string;
  origin: string;
  header: string;
  bearer: boolean;
};

export function validPath(path: string) {
  if (path.length > 1024 || !/^\/(?!\/)[!-~]*$/.test(path) || /[#\\]/.test(path)) return false;
  try {
    const pathname = path.split('?', 1)[0];
    return (
      !/%(?:2f|3f|23|25)/i.test(pathname) &&
      !/(?:^|\/)\.{1,2}(?:\/|$)/.test(decodeURIComponent(pathname)) &&
      !/[\p{Cc}\\]/u.test(decodeURIComponent(path))
    );
  } catch {
    return false;
  }
}
