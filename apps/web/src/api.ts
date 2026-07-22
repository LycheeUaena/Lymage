export interface ApiErrorBody {
  code?: string;
  message?: string;
  requestId?: string;
}

const ERROR_MESSAGES: Record<string, string> = {
  AUTH_REQUIRED: '请先登录后再继续访问',
  INVALID_CREDENTIALS: '用户名或密码错误',
  AUTH_NOT_CONFIGURED: '服务端尚未配置局域网登录账号',
  TOO_MANY_ATTEMPTS: '登录尝试过于频繁，请稍后再试',
  LOCAL_ACCESS_REQUIRED: '媒体库管理只能在运行 Lymage 的电脑上操作',
  FOLDER_NOT_LEAF: '此文件夹仍包含子文件夹，不能整体删除',
  DIRECTORY_NOT_ACCESSIBLE: '无法访问这个文件夹',
  PATH_NOT_DIRECTORY: '选择的路径不是文件夹',
  SYMBOLIC_LINK_UNSUPPORTED: '暂不支持选择符号链接文件夹',
  NOT_FOUND: '请求的内容不存在或已不可用',
  VALIDATION_ERROR: '提交的内容不符合要求',
  CONFLICT: '当前状态不允许执行此操作',
  SOURCE_MISSING: '源文件或文件夹已经不存在',
  PERMISSION_DENIED: '没有权限执行此操作',
  TRASH_UNAVAILABLE: '系统回收站当前不可用',
};

export function chineseError(code: string): string {
  return ERROR_MESSAGES[code] ?? '操作失败，请稍后重试';
}

export function formatApiError(body: ApiErrorBody, status: number): string {
  const message = body.code
    ? chineseError(body.code)
    : (body.message ?? `请求失败（${String(status)}）`);
  return body.requestId ? `${message}（请求编号：${body.requestId}）` : message;
}

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1${path}`, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as ApiErrorBody;
    if (body.code === 'AUTH_REQUIRED' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('albumvault-auth-required'));
    }
    throw new Error(formatApiError(body, response.status));
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
