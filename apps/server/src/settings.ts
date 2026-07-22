import { eq, type AlbumVaultDatabase } from '@albumvault/db';
import { appSetting } from '@albumvault/db/schema';
import type { AppSettings, AppSettingsPatch } from '@albumvault/contracts';

export interface SettingsService {
  get(): AppSettings;
  update(patch: AppSettingsPatch): AppSettings;
}

export function createSettingsService(
  db: AlbumVaultDatabase,
  onSmartCoverChange?: (enabled: boolean) => void,
): SettingsService {
  const read = (): AppSettings => {
    const row = db.select().from(appSetting).where(eq(appSetting.id, 1)).get();
    return { smartFolderCoversEnabled: Boolean(row?.smartFolderCoversEnabled) };
  };

  return {
    get: read,
    update(patch) {
      const previous = read();
      const enabled = patch.smartFolderCoversEnabled ?? previous.smartFolderCoversEnabled;
      db.insert(appSetting)
        .values({
          id: 1,
          smartFolderCoversEnabled: enabled ? 1 : 0,
          updatedAt: new Date().toISOString(),
        })
        .onConflictDoUpdate({
          target: appSetting.id,
          set: { smartFolderCoversEnabled: enabled ? 1 : 0, updatedAt: new Date().toISOString() },
        })
        .run();
      if (enabled !== previous.smartFolderCoversEnabled) onSmartCoverChange?.(enabled);
      return read();
    },
  };
}
