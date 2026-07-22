export const TRASH_UNAVAILABLE_REASON = '当前媒体库暂时无法使用系统回收站。';

export function trashCapabilityDto(capability: string): {
  canTrash: boolean;
  trashUnavailableReason: string | null;
} {
  const canTrash = capability === 'available' || capability === 'direct';
  return {
    canTrash,
    trashUnavailableReason: canTrash ? null : TRASH_UNAVAILABLE_REASON,
  };
}
