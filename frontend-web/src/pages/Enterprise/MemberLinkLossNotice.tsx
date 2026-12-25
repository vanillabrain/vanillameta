import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { EnterpriseMember, MemberLinkKind, MemberLinkLoss, MemberLinks, fetchMemberLinks } from '@/api/enterpriseService';

const KIND_LABELS: Record<MemberLinkKind, string> = {
  dashboard: '대시보드 공유',
  publication: '대시보드 게시',
  studio_publication: '스튜디오 게시',
  file: '파일',
  ai_artifact: 'AI 아티팩트',
};

/** Editor, admin and the legacy member may publish. Contributor and viewer may not. */
export const mayPublish = (role: EnterpriseMember['role']) => role === 'admin' || role === 'editor' || role === 'member';

/** Only a person who has the account or the publish right now loses links; account wins when both change. */
export const linkLossOf = (
  member: Pick<EnterpriseMember, 'role' | 'active'>,
  next: Pick<EnterpriseMember, 'role' | 'active'>,
): MemberLinkLoss | null => {
  if (!member.active) return null;
  if (!next.active) return 'account';
  return mayPublish(member.role) && !mayPublish(next.role) ? 'grade' : null;
};

type ReadResult = { key: string; links?: MemberLinks; failed?: boolean };

/** Lists the public links that the pending change closes. It never blocks saving. */
export default function MemberLinkLossNotice({ memberId, loss }: { memberId: number; loss: MemberLinkLoss | null }) {
  const [read, setRead] = useState<ReadResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${memberId}:${loss}:${attempt}`;

  useEffect(() => {
    if (!loss) return;
    const requestKey = `${memberId}:${loss}:${attempt}`;
    const controller = new AbortController();
    fetchMemberLinks(memberId, loss, { signal: controller.signal })
      .then(links => {
        if (!controller.signal.aborted) setRead({ key: requestKey, links });
      })
      .catch(() => {
        if (!controller.signal.aborted) setRead({ key: requestKey, failed: true });
      });
    return () => controller.abort();
  }, [memberId, loss, attempt]);

  if (!loss) return null;
  const current = read?.key === key ? read : null;

  if (!current) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        이 변경으로 닫히는 공개 링크를 확인하는 중입니다.
      </p>
    );
  }
  if (current.failed) {
    return (
      <Notice severity="warning" className="flex flex-wrap items-center gap-2">
        <span className="break-words">공개 링크를 확인하지 못했습니다. 저장은 그대로 할 수 있습니다.</span>
        <Button variant="ghost" onClick={() => setAttempt(value => value + 1)}>
          다시 확인
        </Button>
      </Notice>
    );
  }
  const links = current.links;
  if (!links || links.total === 0) return null;

  const rest = links.total - links.entries.length;
  const hasDashboard = links.entries.some(entry => entry.kind === 'dashboard');
  return (
    <Notice severity="warning" className="flex flex-col gap-2">
      <p className="break-words">
        {loss === 'account'
          ? `계정을 비활성으로 바꾸면 공개 링크 ${links.total}개가 닫힙니다.`
          : `이 등급으로 바꾸면 공개 링크 ${links.total}개가 닫힙니다.`}
      </p>
      <p className="break-words">
        닫힌 링크는 등급이나 상태를 되돌려도 다시 열리지 않습니다. 되돌린 뒤에 직원이 다시 공유해야 합니다.
      </p>
      {hasDashboard && (
        <p className="break-words">
          대시보드 공유는 다시 켜면 같은 주소로 열립니다. 다른 사이트에 넣은 대시보드는 그때까지 보이지 않습니다.
        </p>
      )}
      <ul className="flex min-w-0 flex-col gap-1">
        {links.entries.map((entry, index) => (
          <li key={index} className="wrap-anywhere">
            {KIND_LABELS[entry.kind]} · {entry.title || '제목 없음'}
            <span className="whitespace-nowrap">
              {' · '}
              {entry.expiresAt ? `${new Date(entry.expiresAt).toLocaleDateString()}까지` : '만료 없음'}
            </span>
          </li>
        ))}
      </ul>
      {rest > 0 && <p>외 {rest}개</p>}
    </Notice>
  );
}
