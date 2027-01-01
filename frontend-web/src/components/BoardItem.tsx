import React from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { Archive, ArchiveRestore, LayoutDashboard, PanelsTopLeft, Pencil, Trash2 } from 'lucide-react';
import BoardRow, { BoardAction, BoardDisplay } from '@/components/BoardRow';
import { artifactListNavigation } from '@/helpers/artifactNavigation';

interface BoardItemProps {
  data: { id: string | number; title: string; updatedAt: string; componentType?: string; icon?: string };
  handleDeleteSelect: (id, title) => void;
  kindLabel?: string;
  studioHref?: string;
  archiveAction?: { label: string; restores?: boolean; disabled?: boolean; onClick: () => void };
  display?: BoardDisplay;
  canEdit?: boolean;
  canDelete?: boolean;
}

/** A dashboard or a widget in a list, with what its reader may do to it. */
function BoardItem({
  data,
  handleDeleteSelect,
  kindLabel = '',
  studioHref,
  archiveAction,
  display = 'list',
  canEdit = true,
  canDelete = true,
}: BoardItemProps) {
  const { t } = useTranslation();
  const { id, title, componentType, icon, updatedAt } = data;
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const { link: artifactLink } = artifactListNavigation({ pathname, search });
  const state = { from: pathname + search };

  const actions: BoardAction[] = [];
  if (studioHref && canEdit)
    actions.push({ label: t('artifact.studio'), icon: PanelsTopLeft, to: artifactLink(studioHref), state });
  if (canEdit)
    actions.push({
      label: t('artifact.edit'),
      icon: Pencil,
      onSelect: () => navigate('modify?id=' + id + '&title=' + title, { state: { from: pathname } }),
    });
  if (archiveAction)
    actions.push({
      label: archiveAction.label,
      icon: archiveAction.restores ? ArchiveRestore : Archive,
      disabled: archiveAction.disabled,
      onSelect: archiveAction.onClick,
    });
  if (canDelete)
    actions.push({
      label: t('artifact.delete'),
      icon: Trash2,
      destructive: true,
      onSelect: () => handleDeleteSelect(id, title),
    });

  return (
    <BoardRow
      display={display}
      title={title}
      to={artifactLink(String(id))}
      state={state}
      tile={
        componentType ? <img src={'static/images/' + icon} alt="" className="size-6 object-contain" /> : <LayoutDashboard />
      }
      tileClassName={componentType ? undefined : 'bg-[#eef2ff] text-[#4338ca]'}
      meta={[kindLabel]}
      updatedAt={updatedAt}
      actions={actions}
    />
  );
}

export default BoardItem;
