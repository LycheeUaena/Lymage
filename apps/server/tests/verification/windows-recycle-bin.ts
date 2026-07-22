import { execFileSync } from 'node:child_process';

export function expectInRecycleBin(sourcePath: string): void {
  const script = `
$target = [IO.Path]::GetFullPath($env:ALBUMVAULT_RECYCLE_SOURCE)
$expectedName = [IO.Path]::GetFileName($target)
$expectedParent = [IO.Path]::GetDirectoryName($target)
$bin = (New-Object -ComObject Shell.Application).Namespace(10)
foreach ($item in $bin.Items()) {
  $deletedFrom = $item.ExtendedProperty('System.Recycle.DeletedFrom')
  if ($item.Name -eq $expectedName -and $deletedFrom -and
      [IO.Path]::GetFullPath($deletedFrom) -eq $expectedParent) {
    exit 0
  }
}
exit 1
`;

  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, ALBUMVAULT_RECYCLE_SOURCE: sourcePath },
      stdio: 'ignore',
    });
  } catch (error) {
    throw new Error('Source was not found in the current user recycle bin: ' + sourcePath, {
      cause: error,
    });
  }
}
