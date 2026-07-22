import { describe, expect, it, vi } from 'vitest';
import { revealInWindowsExplorer } from './windows-reveal.js';

describe('Windows Explorer reveal', () => {
  it('passes the private source path only to the local launcher', () => {
    const launch = vi.fn();
    revealInWindowsExplorer('C:\\Photos\\image.jpg', { launch });
    expect(launch).toHaveBeenCalledWith('explorer.exe', ['/select,"C:\\Photos\\image.jpg"']);
  });
});
