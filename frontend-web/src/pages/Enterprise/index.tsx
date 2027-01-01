import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { Search, UserPlus } from 'lucide-react';
import { Monogram, Pill, SettingsCard, SettingsPage, SettingsSection, StatTile } from '@/components/settings/SettingsPage';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { TextField } from '@/components/ui/text-field';
import { cn } from '@/lib/utils';
import {
  EnterpriseApiError,
  EnterpriseContext,
  EnterpriseMember,
  ENROLLMENT_CODE_PATTERN,
  MAX_ENROLLMENT_CODE_LENGTH,
  MAX_ORGANIZATION_NAME_LENGTH,
  MAX_TEAM_LENGTH,
  MAX_USER_ID_LENGTH,
  createOrganization,
  createEnrollment,
  enterpriseError,
  fetchContext,
  fetchMembers,
  addMember,
  revokeEnrollment,
  updateMember,
} from '@/api/enterpriseService';
import { SettingsMenuContext } from '@/layouts/Settings';
import AiArtifactShares from './AiArtifactShares';
import Classifications from './Classifications';
import CompanySettings from './CompanySettings';
import Groups from './Groups';
import HandoverProposal from './HandoverProposal';
import MemberLinkLossNotice, { linkLossOf, mayPublish } from './MemberLinkLossNotice';
import Notifications from './Notifications';
import ReceivedDashboards from './ReceivedDashboards';
import ResourcePolicies from './ResourcePolicies';
import StaffDeparture from './StaffDeparture';
import StaffDepartureImpact from './StaffDepartureImpact';
import StaffTransfer from './StaffTransfer';

const ORGANIZATION_ID_PATTERN = /^[1-9][0-9]{0,18}$/;

type EditEntry = { member: EnterpriseMember; team: string; role: EnterpriseMember['role']; active: boolean };

const ROLE_LABELS: Record<EnterpriseMember['role'], string> = {
  admin: 'admin (관리자)',
  editor: 'editor (편집자)',
  contributor: 'contributor (기여자)',
  viewer: 'viewer (열람자)',
  member: 'member (구성원)',
};
const roleLabel = (role: EnterpriseMember['role']) => ROLE_LABELS[role] ?? 'member (구성원)';
const GRADES = ['admin', 'editor', 'contributor', 'viewer'] as const;

/** The four grades. The legacy `member` is offered only while a member still holds it, so it is not chosen for a new one. */
const RoleOptions = ({ legacy = false }: { legacy?: boolean }) => (
  <>
    {legacy && <option value="member">{ROLE_LABELS.member}</option>}
    {GRADES.map(grade => (
      <option key={grade} value={grade}>
        {ROLE_LABELS[grade]}
      </option>
    ))}
  </>
);
const activeLabel = (active: boolean) => (active ? '활성' : '비활성');

/** As the role reads in a list, where the English name of the grade is not needed. */
const ROLE_NAMES: Record<EnterpriseMember['role'], string> = {
  admin: '관리자',
  editor: '편집자',
  contributor: '기여자',
  viewer: '열람자',
  member: '구성원',
};

type Reader = 'anyone' | 'member' | 'admin';
const SECTIONS: Record<string, { title: string; description: string; reader: Reader }> = {
  overview: { title: '조직', description: '내가 속한 조직과 그 조직의 설정입니다.', reader: 'anyone' },
  members: {
    title: '직원',
    description: '조직에 속한 사람과 역할을 관리합니다. 바꾼 내용은 확인한 뒤에만 저장됩니다.',
    reader: 'admin',
  },
  groups: {
    title: '그룹',
    description: '여러 사람에게 권한을 한 번에 주려면 그룹으로 묶습니다.',
    reader: 'admin',
  },
  access: {
    title: '자원 권한',
    description: '대시보드와 데이터 소스마다 누가 읽고 고칠 수 있는지 정합니다.',
    reader: 'admin',
  },
  sharing: {
    title: '아티팩트 공유',
    description: '직원이 공유한 아티팩트와 회사 밖으로 연 링크를 보고 회수합니다.',
    reader: 'admin',
  },
  classifications: {
    title: '공통 분류',
    description: '조직이 함께 쓰는 분류 이름입니다. 데이터 소스를 정리할 때 고릅니다.',
    reader: 'member',
  },
  notifications: { title: '알림', description: '나에게 온 권한 변경, 공유와 회수, 파일 작업 결과입니다.', reader: 'member' },
  received: {
    title: '받은 자료',
    description: '동료가 나에게 공유해 지금 열어 볼 수 있는 대시보드입니다.',
    reader: 'member',
  },
  handover: {
    title: '인계·이동·탈퇴',
    description: '자료를 넘기거나 조직을 옮기거나 떠날 때 씁니다.',
    reader: 'anyone',
  },
};

const reasonOf = (error: unknown): string =>
  error instanceof EnterpriseApiError ? error.message : '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';

/**
 * UC051 first unit. One organization per account, admin-only staff roles, consent codes for additions, and an
 * explicit confirmation before every write. Reads and writes are fenced by a request generation so a slow or
 * refused answer can never leave a stale organization directory usable.
 */
export default function Enterprise() {
  const { section = 'overview' } = useParams();
  const tellMenu = useContext(SettingsMenuContext);
  const [context, setContext] = useState<EnterpriseContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [contextRevision, setContextRevision] = useState(0);
  const [transferNotice, setTransferNotice] = useState('');

  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [created, setCreated] = useState('');

  const [enrollmentTarget, setEnrollmentTarget] = useState('');
  const [enrollment, setEnrollment] = useState<{
    code: string;
    expiresAt: string;
    organization: { id: number; name: string };
  } | null>(null);
  const [enrollmentBusy, setEnrollmentBusy] = useState(false);
  const [enrollmentRevoking, setEnrollmentRevoking] = useState(false);
  const [enrollmentError, setEnrollmentError] = useState('');
  const [enrollmentNotice, setEnrollmentNotice] = useState('');
  const organizationIdRef = useRef<HTMLInputElement | null>(null);

  const [memberQuery, setMemberQuery] = useState('');
  const [memberSearch, setMemberSearch] = useState('');
  const [members, setMembers] = useState<EnterpriseMember[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState('');
  const [membersDenied, setMembersDenied] = useState(false);
  const [nextAfterId, setNextAfterId] = useState<number | null>(null);
  const [membersReload, setMembersReload] = useState(0);

  const [newUserId, setNewUserId] = useState('');
  const [newTeam, setNewTeam] = useState('');
  const [newRole, setNewRole] = useState<EnterpriseMember['role']>('editor');
  const [newEnrollmentCode, setNewEnrollmentCode] = useState('');
  const [addAck, setAddAck] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState('');
  const [addNotice, setAddNotice] = useState('');
  const [addOpen, setAddOpen] = useState(false);

  const [edit, setEdit] = useState<EditEntry | null>(null);
  const [editAck, setEditAck] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState('');
  const [editNotice, setEditNotice] = useState('');
  const [editingRowId, setEditingRowId] = useState<number | null>(null);
  const editSaveRef = useRef<HTMLButtonElement | null>(null);
  const editingRow = useRef<HTMLElement | null>(null);

  /** Bumped whenever a directory read starts, so any in-flight read or write answer becomes stale. */
  const readGeneration = useRef(0);
  // Context and staff reads can refresh together after a transfer; neither may invalidate the other.
  const contextReadGeneration = useRef(0);
  /** Bumped whenever a directory read starts; a mutation captures it once and never re-reads it later. */
  const directoryGeneration = useRef(0);
  /** Why the directory was withdrawn, so the refusal is readable on screen instead of inside a hidden form. */
  const [deniedReason, setDeniedReason] = useState('');

  useEffect(() => {
    if (context) tellMenu(context);
  }, [context, tellMenu]);
  const organization = context?.organization ?? null;
  const membership = context?.membership ?? null;
  const isAdmin = membership?.role === 'admin';
  // An account waiting to be added fills in the one organization's number by itself.
  const joinOrganizationId = context?.joinOrganizationId;
  useEffect(() => {
    if (joinOrganizationId !== undefined) setEnrollmentTarget(current => current || String(joinOrganizationId));
  }, [joinOrganizationId]);
  // Managed installation: one organization, created once by the designated administrator.
  const managed = context?.mode === 'managed';
  const mayCreate = !managed || context?.canCreateOrganization === true;

  /** A mutation or page request is applied only while its exact directory generation is still current. */
  const isCurrent = (generation: number) => directoryGeneration.current === generation;
  const denyDirectory = () => {
    setAddOpen(false);
    setMembers([]);
    setNextAfterId(null);
    setEdit(null);
    setEditingRowId(null);
    setEditAck(false);
    setMembersDenied(true);
  };
  /** Drop the possibly stale directory and require a fresh read before anything stays writable. */
  const resetDirectory = (failure: EnterpriseApiError) => {
    if (failure.kind === 'forbidden') {
      setMembersError('');
      denyDirectory();
      return;
    }
    setMembers([]);
    setNextAfterId(null);
    setEdit(null);
    setEditingRowId(null);
    setEditAck(false);
    setMembersError(
      failure.kind === 'conflict'
        ? '조직 정보가 변경되었습니다. 최신 정보를 다시 불러온 뒤 이어서 진행해 주세요.'
        : '최신 직원 목록을 확인할 수 없습니다. 다시 불러온 뒤 이어서 진행해 주세요.',
    );
  };

  useEffect(() => {
    contextReadGeneration.current += 1;
    const read = contextReadGeneration.current;
    const abort = new AbortController();
    setLoading(true);
    setLoadError('');
    fetchContext({ signal: abort.signal })
      .then(data => {
        if (contextReadGeneration.current === read) {
          setContext(data);
          setContextRevision(value => value + 1);
        }
      })
      .catch(error => {
        if (contextReadGeneration.current !== read || abort.signal.aborted) return;
        const failure = enterpriseError(error);
        setLoadError(failure.kind === 'auth' ? 'auth' : reasonOf(failure));
      })
      .finally(() => {
        if (contextReadGeneration.current === read) setLoading(false);
      });
    return () => {
      contextReadGeneration.current += 1;
      abort.abort();
    };
  }, [reload]);

  useEffect(() => {
    if (!isAdmin) {
      directoryGeneration.current += 1;
      setMembers([]);
      setDeniedReason('');
      setMembersDenied(false);
      setMembersError('');
      setNextAfterId(null);
      return;
    }
    readGeneration.current += 1;
    const read = readGeneration.current;
    directoryGeneration.current += 1;
    const directoryRead = directoryGeneration.current;
    const abort = new AbortController();
    setMembersLoading(true);
    setMembersError('');
    setMembersDenied(false);
    setDeniedReason('');
    setMembers([]);
    setNextAfterId(null);
    fetchMembers(undefined, { signal: abort.signal }, memberSearch || undefined)
      .then(page => {
        if (readGeneration.current !== read || directoryGeneration.current !== directoryRead) return;
        setMembers(page.entries);
        setNextAfterId(page.nextAfterId);
        setContext(current =>
          current?.organization
            ? { ...current, organization: { ...current.organization, version: page.organizationVersion } }
            : current,
        );
      })
      .catch(error => {
        if (readGeneration.current !== read || abort.signal.aborted || directoryGeneration.current !== directoryRead) return;
        resetDirectory(enterpriseError(error));
      })
      .finally(() => {
        if (readGeneration.current === read) setMembersLoading(false);
      });
    return () => {
      readGeneration.current += 1;
      abort.abort();
    };
  }, [isAdmin, membersReload, memberSearch]);

  const loadMore = useCallback(async () => {
    if (nextAfterId === null || membersLoading || !organization) return;
    const directoryRead = directoryGeneration.current;
    const organizationId = organization.id;
    const version = organization.version;
    setMembersLoading(true);
    setMembersError('');
    try {
      const page = await fetchMembers(nextAfterId, {}, memberSearch || undefined);
      if (!isCurrent(directoryRead) || organization?.id !== organizationId) return;
      if (page.organizationVersion !== version) {
        // A newer organization version means the pages no longer form one snapshot; start over.
        resetDirectory(new EnterpriseApiError('organization changed', 'conflict', 409));
        setMembersReload(value => value + 1);
        return;
      }
      setMembers(current => {
        const seen = new Set(current.map(entry => entry.id));
        return [...current, ...page.entries.filter(entry => !seen.has(entry.id))];
      });
      setNextAfterId(page.nextAfterId);
    } catch (error) {
      if (!isCurrent(directoryRead) || organization?.id !== organizationId) return;
      const failure = enterpriseError(error);
      if (failure.kind === 'forbidden') denyDirectory();
      else setMembersError(reasonOf(failure));
    } finally {
      setMembersLoading(false);
    }
  }, [nextAfterId, membersLoading, organization, memberSearch]);

  const issueEnrollment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (enrollmentBusy) return;
    const target = enrollmentTarget.trim();
    if (!ORGANIZATION_ID_PATTERN.test(target) || !Number.isSafeInteger(Number(target))) {
      setEnrollmentError('참여할 조직 번호(양의 정수)를 입력해 주세요. 조직 번호는 초대하는 admin이 알려 줍니다.');
      setEnrollmentNotice('');
      organizationIdRef.current?.focus();
      return;
    }
    setEnrollmentBusy(true);
    setEnrollmentError('');
    setEnrollmentNotice('');
    try {
      const issued = await createEnrollment(Number(target));
      setEnrollment({
        code: issued.enrollmentCode,
        expiresAt: issued.expiresAt,
        organization: issued.organization,
      });
    } catch (error) {
      const failure = enterpriseError(error);
      setEnrollmentError(
        failure.kind === 'auth' ? '로그인이 만료되었습니다. 다시 로그인한 뒤 연결 코드를 발급해 주세요.' : reasonOf(failure),
      );
    } finally {
      setEnrollmentBusy(false);
    }
  };

  const revokeEnrollmentCode = async () => {
    if (enrollmentRevoking || !enrollment) return;
    setEnrollmentRevoking(true);
    setEnrollmentError('');
    setEnrollmentNotice('');
    try {
      await revokeEnrollment();
      // Only a confirmed revoke clears the code; a failure keeps it visible for an explicit retry.
      setEnrollment(null);
      setEnrollmentNotice('조직 연결 코드를 중지했습니다. 필요하면 다시 발급하세요.');
    } catch (error) {
      setEnrollmentError(reasonOf(enterpriseError(error)));
    } finally {
      setEnrollmentRevoking(false);
    }
  };

  const copyEnrollment = async () => {
    const code = enrollment?.code;
    if (!code) return;
    setEnrollmentNotice('');
    setEnrollmentError('');
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        setEnrollmentNotice('연결 코드를 복사했습니다.');
        return;
      }
      throw new Error('clipboard unavailable');
    } catch {
      setEnrollmentNotice('복사할 수 없어 코드를 다시 표시했습니다. 코드를 직접 선택해 복사해 주세요.');
    }
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creating) return;
    const requested = name.trim();
    if (!requested || requested.length > MAX_ORGANIZATION_NAME_LENGTH) {
      setCreateError('조직 이름은 1~100자로 입력해 주세요.');
      return;
    }
    setCreating(true);
    setCreateError('');
    setCreated('');
    try {
      const data = await createOrganization(requested);
      setContext(data);
      setCreated(data.organization ? `“${data.organization.name}” 조직을 만들었습니다.` : '조직을 만들었습니다.');
      setName('');
    } catch (error) {
      setCreateError(reasonOf(enterpriseError(error)));
    } finally {
      setCreating(false);
    }
  };

  const handleAdd = async (event: React.FormEvent) => {
    event.preventDefault();
    if (adding || !organization) return;
    const loginId = newUserId.trim();
    const team = newTeam.trim();
    if (!loginId || loginId.length > MAX_USER_ID_LENGTH) {
      setAddError('기존 계정의 로그인 ID를 1~255자로 입력해 주세요.');
      return;
    }
    if (team.length > MAX_TEAM_LENGTH) {
      setAddError('팀 이름은 100자 이내로 입력해 주세요.');
      return;
    }
    const enrollmentCode = newEnrollmentCode.trim();
    if (!enrollmentCode) {
      setAddError('추가할 계정이 발급한 연결 코드를 입력해 주세요. 코드 없이는 계정을 추가할 수 없습니다.');
      return;
    }
    if (!ENROLLMENT_CODE_PATTERN.test(enrollmentCode)) {
      setAddError('연결 코드 형식이 올바르지 않습니다. 64자리 코드를 그대로 붙여넣어 주세요.');
      return;
    }
    if (!addAck) {
      setAddError('변경 내용을 확인하고 확인란을 선택해 주세요.');
      return;
    }
    const directoryRead = directoryGeneration.current;
    const organizationId = organization.id;
    setAdding(true);
    setAddError('');
    setAddNotice('');
    try {
      const written = await addMember({
        userId: loginId,
        team,
        role: newRole,
        enrollmentCode,
        expectedVersion: organization.version,
      });
      if (!isCurrent(directoryRead) || organization?.id !== organizationId) return;
      setAddNotice(`로그인 ID ${written.member.userId} 계정을 ${roleLabel(written.member.role)}로 추가했습니다.`);
      setNewUserId('');
      setNewTeam('');
      setNewRole('editor');
      setNewEnrollmentCode('');
      setAddAck(false);
      setAddOpen(false);
      setMembersReload(value => value + 1);
    } catch (error) {
      if (!isCurrent(directoryRead) || organization?.id !== organizationId) return;
      const failure = enterpriseError(error);
      setAddError(reasonOf(failure));
      if (failure.kind === 'conflict' || failure.kind === 'forbidden') resetDirectory(failure);
    } finally {
      setAdding(false);
    }
  };

  const clearNotices = () => {
    setAddNotice('');
    setEditNotice('');
  };
  // Leaving the screen closes the form, so coming back never opens it unasked.
  useEffect(() => setAddOpen(false), [section]);

  const openEdit = (member: EnterpriseMember, focusTarget?: HTMLElement | null) => {
    setEdit({ member, team: member.team, role: member.role, active: member.active });
    setEditAck(false);
    setEditError('');
    clearNotices();
    setEditingRowId(member.id);
    if (focusTarget) editingRow.current = focusTarget;
  };

  useEffect(() => {
    if (editingRowId !== null) editSaveRef.current?.focus();
  }, [editingRowId]);

  const closeEdit = () => {
    setEdit(null);
    setEditAck(false);
    setEditError('');
    setEditingRowId(null);
    editingRow.current?.focus();
    editingRow.current = null;
  };

  const dirty =
    !!edit &&
    (edit.team.trim() !== edit.member.team || edit.role !== edit.member.role || edit.active !== edit.member.active);

  const summary = !edit
    ? ''
    : [
        edit.team.trim() !== edit.member.team ? `팀 ${edit.member.team || '미지정'} → ${edit.team.trim() || '미지정'}` : '',
        edit.role !== edit.member.role ? `역할 ${roleLabel(edit.member.role)} → ${roleLabel(edit.role)}` : '',
        edit.active !== edit.member.active ? `상태 ${activeLabel(edit.member.active)} → ${activeLabel(edit.active)}` : '',
      ]
        .filter(Boolean)
        .join(' · ');

  const handleSave = async () => {
    if (!edit || saving || !organization || !dirty || !editAck) return;
    if (edit.team.trim().length > MAX_TEAM_LENGTH) {
      setEditError('팀 이름은 100자 이내로 입력해 주세요.');
      return;
    }
    const directoryRead = directoryGeneration.current;
    const organizationId = organization.id;
    setSaving(true);
    setEditError('');
    setEditNotice('');
    try {
      const written = await updateMember(edit.member.id, {
        team: edit.team.trim(),
        role: edit.role,
        active: edit.active,
        expectedVersion: organization.version,
      });
      if (!isCurrent(directoryRead) || organization?.id !== organizationId) return;
      setMembers(current => current.map(entry => (entry.id === written.member.id ? written.member : entry)));
      setContext(current =>
        current?.organization
          ? { ...current, organization: { ...current.organization, version: written.organizationVersion } }
          : current,
      );
      setEditNotice('변경 내용을 저장했습니다.');
      closeEdit();
    } catch (error) {
      if (!isCurrent(directoryRead) || organization?.id !== organizationId) return;
      // Inputs, agreement and the confirm step stay exactly as typed for an explicit retry.
      const failure = enterpriseError(error);
      if (failure.kind === 'forbidden') {
        setDeniedReason(reasonOf(failure));
        denyDirectory();
      } else {
        setEditError(reasonOf(failure));
      }
    } finally {
      setSaving(false);
    }
  };

  const shown = SECTIONS[section];
  const mayRead = shown && (shown.reader === 'anyone' || (!!membership && (shown.reader === 'member' || isAdmin)));

  if (!context) {
    const expired = loadError === 'auth';
    return (
      <SettingsPage title={shown?.title ?? SECTIONS.overview.title}>
        {loadError ? (
          <Notice severity="error" className="flex flex-wrap items-center gap-2">
            <span className="break-words">
              {expired ? '로그인이 만료되었습니다. 다시 로그인한 뒤 조직 정보를 확인해 주세요.' : loadError}
            </span>
            {!expired && (
              <Button variant="ghost" onClick={() => setReload(value => value + 1)}>
                조직 정보 다시 불러오기
              </Button>
            )}
          </Notice>
        ) : (
          <p role="status" className="m-0 text-sm text-muted-foreground">
            {loading ? '조직 정보를 불러오는 중…' : ''}
          </p>
        )}
      </SettingsPage>
    );
  }
  if (!mayRead) return <Navigate to="/organization" replace />;

  const addDialog = (
    <Dialog
      open={addOpen}
      onOpenChange={next => {
        if (!adding) setAddOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button disabled={membersDenied} onClick={() => clearNotices()}>
          <UserPlus aria-hidden="true" />
          직원 추가
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-32px)] gap-4 overflow-y-auto p-6 sm:max-w-[560px]">
        <DialogTitle className="text-lg font-semibold">직원 추가</DialogTitle>
        <DialogDescription className="break-keep">
          이미 가입한 사람을 로그인 ID와 그 사람이 발급한 연결 코드로 추가합니다. 새 계정을 만들거나 초대 메일을 보내지는
          않습니다. 추가한 계정의 활성 상태는 이 조직의 admin이 관리하며, 비활성으로 바꾸면 그 계정은 로그인할 수 없습니다.
        </DialogDescription>
        <form aria-label="직원 추가" onSubmit={handleAdd} className="flex min-w-0 flex-col gap-4">
          <div className="flex min-w-0 flex-col gap-3 sm:grid sm:grid-cols-2 sm:gap-4">
            <TextField
              label="로그인 ID (userId)"
              value={newUserId}
              maxLength={MAX_USER_ID_LENGTH}
              disabled={adding}
              onChange={event => {
                setNewUserId(event.target.value);
                setAddAck(false);
                setAddError('');
              }}
              helperText="기존 계정의 로그인 ID를 정확히 입력"
              className="w-full"
            />
            <TextField
              label="팀"
              value={newTeam}
              maxLength={MAX_TEAM_LENGTH}
              disabled={adding}
              onChange={event => {
                setNewTeam(event.target.value);
                setAddAck(false);
                setAddError('');
              }}
              className="w-full"
            />
            <TextField
              select
              label="역할"
              value={newRole}
              disabled={adding}
              onChange={event => {
                setNewRole(event.target.value as EnterpriseMember['role']);
                setAddAck(false);
                setAddError('');
              }}
              className="w-full"
            >
              <RoleOptions />
            </TextField>
            <TextField
              label="연결 코드"
              value={newEnrollmentCode}
              maxLength={MAX_ENROLLMENT_CODE_LENGTH}
              disabled={adding}
              onChange={event => {
                setNewEnrollmentCode(event.target.value);
                setAddAck(false);
                setAddError('');
              }}
              helperText="직원이 이 조직을 지정해 발급한 15분·1회 코드"
              className="w-full"
            />
          </div>
          {!mayPublish(newRole) && (
            <p className="text-xs text-muted-foreground">
              열람자(viewer)나 기여자(contributor)로 추가하면 그 사람이 이미 만든 공개 링크가 닫힙니다.
            </p>
          )}
          <label className="flex items-start gap-2.5 rounded-xl bg-muted/60 p-3 text-[13px] leading-5 break-keep">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-primary"
              checked={addAck}
              disabled={adding}
              onChange={event => {
                setAddAck(event.target.checked);
                setAddError('');
              }}
            />
            <span className="min-w-0">
              {`로그인 ID ${newUserId.trim() || '(미입력)'} 계정을 팀 ${newTeam.trim() || '미지정'} · ${roleLabel(
                newRole,
              )}로 추가하는 데 동의합니다. 이 계정이 발급한 연결 코드를 함께 전송합니다.`}
            </span>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              disabled={
                adding ||
                !newUserId.trim() ||
                newUserId.trim().length > MAX_USER_ID_LENGTH ||
                !newEnrollmentCode.trim() ||
                !addAck
              }
            >
              {adding ? '추가하는 중…' : '직원 추가'}
            </Button>
            <span className="text-xs text-muted-foreground">확인란을 선택해야 전송됩니다.</span>
          </div>
          {addError && (
            <Notice severity="error">
              <span className="break-words">{addError}</span>
            </Notice>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );

  return (
    <SettingsPage title={shown.title} description={shown.description} action={section === 'members' ? addDialog : undefined}>
      {section === 'overview' && (
        <>
          {membership === null && !mayCreate && (
            <Notice severity="info" role="status">
              아직 조직에 연결되지 않았습니다. 이 설치에서는 조직 admin이 내 계정을 직원으로 추가해야 서비스를 사용할 수
              있습니다. 아래에서 연결 코드를 발급해 admin에게 전달해 주세요. 더 이상 쓰지 않는 계정이면{' '}
              <Link to="/account/delete" className="underline">
                남은 자료를 정리하고 계정을 삭제
              </Link>
              할 수 있습니다.
            </Notice>
          )}
          {membership === null && mayCreate && (
            <SettingsSection title="새 조직 만들기">
              <SettingsCard>
                <form onSubmit={handleCreate} className="flex min-w-0 flex-col gap-4 p-5">
                  <Notice severity="info" role="status">
                    {managed
                      ? '이 설치의 조직은 지정된 관리자 계정만, 한 번만 만들 수 있습니다. 만들면 그 조직의 admin이 되고, 다른 사용자는 이 조직에 직원으로 추가돼야 서비스를 사용할 수 있습니다.'
                      : '현재 소속된 조직이 없습니다. 본인이 조직을 만들면 그 조직의 admin이 됩니다. 기존 개인 데이터와 다른 조직의 자료는 함께 옮겨지지 않으며, 기존 계정을 직원으로 추가하려면 그 계정의 정확한 로그인 ID와 본인이 발급한 연결 코드가 필요합니다.'}
                  </Notice>
                  <TextField
                    label="새 조직 이름"
                    required
                    value={name}
                    maxLength={MAX_ORGANIZATION_NAME_LENGTH}
                    disabled={creating}
                    onChange={event => {
                      setName(event.target.value);
                      setCreateError('');
                    }}
                    className="max-w-md"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="submit" disabled={creating || !name.trim()}>
                      {creating ? '조직 만드는 중…' : '조직 만들기'}
                    </Button>
                    <span className="text-xs text-muted-foreground">조직은 한 계정에 하나만 소속됩니다.</span>
                  </div>
                  {createError && (
                    <Notice severity="error">
                      <span className="break-words">{createError}</span>
                    </Notice>
                  )}
                  {created && (
                    <p role="status" className="text-[13px]">
                      {created}
                    </p>
                  )}
                </form>
              </SettingsCard>
            </SettingsSection>
          )}
          {membership === null && (
            <SettingsSection title="조직에 참여하기" description="연결 코드를 발급해 그 조직의 admin에게 전달합니다.">
              <SettingsCard role="region" aria-label="조직 연결 코드" className="flex flex-col gap-4 p-5">
                <p className="text-xs text-muted-foreground">
                  다른 조직의 admin이 내 계정을 직원으로 추가하려면, 내가 그 조직을 지정해 직접 발급한 연결 코드를 전달해야
                  합니다. 코드는 지정한 조직에만 유효하고 15분 동안 한 번만 사용할 수 있습니다. 조직 번호는 초대하는 admin이
                  알려 줍니다. 가입하면 그 조직의 관리자가 내 계정 활성 상태를 관리하며, 비활성화되면 로그인과 접근이
                  중단됩니다. 기존 개인 데이터의 소유권은 그대로 유지되고, 코드만으로 다른 조직 자료가 열리지는 않습니다.
                </p>

                <form onSubmit={issueEnrollment} className="flex min-w-0 flex-wrap items-end gap-3">
                  <TextField
                    ref={organizationIdRef as React.Ref<HTMLInputElement>}
                    label="참여할 조직 번호"
                    inputMode="numeric"
                    value={enrollmentTarget}
                    disabled={enrollmentBusy}
                    onChange={event => {
                      setEnrollmentTarget(event.target.value);
                      setEnrollmentError('');
                    }}
                    helperText="초대하는 admin이 알려 준 숫자 조직 번호"
                    className="w-full max-w-[220px]"
                  />
                  <Button type="submit" variant="outline" disabled={enrollmentBusy || !enrollmentTarget.trim()}>
                    {enrollmentBusy ? '코드 발급 중…' : enrollment ? '조직 연결 코드 다시 발급' : '조직 연결 코드 발급'}
                  </Button>
                </form>
                <p className="text-xs text-muted-foreground">
                  소속되지 않은 active 계정만 발급할 수 있습니다. 다시 발급하면 이전 코드는 즉시 무효가 됩니다.
                </p>

                {enrollment && (
                  <div className="flex min-w-0 flex-col gap-2">
                    <p role="status" className="wrap-anywhere text-sm text-foreground">
                      조직 “{enrollment.organization.name}” (#{enrollment.organization.id}) 전용 코드입니다. 이 조직의
                      admin에게만 전달하세요.
                    </p>
                    <TextField
                      label="발급된 연결 코드"
                      readOnly
                      value={enrollment.code}
                      onFocus={event => event.currentTarget.select()}
                      className="w-full max-w-md"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <Button variant="ghost" onClick={() => void copyEnrollment()}>
                        코드 복사
                      </Button>
                      <Button variant="outline" disabled={enrollmentRevoking} onClick={() => void revokeEnrollmentCode()}>
                        {enrollmentRevoking ? '중지 중…' : '코드 중지'}
                      </Button>
                      <span className="text-xs text-muted-foreground">
                        만료 예정 {new Date(enrollment.expiresAt).toLocaleString()} · 15분 · 1회
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      코드는 화면을 벗어나면 다시 볼 수 없습니다. 잘못 발급했으면 코드 중지로 즉시 무효화하고, 만료되면 새로
                      발급하세요. 이 코드를 전달하면 상대 조직의 관리자가 내 계정 활성 상태를 관리하며, 비활성화되면 로그인과
                      접근이 중단됩니다. 기존 개인 데이터의 소유권은 그대로 유지됩니다.
                    </p>
                  </div>
                )}

                {enrollmentNotice && (
                  <p role="status" className="text-[13px]">
                    {enrollmentNotice}
                  </p>
                )}
                {enrollmentError && (
                  <Notice severity="error">
                    <span className="break-words">{enrollmentError}</span>
                  </Notice>
                )}
              </SettingsCard>
            </SettingsSection>
          )}
          {organization && membership && (
            <>
              <SettingsCard className="flex min-w-0 items-center gap-4 p-5">
                <Monogram name={organization.name} square className="size-14 text-xl" />
                <div className="min-w-0">
                  <p className="m-0 text-lg leading-7 font-semibold wrap-anywhere text-foreground">{organization.name}</p>
                  <p className="m-0 text-muted-foreground">
                    조직 번호 #{organization.id} · 버전 {organization.version}
                  </p>
                </div>
              </SettingsCard>
              <dl className="m-0 grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3">
                <StatTile label="내 역할" value={roleLabel(membership.role)} />
                <StatTile label="내 팀" value={membership.team || '미지정'} />
                {isAdmin && !membersDenied && !membersError && !memberSearch && (
                  <StatTile
                    label="직원"
                    value={membersLoading ? '…' : `${members.length}명${nextAfterId === null ? '' : ' 이상'}`}
                    note={membersLoading ? undefined : `활성 ${members.filter(member => member.active).length}명`}
                  />
                )}
              </dl>
              {isAdmin ? (
                <Notice severity="info">
                  새 직원에게 이 조직 번호 <span className="font-medium text-foreground">#{organization.id}</span>를 알려
                  주세요. 그 사람이 발급한 연결 코드를 받아 직원 화면에서 추가합니다.
                </Notice>
              ) : (
                <Notice severity="info" role="status">
                  직원 관리에서는 본인 소속만 확인할 수 있습니다. 직원 목록과 팀·역할·활성 변경은 조직 admin만 할 수
                  있습니다.
                </Notice>
              )}
              {created && membersDenied && (
                <Notice severity="error">
                  조직 정보를 볼 권한이 없습니다. 조직 정보를 다시 불러온 뒤 다시 확인해 주세요.
                </Notice>
              )}
              {isAdmin && managed && <CompanySettings />}
            </>
          )}
        </>
      )}

      {section === 'handover' && (
        <div className="flex min-w-0 flex-col gap-3">
          {transferNotice && (
            <p role="status" className="m-0 text-sm">
              {transferNotice}
            </p>
          )}
          {organization && membership && (
            <HandoverProposal
              key={`handover:${organization.id}:${membership.userId}:${organization.version}:${contextRevision}`}
              context={context}
            />
          )}
          {organization && membership && (
            <StaffTransfer
              key={`transfer:${organization.id}:${membership.userId}:${organization.version}:${contextRevision}`}
              context={context}
              onReload={message => {
                setTransferNotice(message || '');
                setReload(value => value + 1);
                setMembersReload(value => value + 1);
              }}
            />
          )}
          {isAdmin && organization && (
            <StaffDepartureImpact
              key={`departure:${organization.id}:${membership.userId}:${organization.version}:${contextRevision}`}
              context={context}
              members={membersDenied || membersLoading || membersError ? [] : members}
              membersHint={
                <>
                  {(membersDenied || membersError) && '직원 목록을 읽지 못했습니다. '}
                  찾는 사람이 없으면{' '}
                  <Link to="/organization/members" className="underline">
                    직원 화면
                  </Link>
                  에서 찾거나 더 불러온 뒤 돌아오세요.
                </>
              }
            />
          )}
          <StaffDeparture
            key={`staff-departure:${organization?.id}:${membership?.userId}:${organization?.version}:${contextRevision}`}
            context={context}
          />
        </div>
      )}

      {section === 'notifications' && (
        <Notifications key={`${organization.id}:${membership.userId}`} organizationId={organization.id} />
      )}
      {section === 'received' && <ReceivedDashboards key={`received:${organization.id}:${membership.userId}`} />}
      {section === 'classifications' && (
        <Classifications
          key={`classifications:${organization.id}:${membership.userId}`}
          actorId={membership.userId}
          organizationId={organization.id}
        />
      )}
      {section === 'groups' && <Groups key={`groups:${organization.id}:${membership.userId}`} />}
      {section === 'sharing' && <AiArtifactShares key={`ai-shares:${organization.id}:${membership.userId}`} />}
      {section === 'access' && (
        <ResourcePolicies key={organization.id} organizationId={organization.id} selfRecipientId={membership.userId} />
      )}

      {section === 'members' && (
        <div className="flex min-w-0 flex-col gap-4">
          {(addNotice || editNotice) && (
            <Notice severity="success" role="status">
              {editNotice || addNotice}
            </Notice>
          )}
          {membersDenied ? (
            <Notice severity="error" className="flex flex-wrap items-center gap-2">
              <span className="break-words">
                {deniedReason
                  ? `${deniedReason} 직원 목록을 다시 불러온 뒤 권한을 확인해 주세요.`
                  : '직원 목록을 볼 권한이 없습니다. 권한을 확인한 뒤 다시 시도해 주세요.'}
              </span>
              <Button variant="ghost" disabled={membersLoading} onClick={() => setMembersReload(value => value + 1)}>
                직원 목록 다시 불러오기
              </Button>
            </Notice>
          ) : (
            <>
              <form
                className="flex min-w-0 flex-wrap items-center gap-2"
                onSubmit={event => {
                  event.preventDefault();
                  if (membersLoading || saving || adding || memberQuery.length > 100) return;
                  directoryGeneration.current += 1;
                  setEdit(null);
                  setEditAck(false);
                  setEditingRowId(null);
                  setMemberSearch(memberQuery);
                  setMembersReload(value => value + 1);
                }}
              >
                <div className="relative min-w-0 flex-1 basis-48 sm:max-w-sm">
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    aria-label="직원 검색"
                    placeholder="로그인 ID, 팀, 직원 번호"
                    value={memberQuery}
                    maxLength={100}
                    onChange={event => setMemberQuery(event.target.value)}
                    className="bg-card pl-9"
                  />
                </div>
                <Button
                  type="submit"
                  variant="outline"
                  aria-label="직원 검색 적용"
                  disabled={membersLoading || saving || adding}
                >
                  검색
                </Button>
                <p role="status" className="m-0 ml-auto text-xs max-sm:ml-0 max-sm:w-full text-muted-foreground">
                  현재 {members.length}명 표시
                  {nextAfterId === null ? ' · 마지막 페이지' : ' · 다음 페이지 있음'}
                </p>
              </form>
              <SettingsCard className="overflow-hidden">
                <div
                  aria-hidden="true"
                  className="hidden grid-cols-[minmax(0,1fr)_140px_96px_88px_72px] gap-4 border-b border-border bg-muted/50 px-5 py-2.5 text-xs font-medium text-muted-foreground sm:grid"
                >
                  <span>이름</span>
                  <span>팀</span>
                  <span>역할</span>
                  <span>상태</span>
                  <span />
                </div>
                {members.length === 0 && !membersError && (
                  <p className="m-0 px-5 py-10 text-center text-muted-foreground">
                    {membersLoading
                      ? '직원 목록을 불러오는 중…'
                      : memberSearch
                      ? '검색된 직원이 없습니다.'
                      : '아직 추가된 직원이 없습니다.'}
                  </p>
                )}
                <ul aria-label="직원 목록" className="m-0 flex min-w-0 list-none flex-col divide-y divide-border p-0">
                  {members.map(member => (
                    <li key={member.id} className="flex min-w-0 flex-col gap-4 px-5 py-3.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 sm:grid sm:grid-cols-[minmax(0,1fr)_140px_96px_88px_72px]">
                        <div className="flex min-w-0 items-center gap-3 max-sm:w-full">
                          <Monogram name={member.userId} className="size-9 text-sm" />
                          <div className="min-w-0">
                            <p className="m-0 font-medium wrap-anywhere text-foreground">{member.userId}</p>
                            <p className="m-0 text-xs text-muted-foreground">직원 번호 #{member.id}</p>
                          </div>
                        </div>
                        <span className={cn('min-w-0 wrap-anywhere', !member.team && 'text-muted-foreground')}>
                          {member.team || '팀 없음'}
                        </span>
                        <Pill tone={member.role === 'admin' ? 'brand' : 'plain'}>
                          {ROLE_NAMES[member.role] ?? ROLE_NAMES.member}
                        </Pill>
                        <Pill tone={member.active ? 'good' : 'plain'}>{activeLabel(member.active)}</Pill>
                        <Button
                          variant="outline"
                          size="sm"
                          className="max-sm:ml-auto"
                          disabled={saving}
                          aria-label={`로그인 ID ${member.userId} 변경`}
                          onClick={event => openEdit(member, event.currentTarget)}
                        >
                          변경
                        </Button>
                      </div>
                      {edit?.member.id === member.id && (
                        <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-muted/50 p-4">
                          <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap">
                            <TextField
                              label="팀"
                              value={edit.team}
                              maxLength={MAX_TEAM_LENGTH}
                              disabled={saving}
                              onChange={event => {
                                setEdit(current => (current ? { ...current, team: event.target.value } : current));
                                setEditAck(false);
                                setEditError('');
                              }}
                              className="w-full max-w-[220px]"
                            />
                            <TextField
                              select
                              label="역할"
                              value={edit.role}
                              disabled={saving}
                              onChange={event => {
                                setEdit(current =>
                                  current ? { ...current, role: event.target.value as EnterpriseMember['role'] } : current,
                                );
                                setEditAck(false);
                                setEditError('');
                              }}
                              className="w-full max-w-[200px]"
                            >
                              <RoleOptions legacy={edit.member.role === 'member'} />
                            </TextField>
                            <label className="flex min-h-9 items-center gap-2 text-sm text-foreground sm:mt-6">
                              <input
                                type="checkbox"
                                className="size-4"
                                checked={edit.active}
                                disabled={saving}
                                onChange={event => {
                                  setEdit(current => (current ? { ...current, active: event.target.checked } : current));
                                  setEditAck(false);
                                  setEditError('');
                                }}
                              />
                              계정 활성
                            </label>
                          </div>

                          <p role="status" className="text-xs text-muted-foreground">
                            {edit.team.trim().length > MAX_TEAM_LENGTH
                              ? '팀 이름은 100자 이내로 입력해 주세요.'
                              : dirty
                              ? `변경 요약: ${summary}. 저장은 아래 확인 후에만 전송됩니다.`
                              : '변경된 값이 없습니다. 팀·역할·활성을 수정하면 요약이 표시됩니다.'}
                          </p>

                          <MemberLinkLossNotice memberId={edit.member.id} loss={linkLossOf(edit.member, edit)} />

                          <label className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                            <input
                              type="checkbox"
                              className="size-4"
                              checked={editAck}
                              disabled={saving || !dirty}
                              onChange={event => {
                                setEditAck(event.target.checked);
                                setEditError('');
                              }}
                            />
                            {summary
                              ? `위 변경(${summary})을 이 직원에게 적용하는 데 동의합니다.`
                              : '위 변경 내용을 확인했습니다.'}
                          </label>

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              ref={editSaveRef}
                              disabled={saving || !dirty || !editAck || edit.team.trim().length > MAX_TEAM_LENGTH}
                              onClick={() => void handleSave()}
                            >
                              {saving ? '저장 중…' : '변경 저장'}
                            </Button>
                            <Button variant="ghost" disabled={saving} onClick={closeEdit}>
                              취소
                            </Button>
                          </div>
                          {editError && (
                            <Notice severity="error">
                              <span className="break-words">{editError}</span>
                            </Notice>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </SettingsCard>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  disabled={membersLoading || nextAfterId === null || membersError !== ''}
                  onClick={() => void loadMore()}
                >
                  {membersLoading ? '불러오는 중…' : '다음 20명 더 보기'}
                </Button>
                <Button variant="ghost" disabled={membersLoading} onClick={() => setMembersReload(value => value + 1)}>
                  직원 목록 다시 불러오기
                </Button>
              </div>
              {membersError && (
                <Notice severity="error" className="flex flex-wrap items-center gap-2">
                  <span className="break-words">{membersError}</span>
                </Notice>
              )}
            </>
          )}
        </div>
      )}
    </SettingsPage>
  );
}
