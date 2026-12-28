import { existsSync, realpathSync } from 'node:fs';
import type { Context } from '@deepseek-ai/cordis';

export type MemoryArchiveScope = 'home' | 'workspace';
export const validArchiveScope = (value: unknown): value is MemoryArchiveScope => value === 'home' || value === 'workspace';

interface Workspace { path?: string; defaultEnvironmentId?: string; sessionIds: readonly string[] }
interface WorkspaceRegistry { list(): Workspace[]; environments?: { mainDirectory(id: string): string } }
const workspaceRegistry = (ctx: Context) => ctx.get('workspaceRegistry') as WorkspaceRegistry | undefined;
/** Reads a workspace's main directory across DSH 0.2/0.3 (`workspace.path`) and 0.4+ (`environments.mainDirectory`). */
function workspacePath(registry: WorkspaceRegistry, workspace: Workspace): string | undefined {
  if (typeof workspace.path === 'string') return workspace.path;
  if (workspace.defaultEnvironmentId === undefined || typeof registry.environments?.mainDirectory !== 'function') return undefined;
  return registry.environments.mainDirectory(workspace.defaultEnvironmentId);
}
/** Native resolution canonicalizes case on Windows, as the host's registry does. */
export const canonicalPath = (path: string) => existsSync(path) ? realpathSync.native(path) : path;
type WorkspaceMembership = (id: string, requireRegistry?: boolean) => boolean;

/**
 * Whose conversations her archive keeps: her home, or every session of her room's workspace. The room is found by
 * its path, as for her world's reach: a home moved in from an older workspace stays listed there too, and that
 * workspace must not become hers. Workspace membership comes from the host, never a preset or a display name.
 */
export function createArchiveSelection(scope: MemoryArchiveScope, isHome: (id: string) => boolean, inWorkspace: WorkspaceMembership): (id: string) => boolean {
  return id => (scope !== 'home' || isHome(id)) && inWorkspace(id, true);
}

/**
 * Whether a session is in her room's workspace. Found by the room's path only, so a home recorded elsewhere cannot
 * pull another workspace in; nothing is while the host keeps no workspaces (or has not started them yet).
 */
export function createWorkspaceMembership(ctx: Context, roomDir: string, rooms?: () => Iterable<string>): WorkspaceMembership {
  return (id, requireRegistry = false) => {
    const registry = workspaceRegistry(ctx);
    const all = registry?.list();
    if (!registry || !all) {
      if (requireRegistry) throw new Error('工作区归档需要宿主工作区服务');
      return false;
    }
    const path = canonicalPath(roomDir);
    if (!all.find(workspace => workspacePath(registry, workspace) === path)?.sessionIds.includes(id)) return false;
    return !rooms || !Array.from(rooms()).some(other => {
      if (other === roomDir) return false;
      const otherPath = canonicalPath(other);
      return otherPath === path || all.some(workspace => workspacePath(registry, workspace) === otherPath && workspace.sessionIds.includes(id));
    });
  };
}
