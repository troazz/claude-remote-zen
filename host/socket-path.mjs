import os from 'node:os';
import path from 'node:path';

// XDG_RUNTIME_DIR is per-user and mode 0700; the socket itself is chmod 0600.
const dir = process.env.XDG_RUNTIME_DIR || path.join(os.tmpdir(), `zen-claude-${process.getuid()}`);
export const SOCKET_PATH = path.join(dir, 'zen-claude.sock');
