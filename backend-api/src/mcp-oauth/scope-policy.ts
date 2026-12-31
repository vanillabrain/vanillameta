import type { RouteCapability } from '../auth/route-capabilities';
import { McpScope } from './config';

/**
 * What each OAuth scope allows, in one place.
 *
 * `kind` is how the consent screen groups and defaults a scope: only `read` is selected by default,
 * `write` and `delete` start unchecked. `capability` is the account's grade capability the scope
 * needs (enterprise/role-capabilities): a connection acts with the account's own rights, so a scope
 * the user approved is a ceiling and the grade is a second one.
 *
 * The report write scopes' capability is enforced by `McpReportService.assertGrade`, the dashboard
 * scopes' by `McpDashboardService` on every call. Membership is checked on every call by
 * `McpOAuthService.revalidate`. The other read scopes carry `read` so the table is complete.
 *
 * The record is exhaustive on purpose. A scope added to `McpScope` without an entry here does not
 * compile, so a new scope can neither skip the grade check nor be selected by default by accident.
 * A scope whose meaning later grows (a wider write, a publish) is a new scope name: approved grants
 * are not asked again, so widening an existing one would widen every connection already made.
 */
export type McpScopeKind = 'read' | 'write' | 'delete';

export const MCP_SCOPE_POLICY: Readonly<
  Record<McpScope, { kind: McpScopeKind; capability: RouteCapability }>
> = {
  'sources:read': { kind: 'read', capability: 'read' },
  'documents:read': { kind: 'read', capability: 'read' },
  'reports:read': { kind: 'read', capability: 'read' },
  'comments:read': { kind: 'read', capability: 'read' },
  'comments:write': { kind: 'write', capability: 'comment' },
  // Resolving is its own grant, so a connection with comments:write alone gets no resolve tool.
  'comments:resolve': { kind: 'write', capability: 'comment' },
  'suggestions:write': { kind: 'write', capability: 'comment' },
  'shares:write': { kind: 'write', capability: 'share' },
  'dashboards:read': { kind: 'read', capability: 'read' },
  'dashboards:write': { kind: 'write', capability: 'write' },
  // Deleting is a `write` capability, as the HTTP delete route is.
  'dashboards:delete': { kind: 'delete', capability: 'write' },
  'artifacts:read': { kind: 'read', capability: 'read' },
  // Creating, updating and deleting one's own AI artifacts, enforced in mcp-server's artifact writes.
  'artifacts:write': { kind: 'write', capability: 'write' },
  // What teammates shared, and the comments on any artifact one can open. Not part of artifacts:read,
  // so a connection approved for the user's own artifacts does not start reading other people's.
  'artifacts:read-shared': { kind: 'read', capability: 'read' },
  'artifacts:share': { kind: 'write', capability: 'share' },
  // Bringing back an earlier revision, which may hold what was removed before sharing.
  'artifacts:restore': { kind: 'write', capability: 'write' },
  // Sending files from the user's computer to one's own artifacts, which artifacts:write never did.
  'artifacts:images': { kind: 'write', capability: 'write' },
  // Making a teammate's artifact one's own. Its owner is told who did it.
  'artifacts:copy': { kind: 'write', capability: 'write' },
  // Numbers of the company reach the AI, which no artifact scope lets happen. An admin's setting is read as well.
  'week-reports:read': { kind: 'read', capability: 'read' },
  // Keeps the number of a week in an artifact, for everyone it is shared with, in place of an earlier one.
  'week-reports:write': { kind: 'write', capability: 'write' },
};

/** The scopes of the dashboard tools: `McpScope` members, so the one table above covers them. */
export type DashboardScope = Extract<McpScope, `dashboards:${string}`>;

export const mcpScopeKind = (scope: McpScope): McpScopeKind => MCP_SCOPE_POLICY[scope].kind;

/** The kind of every scope in the list, for the consent screen. */
export function mcpScopeKinds(scopes: readonly McpScope[]): Record<string, McpScopeKind> {
  return Object.fromEntries(scopes.map(scope => [scope, mcpScopeKind(scope)]));
}
