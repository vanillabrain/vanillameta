import { roleAllows } from '../enterprise/role-capabilities';
import { MCP_SCOPES } from './config';
import { MCP_SCOPE_POLICY, mcpScopeKind, mcpScopeKinds } from './scope-policy';

/**
 * The expected table is written out by hand. Deriving it from MCP_SCOPE_POLICY would make the test
 * agree with whatever the policy says, including a scope that quietly lost its grade check.
 */
const EXPECTED = {
  'sources:read': { kind: 'read', capability: 'read' },
  'documents:read': { kind: 'read', capability: 'read' },
  'reports:read': { kind: 'read', capability: 'read' },
  'comments:read': { kind: 'read', capability: 'read' },
  'comments:write': { kind: 'write', capability: 'comment' },
  'comments:resolve': { kind: 'write', capability: 'comment' },
  'suggestions:write': { kind: 'write', capability: 'comment' },
  'shares:write': { kind: 'write', capability: 'share' },
  'dashboards:read': { kind: 'read', capability: 'read' },
  'dashboards:write': { kind: 'write', capability: 'write' },
  // Deleting needs what the HTTP delete route needs.
  'dashboards:delete': { kind: 'delete', capability: 'write' },
  'artifacts:read': { kind: 'read', capability: 'read' },
  // One scope creates, updates and deletes the caller's own AI artifacts, as the HTTP routes do.
  'artifacts:write': { kind: 'write', capability: 'write' },
  'artifacts:read-shared': { kind: 'read', capability: 'read' },
  'artifacts:share': { kind: 'write', capability: 'share' },
  'artifacts:restore': { kind: 'write', capability: 'write' },
  'artifacts:images': { kind: 'write', capability: 'write' },
  'artifacts:copy': { kind: 'write', capability: 'write' },
  'week-reports:read': { kind: 'read', capability: 'read' },
  'week-reports:write': { kind: 'write', capability: 'write' },
} as const;

describe('MCP scope policy', () => {
  it('has exactly the scopes the server knows, each with a kind and a grade capability', () => {
    expect(Object.keys(MCP_SCOPE_POLICY).sort()).toEqual([...MCP_SCOPES].sort());
    expect(MCP_SCOPE_POLICY).toEqual(EXPECTED);
  });

  it('gives a read kind only to scopes that need no more than read, and every other kind a real capability', () => {
    // The consent screen defaults by kind, so a scope that changes data must not be classed as a read.
    for (const scope of MCP_SCOPES) {
      const { kind, capability } = MCP_SCOPE_POLICY[scope];
      if (kind === 'read') expect(capability).toBe('read');
      else expect(['comment', 'write', 'share', 'publish', 'export']).toContain(capability);
    }
  });

  it('keeps a viewer away from sharing and lets only the grades that may do it use a scope', () => {
    const viewer = (scope: (typeof MCP_SCOPES)[number]) =>
      roleAllows('viewer', MCP_SCOPE_POLICY[scope].capability);
    expect(viewer('sources:read')).toBe(true);
    expect(viewer('comments:write')).toBe(true);
    expect(viewer('shares:write')).toBe(false);
    expect(roleAllows('contributor', MCP_SCOPE_POLICY['shares:write'].capability)).toBe(false);
    expect(roleAllows('editor', MCP_SCOPE_POLICY['shares:write'].capability)).toBe(true);
  });

  it('lets a viewer read dashboards but neither change nor delete them', () => {
    const may = (role: Parameters<typeof roleAllows>[0], scope: (typeof MCP_SCOPES)[number]) =>
      roleAllows(role, MCP_SCOPE_POLICY[scope].capability);
    expect(may('viewer', 'dashboards:read')).toBe(true);
    for (const scope of ['dashboards:write', 'dashboards:delete'] as const) {
      expect(may('viewer', scope)).toBe(false);
      expect(may('contributor', scope)).toBe(true);
    }
  });

  it('reports the kind of each requested scope for the consent screen', () => {
    expect(mcpScopeKind('shares:write')).toBe('write');
    expect(mcpScopeKinds(['sources:read', 'comments:write'])).toEqual({
      'sources:read': 'read',
      'comments:write': 'write',
    });
  });
});
