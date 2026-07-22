import { spawn } from 'node:child_process';

export interface ExplorerLauncher {
  launch(command: string, args: string[]): void;
}

export function revealInWindowsExplorer(
  sourcePath: string,
  launcher: ExplorerLauncher = { launch: defaultLaunch },
): void {
  // Explorer handles virtual/CloudDrive files more reliably with one quoted
  // /select argument instead of separate arguments.
  launcher.launch('explorer.exe', [`/select,"${sourcePath.replaceAll('"', '')}"`]);
}

function defaultLaunch(command: string, args: string[]): void {
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}
